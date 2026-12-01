import { randomBytes } from 'crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  AsaasClient,
  type AsaasBillingType,
  asaasPaymentPending,
  asaasPaymentSucceeded,
} from '../asaas/asaas.client';
import type { AsaasPayment } from '../asaas/asaas.types';
import { Company } from './company.entity';
import { CompanyInvoice } from './company-invoice.entity';
import { CorporateAccessService } from './corporate-access.service';
import { CorporateEmployeesService } from './corporate-employees.service';
import { currentMonthKey } from './corporate-domain';
import {
  CorporateCompanyPaymentService,
  inferCardBrand,
  type CompanyPaymentMethodDto,
} from './corporate-company-payment.service';
import { CorporateInvoiceFinanceSyncService } from '../asaas/corporate-invoice-finance-sync.service';

const PAID_ASAAS_STATUSES = new Set([
  'RECEIVED',
  'CONFIRMED',
  'RECEIVED_IN_CASH',
]);

export const CORPORATE_CHECKOUT_BILLING_TYPES = ['CREDIT_CARD', 'PIX', 'BOLETO'] as const;
export type CorporateCheckoutBillingType = (typeof CORPORATE_CHECKOUT_BILLING_TYPES)[number];

export type InvoiceCheckoutLink = {
  checkoutToken: string;
  checkoutUrl: string;
  invoiceId: string;
  monthKey: string;
  status: string;
};

export type CorporateCheckoutPayerDefaults = {
  name: string;
  email: string;
  cpfCnpj: string;
  phone: string;
};

export type PublicInvoiceCheckoutCreditCardBody = {
  holderName?: string;
  number?: string;
  expiryMonth?: string;
  expiryYear?: string;
  ccv?: string;
  holderEmail?: string;
  holderCpfCnpj?: string;
  holderPhone?: string;
  postalCode?: string;
  addressNumber?: string;
  /** Salva token no Asaas e vincula à empresa para reutilizar no checkout e recorrência. */
  saveCard?: boolean;
  /** Paga com cartão já cadastrado (token), sem reenviar PAN. */
  savedPaymentMethodId?: string;
};

export type PublicCheckoutUsageEmployee = {
  employeeId: string;
  name: string;
  includedInMonthlyInvoice: boolean;
  invoiceLineAmount: number;
  memberCheckInDaysInMonth: number;
  dailyPassVisitDaysInMonth: number;
  subscriptionPlanName: string | null;
  invoiceExclusionReason: string | null;
};

export type PublicInvoiceCheckout = {
  companyName: string;
  monthKey: string;
  monthLabel: string;
  activeEmployees: number;
  unitAmount: number;
  totalAmount: number;
  status: 'open' | 'paid';
  paidAt: string | null;
  generatedAt: string;
  payerDefaults: CorporateCheckoutPayerDefaults | null;
  usage: {
    employees: PublicCheckoutUsageEmployee[];
    employeesWithUsageInMonth: number;
  };
  savedPaymentMethods: CompanyPaymentMethodDto[];
  payment: {
    gatewayConfigured: boolean;
    availableBillingTypes: CorporateCheckoutBillingType[];
    selectedBillingType: CorporateCheckoutBillingType | null;
    asaasStatus: string | null;
    bankSlipUrl: string | null;
    dueDate: string | null;
    boletoIdentificationField: string | null;
    boletoBarCode: string | null;
    pixQrCodeImage: string | null;
    pixCopyPaste: string | null;
    walletPayApiSupported: boolean;
    /** Comprovante oficial da liquidação no Asaas (quando pago). */
    transactionReceiptUrl: string | null;
    /** Fatura/cobrança no painel Asaas (fallback). */
    invoiceUrl: string | null;
  };
};

function monthLabelPt(monthKey: string): string {
  const [year, month] = String(monthKey).split('-');
  if (!year || !month) return monthKey;
  const date = new Date(Number(year), Number(month) - 1, 1);
  return date.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
}

function corporateAppBase(config: ConfigService): string {
  const raw =
    config.get<string>('CORPORATE_APP_URL')?.trim().replace(/\/$/, '') ||
    'http://127.0.0.1:5177';
  return raw;
}

function asaasDatePlusDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeBillingType(value: string | undefined | null): AsaasBillingType | null {
  const raw = (value ?? '').trim().toUpperCase();
  if (raw === 'CREDIT_CARD' || raw === 'PIX' || raw === 'BOLETO' || raw === 'UNDEFINED') {
    return raw;
  }
  return null;
}

function isCorporateCheckoutBillingType(
  value: AsaasBillingType,
): value is CorporateCheckoutBillingType {
  return value === 'CREDIT_CARD' || value === 'PIX' || value === 'BOLETO';
}

function paymentReplaceable(payment: AsaasPayment): boolean {
  const status = (payment.status ?? '').toUpperCase();
  if (status === 'DELETED') return true;
  if (PAID_ASAAS_STATUSES.has(status) || asaasPaymentSucceeded(status)) return false;
  return asaasPaymentPending(status) || status === 'OVERDUE';
}

@Injectable()
export class CorporateInvoiceCheckoutService {
  constructor(
    @InjectRepository(CompanyInvoice)
    private readonly invoices: Repository<CompanyInvoice>,
    private readonly access: CorporateAccessService,
    private readonly employees: CorporateEmployeesService,
    private readonly asaas: AsaasClient,
    private readonly config: ConfigService,
    private readonly companyPayments: CorporateCompanyPaymentService,
    private readonly corporateInvoiceFinance: CorporateInvoiceFinanceSyncService,
  ) {}

  private async invoiceFromCheckoutToken(checkoutToken: string): Promise<{
    company: Company;
    invoice: CompanyInvoice;
  }> {
    const token = checkoutToken?.trim();
    if (!token) throw new NotFoundException('Link inválido.');
    const invoice = await this.invoices.findOne({ where: { checkoutToken: token } });
    if (!invoice) throw new NotFoundException('Fatura não encontrada ou link expirado.');
    const company = await this.access.findCompanyById(invoice.companyId);
    if (!company) throw new NotFoundException('Empresa não encontrada.');
    return { company, invoice };
  }

  private mapUsageRowsToPublic(
    rows: Awaited<ReturnType<CorporateEmployeesService['getUsageRowsForInvoiceCheckout']>>,
  ): PublicInvoiceCheckout['usage'] {
    const mapped: PublicCheckoutUsageEmployee[] = rows
      .map((r) => ({
        employeeId: r.employeeId,
        name: r.name,
        includedInMonthlyInvoice: r.includedInMonthlyInvoice,
        invoiceLineAmount: r.invoiceLineAmount,
        memberCheckInDaysInMonth: r.memberCheckInDaysInMonth,
        dailyPassVisitDaysInMonth: r.dailyPassVisitDaysInMonth,
        subscriptionPlanName: r.subscriptionPlanName ?? null,
        invoiceExclusionReason: r.invoiceExclusionReason,
      }))
      .sort((a, b) => {
        const usageA = a.memberCheckInDaysInMonth + a.dailyPassVisitDaysInMonth;
        const usageB = b.memberCheckInDaysInMonth + b.dailyPassVisitDaysInMonth;
        if (usageB !== usageA) return usageB - usageA;
        if (a.includedInMonthlyInvoice !== b.includedInMonthlyInvoice) {
          return a.includedInMonthlyInvoice ? -1 : 1;
        }
        return a.name.localeCompare(b.name, 'pt-BR');
      });

    const relevant = mapped.filter(
      (e) =>
        e.includedInMonthlyInvoice ||
        e.memberCheckInDaysInMonth > 0 ||
        e.dailyPassVisitDaysInMonth > 0,
    );
    const employees = relevant.length > 0 ? relevant : mapped;
    const employeesWithUsageInMonth = employees.filter(
      (e) => e.memberCheckInDaysInMonth > 0 || e.dailyPassVisitDaysInMonth > 0,
    ).length;
    return { employees, employeesWithUsageInMonth };
  }

  private async usageForInvoice(invoice: CompanyInvoice): Promise<PublicInvoiceCheckout['usage']> {
    const rows = await this.employees.getUsageRowsForInvoiceCheckout(
      invoice.companyId,
      invoice.monthKey,
    );
    return this.mapUsageRowsToPublic(rows);
  }

