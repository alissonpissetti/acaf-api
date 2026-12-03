import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CompanyInvoice } from './company-invoice.entity';
import { Company } from './company.entity';
import { CorporateBenefitPolicyService } from './corporate-benefit-policy.service';
import { CorporateEmployeesService } from './corporate-employees.service';
import { CorporateInvoiceCheckoutService } from './corporate-invoice-checkout.service';
import type { PublicInvoiceCheckout } from './corporate-invoice-checkout.service';
import { currentMonthKey } from './corporate-domain';

function isDuplicateInvoiceKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const row = error as { code?: string; errno?: number; driverError?: { errno?: number; code?: string } };
  return (
    row.code === 'ER_DUP_ENTRY' ||
    row.errno === 1062 ||
    row.driverError?.errno === 1062 ||
    row.driverError?.code === 'ER_DUP_ENTRY'
  );
}

export type InvoiceDto = {
  id: string;
  monthKey: string;
  activeEmployees: number;
  unitAmount: number;
  totalAmount: number;
  status: string;
  generatedAt: string;
};

export type CorporateInvoiceDetailDto = InvoiceDto & {
  paidAt: string | null;
  checkoutPath: string | null;
  /** Comprovante Asaas (nova aba) quando a fatura está paga. */
  receiptUrl: string | null;
  usage: PublicInvoiceCheckout['usage'];
};

@Injectable()
export class CorporateInvoicesService {
  constructor(
    @InjectRepository(CompanyInvoice)
    private readonly invoices: Repository<CompanyInvoice>,
    private readonly employees: CorporateEmployeesService,
    private readonly checkout: CorporateInvoiceCheckoutService,
    private readonly benefitPolicy: CorporateBenefitPolicyService,
  ) {}

  private isUnitAmountFrozen(existing: CompanyInvoice | null, monthKey: string): boolean {
    if (!existing) return false;
    if (monthKey < currentMonthKey()) return true;
    if (existing.status === 'paid') return true;
    return false;
  }

  private toDto(row: CompanyInvoice): InvoiceDto {
    return {
      id: row.id,
      monthKey: row.monthKey,
      activeEmployees: row.activeEmployees,
      unitAmount: Number(row.unitAmount),
      totalAmount: Number(row.totalAmount),
      status: row.status,
      generatedAt: row.generatedAt.toISOString(),
    };
  }

  private async billedTotalsForMonth(
    company: Company,
    monthKey: string,
    existing: CompanyInvoice | null,
  ): Promise<{ billedEmployees: number; unitAmount: number; totalAmount: number }> {
    const unitAmount = this.isUnitAmountFrozen(existing, monthKey)
      ? Number(existing!.unitAmount)
      : await this.benefitPolicy.resolveAmountForMonth(company.id, monthKey);
    const report = await this.employees.getEmployeesUsageReport(company.id, monthKey);
    const billedEmployees = report.rows.filter((r) => r.includedInMonthlyInvoice).length;
    const totalAmount = Math.round(billedEmployees * unitAmount * 100) / 100;
    return { billedEmployees, unitAmount, totalAmount };
  }

  private isZeroCostInvoice(totalAmount: number, billedEmployees: number): boolean {
    return totalAmount <= 0 || billedEmployees <= 0;
  }

  /** Mensalidade zerada: registra fatura quitada sem gateway (sem inadimplência). */
  private applyInvoiceTotals(
    inv: CompanyInvoice,
    monthKey: string,
    billedEmployees: number,
    unitAmount: number,
    totalAmount: number,
  ): CompanyInvoice {
    inv.activeEmployees = billedEmployees;
    inv.unitAmount = unitAmount;
    inv.totalAmount = totalAmount;

    const zeroCost = this.isZeroCostInvoice(totalAmount, billedEmployees);
    const settledViaGateway = Boolean(inv.asaasPaymentId?.trim());

    if (zeroCost) {
      inv.status = 'paid';
      inv.paidAt = inv.paidAt ?? new Date();
      return inv;
    }

    if (inv.status === 'paid' && !settledViaGateway && monthKey >= currentMonthKey()) {
      inv.status = 'open';
      inv.paidAt = null;
    }

    return inv;
  }