  async getPublicCheckoutUsage(checkoutToken: string): Promise<PublicInvoiceCheckout['usage']> {
    const { invoice } = await this.invoiceFromCheckoutToken(checkoutToken);
    return this.usageForInvoice(invoice);
  }

  async getUsageForCompanyInvoice(companyId: string, monthKey: string): Promise<PublicInvoiceCheckout['usage']> {
    const invoice = await this.invoices.findOne({ where: { companyId, monthKey } });
    if (!invoice) throw new NotFoundException('Fatura não encontrada.');
    return this.usageForInvoice(invoice);
  }

  private newCheckoutToken(): string {
    return randomBytes(24).toString('base64url');
  }

  private checkoutUrl(token: string): string {
    return `${corporateAppBase(this.config)}/pagar/${encodeURIComponent(token)}`;
  }

  private async invoiceForAdmin(
    companyId: string,
    monthKey: string,
  ): Promise<{ company: Company; invoice: CompanyInvoice }> {
    const company = await this.access.findCompanyById(companyId);
    if (!company) throw new NotFoundException('Empresa não encontrada.');
    const invoice = await this.invoices.findOne({
      where: { companyId, monthKey },
    });
    if (!invoice) {
      throw new NotFoundException('Fatura do mês não encontrada.');
    }
    return { company, invoice };
  }

  private async ensureAsaasCustomer(company: Company): Promise<string> {
    const externalReference = `corporate_company:${company.id}`;
    const existing = await this.asaas.findCustomerByExternalReference(externalReference);
    if (existing?.id) return existing.id;

    const name = company.tradeName?.trim() || company.legalName;
    const cnpj = (company.cnpj ?? '').replace(/\D/g, '');
    if (!cnpj || cnpj.length !== 14) {
      throw new BadRequestException(
        'Cadastre o CNPJ da empresa antes de gerar o link de pagamento.',
      );
    }
    const email =
      company.email?.trim() ||
      `financeiro+${company.id.slice(0, 8)}@corporate.movly.local`;
    const phone = (company.phone ?? '').replace(/\D/g, '').slice(0, 11) || '11999999999';

    const created = await this.asaas.createCustomer({
      name,
      cpfCnpj: cnpj,
      email,
      phone,
      externalReference,
    });
    return created.id;
  }

  private dueDateForBillingType(billingType: AsaasBillingType): string | undefined {
    if (billingType === 'BOLETO') return asaasDatePlusDays(7);
    return undefined;
  }

  private async ensureAsaasPayment(
    company: Company,
    invoice: CompanyInvoice,
    billingType: AsaasBillingType = 'UNDEFINED',
  ): Promise<CompanyInvoice> {
    if (invoice.status === 'paid') return invoice;
    if (!this.asaas.isConfigured()) return invoice;

    const value = Number(invoice.totalAmount);
    if (!(value > 0)) {
      throw new BadRequestException('Fatura sem valor a cobrar.');
    }

    if (invoice.asaasPaymentId) {
      const current = await this.asaas.getPaymentIfExists(invoice.asaasPaymentId);
      if (!current) {
        invoice = await this.clearStaleAsaasPaymentId(invoice);
      } else if (current.id && current.status !== 'DELETED') {
        const currentType = normalizeBillingType(current.billingType) ?? 'UNDEFINED';
        const typeMatches = billingType === 'UNDEFINED' || currentType === billingType;
        if (typeMatches) {
          return invoice;
        }
        if (paymentReplaceable(current)) {
          try {
            await this.asaas.deletePayment(current.id);
          } catch {
            /* segue com nova cobrança e atualiza o id */
          }
          invoice.asaasPaymentId = null;
        } else {
          throw new BadRequestException(
            'Já existe uma cobrança em andamento para esta fatura. Conclua ou cancele antes de trocar o meio de pagamento.',
          );
        }
      }
    }

    const customerId = await this.ensureAsaasCustomer(company);
    const label = monthLabelPt(invoice.monthKey);
    const payment = await this.asaas.createBillingPayment({
      customerId,
      billingType,
      value,
      dueDate: this.dueDateForBillingType(billingType),
      description: `Benefício Movly — ${label} · ${company.tradeName || company.legalName}`,
      externalReference: `company_invoice:${invoice.id}`,
    });
    invoice.asaasPaymentId = payment.id;
    return this.invoices.save(invoice);
  }

  private async clearStaleAsaasPaymentId(invoice: CompanyInvoice): Promise<CompanyInvoice> {
    if (!invoice.asaasPaymentId) return invoice;
    invoice.asaasPaymentId = null;
    return this.invoices.save(invoice);
  }

  private async syncPaidFromAsaas(invoice: CompanyInvoice): Promise<CompanyInvoice> {
    if (invoice.status === 'paid' || !invoice.asaasPaymentId || !this.asaas.isConfigured()) {
      return invoice;
    }
    const payment = await this.asaas.getPaymentIfExists(invoice.asaasPaymentId);
    if (!payment) {
      return this.clearStaleAsaasPaymentId(invoice);
    }
    if (!PAID_ASAAS_STATUSES.has(payment.status) && !asaasPaymentSucceeded(payment.status)) {
      return invoice;
    }
    invoice.status = 'paid';
    invoice.paidAt = payment.paymentDate
      ? new Date(`${payment.paymentDate}T12:00:00.000Z`)
      : new Date();
    invoice = await this.invoices.save(invoice);
    await this.corporateInvoiceFinance.syncInvoiceWhenPaid(invoice, payment);
    return invoice;
  }

  private payerDefaults(company: Company): CorporateCheckoutPayerDefaults | null {
    const cnpj = (company.cnpj ?? '').replace(/\D/g, '');
    if (cnpj.length !== 14) return null;
    const name = company.tradeName?.trim() || company.legalName;
    const email =
      company.email?.trim() ||
      `financeiro+${company.id.slice(0, 8)}@corporate.movly.local`;
    const phone = (company.phone ?? '').replace(/\D/g, '').slice(0, 11) || '11999999999';
    return { name, email, cpfCnpj: cnpj, phone };
  }

  private holderInfoForCard(
    company: Company,
    body: PublicInvoiceCheckoutCreditCardBody,
  ) {
    const defaults = this.payerDefaults(company);
    const postalCode =
      body.postalCode?.replace(/\D/g, '').trim() ||
      this.config.get<string>('ASAAS_DEFAULT_POSTAL_CODE')?.trim() ||
      '01310100';
    const addressNumber =
      body.addressNumber?.trim() ||
      this.config.get<string>('ASAAS_DEFAULT_ADDRESS_NUMBER')?.trim() ||
      '100';
    const cpfCnpj = (body.holderCpfCnpj ?? defaults?.cpfCnpj ?? '').replace(/\D/g, '');
    if (cpfCnpj.length !== 11 && cpfCnpj.length !== 14) {
      throw new BadRequestException('Informe um CPF ou CNPJ válido do titular do cartão.');
    }
    const email = body.holderEmail?.trim() || defaults?.email;
    const phone = (body.holderPhone ?? defaults?.phone ?? '').replace(/\D/g, '').slice(0, 11);
    if (!email || phone.length < 10) {
      throw new BadRequestException('E-mail e telefone do titular são obrigatórios.');
    }
    const name = body.holderName?.trim();
    if (!name) {
      throw new BadRequestException('Nome impresso no cartão é obrigatório.');
    }
    return {
      name,
      email,
      cpfCnpj,
      postalCode,
      addressNumber,
      phone,
      mobilePhone: phone,
    };
  }