  /** Reconcilia faturas abertas com valor zero (ex.: após fechamento do mês sem colaboradores faturáveis). */
  async reconcileOpenZeroInvoicesForCompany(company: Company): Promise<void> {
    const openRows = await this.invoices.find({
      where: { companyId: company.id, status: 'open' },
    });
    for (const row of openRows) {
      await this.ensureInvoiceForCompany(company, row.monthKey);
    }
  }

  async ensureInvoiceForCompany(company: Company, monthKey = currentMonthKey()): Promise<CompanyInvoice> {
    let row = await this.invoices.findOne({ where: { companyId: company.id, monthKey } });
    if (row?.status === 'paid' && row.asaasPaymentId?.trim()) {
      return row;
    }

    const { billedEmployees, unitAmount, totalAmount } = await this.billedTotalsForMonth(
      company,
      monthKey,
      row,
    );

    const applyTotals = (inv: CompanyInvoice): CompanyInvoice =>
      this.applyInvoiceTotals(inv, monthKey, billedEmployees, unitAmount, totalAmount);

    if (row) {
      return this.invoices.save(applyTotals(row));
    }

    const zeroCost = this.isZeroCostInvoice(totalAmount, billedEmployees);
    const now = new Date();

    try {
      const created = this.invoices.create({
        companyId: company.id,
        monthKey,
        activeEmployees: billedEmployees,
        unitAmount,
        totalAmount,
        status: zeroCost ? 'paid' : 'open',
        paidAt: zeroCost ? now : null,
      });
      return await this.invoices.save(created);
    } catch (error) {
      if (!isDuplicateInvoiceKeyError(error)) throw error;
      row = await this.invoices.findOne({ where: { companyId: company.id, monthKey } });
      if (!row) throw error;
      if (row.status === 'paid') return row;
      return this.invoices.save(applyTotals(row));
    }
  }

  async listInvoices(company: Company): Promise<InvoiceDto[]> {
    await this.ensureInvoiceForCompany(company);
    const rows = await this.invoices.find({
      where: { companyId: company.id },
      order: { monthKey: 'DESC' },
    });
    return rows.map((r) => this.toDto(r));
  }

  async getInvoice(company: Company, monthKey: string): Promise<CorporateInvoiceDetailDto> {
    const row = await this.ensureInvoiceForCompany(company, monthKey);
    if (row.companyId !== company.id) throw new NotFoundException('Fatura não encontrada.');

    const usage = await this.checkout.getUsageForCompanyInvoice(company.id, monthKey);

    const billingPeriodClosed = monthKey < currentMonthKey();

    let checkoutPath: string | null = null;
    if (billingPeriodClosed) {
      if (row.checkoutToken?.trim()) {
        checkoutPath = `/pagar/${row.checkoutToken.trim()}`;
      } else if (row.status === 'open') {
        const link = await this.checkout.createOrRefreshCheckoutLink(company.id, monthKey);
        checkoutPath = `/pagar/${link.checkoutToken}`;
      }
    }

    const receiptUrl =
      row.status === 'paid' ? await this.checkout.resolveReceiptUrl(row) : null;

    return {
      ...this.toDto(row),
      paidAt: row.paidAt?.toISOString() ?? null,
      checkoutPath,
      receiptUrl,
      usage,
    };
  }

  async getInvoiceUsage(company: Company, monthKey: string): Promise<PublicInvoiceCheckout['usage']> {
    const row = await this.ensureInvoiceForCompany(company, monthKey);
    if (row.companyId !== company.id) throw new NotFoundException('Fatura não encontrada.');
    return this.checkout.getUsageForCompanyInvoice(company.id, monthKey);
  }
}