  private async paymentPresentation(
    invoice: CompanyInvoice,
  ): Promise<{
    gatewayConfigured: boolean;
    availableBillingTypes: CorporateCheckoutBillingType[];
    selectedBillingType: CorporateCheckoutBillingType | null;
    asaasStatus: string | null;
    bankSlipUrl: string | null;
    dueDate: string | null;
    boletoIdentificationField: string | null;
    boletoBarCode: string | null;
    pixQrCodeImage: string | null;
    pixCopyPaste: string | null;
    walletPayApiSupported: boolean;
    transactionReceiptUrl: string | null;
    invoiceUrl: string | null;
  }> {
    const base = {
      gatewayConfigured: this.asaas.isConfigured(),
      availableBillingTypes: [...CORPORATE_CHECKOUT_BILLING_TYPES],
      selectedBillingType: null as CorporateCheckoutBillingType | null,
      asaasStatus: null as string | null,
      bankSlipUrl: null as string | null,
      dueDate: null as string | null,
      boletoIdentificationField: null as string | null,
      boletoBarCode: null as string | null,
      pixQrCodeImage: null as string | null,
      pixCopyPaste: null as string | null,
      walletPayApiSupported: false,
      transactionReceiptUrl: null as string | null,
      invoiceUrl: null as string | null,
    };
    if (!this.asaas.isConfigured() || !invoice.asaasPaymentId?.trim()) {
      return base;
    }

    if (invoice.status === 'paid') {
      const asaasPayment = await this.asaas.getPaymentIfExists(invoice.asaasPaymentId);
      if (!asaasPayment) return base;
      base.asaasStatus = asaasPayment.status ?? null;
      base.transactionReceiptUrl = asaasPayment.transactionReceiptUrl?.trim() || null;
      base.invoiceUrl = asaasPayment.invoiceUrl?.trim() || null;
      const selected = normalizeBillingType(asaasPayment.billingType);
      if (selected && isCorporateCheckoutBillingType(selected)) {
        base.selectedBillingType = selected;
      }
      return base;
    }

    const asaasPayment = await this.asaas.getPaymentIfExists(invoice.asaasPaymentId);
    if (!asaasPayment) {
      await this.clearStaleAsaasPaymentId(invoice);
      return base;
    }
    const selected = normalizeBillingType(asaasPayment.billingType);
    base.asaasStatus = asaasPayment.status ?? null;
    base.bankSlipUrl = asaasPayment.bankSlipUrl?.trim() || null;
    base.dueDate = asaasPayment.dueDate?.trim() || null;
    if (selected && isCorporateCheckoutBillingType(selected)) {
      base.selectedBillingType = selected;
    }

    const pixType =
      selected === 'PIX' || asaasPayment.billingType?.toUpperCase() === 'PIX';
    if (pixType && invoice.status === 'open') {
      try {
        const pix = await this.asaas.getPaymentPixQrCode(invoice.asaasPaymentId);
        base.pixQrCodeImage = pix.encodedImage?.trim() || null;
        base.pixCopyPaste = pix.payload?.trim() || null;
      } catch {
        /* PIX em processamento */
      }
    }

    if (selected === 'BOLETO' && invoice.asaasPaymentId) {
      try {
        const line = await this.asaas.getPaymentIdentificationField(invoice.asaasPaymentId);
        base.boletoIdentificationField = line.identificationField?.trim() || null;
        base.boletoBarCode = line.barCode?.trim() || null;
      } catch {
        /* boleto em geração */
      }
    }

    return base;
  }

  /** URL do comprovante Asaas (transação ou fatura) para faturas pagas. */
  async resolveReceiptUrl(invoice: CompanyInvoice): Promise<string | null> {
    if (invoice.status !== 'paid' || !this.asaas.isConfigured()) return null;
    const paymentId = invoice.asaasPaymentId?.trim();
    if (!paymentId) return null;
    const asaasPayment = await this.asaas.getPaymentIfExists(paymentId);
    if (!asaasPayment) return null;
    return asaasPayment.transactionReceiptUrl?.trim() || asaasPayment.invoiceUrl?.trim() || null;
  }

  private async buildPublicCheckout(invoice: CompanyInvoice, company: Company): Promise<PublicInvoiceCheckout> {
    invoice = await this.syncPaidFromAsaas(invoice);
    const payment = await this.paymentPresentation(invoice);
    const usage = await this.usageForInvoice(invoice);
    let savedPaymentMethods: CompanyPaymentMethodDto[] = [];
    try {
      savedPaymentMethods = (await this.companyPayments.listForCompany(company.id)).filter(
        (m) => !m.isExpired,
      );
    } catch {
      savedPaymentMethods = [];
    }

    return {
      companyName: company.tradeName?.trim() || company.legalName,
      monthKey: invoice.monthKey,
      monthLabel: monthLabelPt(invoice.monthKey),
      activeEmployees: invoice.activeEmployees,
      unitAmount: Number(invoice.unitAmount),
      totalAmount: Number(invoice.totalAmount),
      status: invoice.status,
      paidAt: invoice.paidAt?.toISOString() ?? null,
      generatedAt: invoice.generatedAt.toISOString(),
      payerDefaults: this.payerDefaults(company),
      usage,
      savedPaymentMethods,
      payment,
    };
  }

  async getPublicEmployeeCheckIns(checkoutToken: string, employeeId: string) {
    const { company, invoice } = await this.invoiceFromCheckoutToken(checkoutToken);
    return this.employees.getEmployeeCheckInsForMonth(company.id, employeeId, invoice.monthKey);
  }

  async payPublicCheckoutCreditCard(
    checkoutToken: string,
    body: PublicInvoiceCheckoutCreditCardBody,
    remoteIp: string,
  ): Promise<PublicInvoiceCheckout> {
    const token = checkoutToken?.trim();
    if (!token) throw new NotFoundException('Link inválido.');

    let invoice = await this.invoices.findOne({ where: { checkoutToken: token } });
    if (!invoice) throw new NotFoundException('Fatura não encontrada ou link expirado.');
    if (invoice.status === 'paid') {
      throw new BadRequestException('Esta fatura já está paga.');
    }
    if (!this.asaas.isConfigured()) {
      throw new BadRequestException('Pagamento online indisponível.');
    }

    const company = await this.access.findCompanyById(invoice.companyId);
    if (!company) throw new NotFoundException('Empresa não encontrada.');

    const savedMethodId = body.savedPaymentMethodId?.trim();
    const holderName = body.holderName?.trim();
    const number = body.number?.replace(/\D/g, '') ?? '';
    const expiryMonth = body.expiryMonth?.replace(/\D/g, '').padStart(2, '0') ?? '';
    let expiryYear = body.expiryYear?.replace(/\D/g, '') ?? '';
    const ccv = body.ccv?.replace(/\D/g, '') ?? '';

    let creditCardToken: string | undefined;
    if (savedMethodId) {
      const saved = await this.companyPayments.findValidMethod(company.id, savedMethodId);
      creditCardToken = saved.creditCardToken;
    } else {
      if (!holderName || !number || !expiryMonth || !expiryYear || !ccv) {
        throw new BadRequestException('Preencha todos os dados do cartão.');
      }
      if (expiryYear.length === 2) expiryYear = `20${expiryYear}`;
      if (expiryYear.length !== 4) {
        throw new BadRequestException('Validade do cartão inválida.');
      }
    }

    if (invoice.asaasPaymentId) {
      try {
        const current = await this.asaas.getPayment(invoice.asaasPaymentId);
        if (current?.id && paymentReplaceable(current)) {
          await this.asaas.deletePayment(current.id).catch(() => undefined);
        }
      } catch {
        /* ignore */
      }
      invoice.asaasPaymentId = null;
    }

    const customerId = await this.ensureAsaasCustomer(company);
    const label = monthLabelPt(invoice.monthKey);
    const value = Number(invoice.totalAmount);
    const ip = remoteIp.trim() || '127.0.0.1';

    if (!creditCardToken) {
      const holderInfo = this.holderInfoForCard(company, {
        ...body,
        holderName: holderName!,
      });
      if (body.saveCard) {
        const tokenized = await this.asaas.tokenizeCreditCard({
          customerId,
          creditCard: {
            holderName: holderName!,
            number,
            expiryMonth,
            expiryYear,
            ccv,
          },
          creditCardHolderInfo: holderInfo,
          remoteIp: ip,
        });
        creditCardToken = tokenized.creditCardToken;
        await this.companyPayments.saveTokenizedCard(company, customerId, creditCardToken, {
          holderName: holderName!,
          lastFourDigits: number.slice(-4),
          brand: inferCardBrand(number),
          expiryMonth,
          expiryYear,
          setAsDefault: true,
        });
      }
    }

    const payment = await this.asaas.createAndCaptureCreditCardPayment(
      creditCardToken
        ? {
            customerId,
            value,
            description: `Benefício Movly — ${label} · ${company.tradeName || company.legalName}`,
            externalReference: `company_invoice:${invoice.id}`,
            remoteIp: ip,
            creditCardToken,
          }
        : {
            customerId,
            value,
            description: `Benefício Movly — ${label} · ${company.tradeName || company.legalName}`,
            externalReference: `company_invoice:${invoice.id}`,
            remoteIp: ip,
            creditCard: {
              holderName: holderName!,
              number,
              expiryMonth,
              expiryYear,
              ccv,
            },
            creditCardHolderInfo: this.holderInfoForCard(company, {
              ...body,
              holderName: holderName!,
            }),
          },
    );

    invoice.asaasPaymentId = payment.id;
    if (asaasPaymentSucceeded(payment.status) || PAID_ASAAS_STATUSES.has(payment.status ?? '')) {
      invoice.status = 'paid';
      invoice.paidAt = payment.paymentDate
        ? new Date(`${payment.paymentDate}T12:00:00.000Z`)
        : new Date();
    }
    invoice = await this.invoices.save(invoice);
    if (invoice.status === 'paid') {
      await this.corporateInvoiceFinance.syncInvoiceWhenPaid(invoice, payment);
    }
    return this.buildPublicCheckout(invoice, company);
  }

  async createOrRefreshCheckoutLink(
    companyId: string,
    monthKey: string,
  ): Promise<InvoiceCheckoutLink> {
    if (monthKey >= currentMonthKey()) {
      throw new BadRequestException(
        'O link de pagamento só pode ser gerado após o encerramento do mês.',
      );
    }
    const { company, invoice: raw } = await this.invoiceForAdmin(companyId, monthKey);
    if (raw.status === 'paid') {
      throw new BadRequestException('Esta fatura já está paga.');
    }

    let invoice = raw;
    if (!invoice.checkoutToken) {
      invoice.checkoutToken = this.newCheckoutToken();
      invoice = await this.invoices.save(invoice);
    }

    return {
      checkoutToken: invoice.checkoutToken!,
      checkoutUrl: this.checkoutUrl(invoice.checkoutToken!),
      invoiceId: invoice.id,
      monthKey: invoice.monthKey,
      status: invoice.status,
    };
  }

  async getPublicCheckout(checkoutToken: string): Promise<PublicInvoiceCheckout> {
    const token = checkoutToken?.trim();
    if (!token) throw new NotFoundException('Link inválido.');

    let invoice = await this.invoices.findOne({ where: { checkoutToken: token } });
    if (!invoice) throw new NotFoundException('Fatura não encontrada ou link expirado.');

    const company = await this.access.findCompanyById(invoice.companyId);
    if (!company) throw new NotFoundException('Empresa não encontrada.');

    return this.buildPublicCheckout(invoice, company);
  }

  async selectPublicCheckoutBillingType(
    checkoutToken: string,
    billingTypeRaw: string,
  ): Promise<PublicInvoiceCheckout> {
    const token = checkoutToken?.trim();
    if (!token) throw new NotFoundException('Link inválido.');

    const billingType = normalizeBillingType(billingTypeRaw);
    if (!billingType || !isCorporateCheckoutBillingType(billingType)) {
      throw new BadRequestException('Informe cartão (CREDIT_CARD), PIX ou boleto (BOLETO).');
    }

    let invoice = await this.invoices.findOne({ where: { checkoutToken: token } });
    if (!invoice) throw new NotFoundException('Fatura não encontrada ou link expirado.');
    if (invoice.status === 'paid') {
      throw new BadRequestException('Esta fatura já está paga.');
    }

    const company = await this.access.findCompanyById(invoice.companyId);
    if (!company) throw new NotFoundException('Empresa não encontrada.');

    if (this.asaas.isConfigured()) {
      invoice = await this.ensureAsaasPayment(company, invoice, billingType);
    }

    return this.buildPublicCheckout(invoice, company);
  }
}