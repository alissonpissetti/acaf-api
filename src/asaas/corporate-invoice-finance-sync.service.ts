import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AccountReceivable } from '../finance/account-receivable.entity';
import { Company } from '../corporate/company.entity';
import { CompanyInvoice } from '../corporate/company-invoice.entity';
import type { AsaasPayment } from './asaas.types';
import { AsaasClient } from './asaas.client';
import { ConnectFinanceSyncService } from './connect-finance-sync.service';
import { CONNECT_RECEIVABLE_CATEGORY_CORPORATE_INVOICE } from './connect-finance-receivable';

const INVOICE_REF = /^company_invoice:([0-9a-f-]{36})$/i;

/** Vencimento operacional alinhado ao mês da fatura (evita recebível cair no mês do pagamento). */
function dueDateForInvoiceMonth(monthKey: string): string {
  const [year, month] = String(monthKey).split('-').map((v) => Number(v));
  if (!year || !month) return new Date().toISOString().slice(0, 10);
  const lastDay = new Date(year, month, 0).getDate();
  const m = String(month).padStart(2, '0');
  const d = String(lastDay).padStart(2, '0');
  return `${year}-${m}-${d}`;
}

function monthLabelPt(monthKey: string): string {
  const [year, month] = String(monthKey).split('-');
  if (!year || !month) return monthKey;
  const date = new Date(Number(year), Number(month) - 1, 1);
  return date.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
}

export function companyInvoiceIdFromAsaasExternalReference(
  externalReference: string | null | undefined,
): string | null {
  const ref = externalReference?.trim() ?? '';
  const m = ref.match(INVOICE_REF);
  return m ? m[1] : null;
}

@Injectable()
export class CorporateInvoiceFinanceSyncService {
  private readonly log = new Logger(CorporateInvoiceFinanceSyncService.name);

  constructor(
    @InjectRepository(CompanyInvoice)
    private readonly invoices: Repository<CompanyInvoice>,
    @InjectRepository(Company)
    private readonly companies: Repository<Company>,
    @InjectRepository(AccountReceivable)
    private readonly receivables: Repository<AccountReceivable>,
    private readonly connectFinance: ConnectFinanceSyncService,
    private readonly asaas: AsaasClient,
  ) {}

  /** Cria ou atualiza conta a receber (e taxa gateway) para cobrança `company_invoice:*` no Asaas. */
  async syncAsaasPayment(payment: AsaasPayment, webhookEvent?: string | null): Promise<boolean> {
    const invoiceId = companyInvoiceIdFromAsaasExternalReference(payment.externalReference);
    if (!invoiceId || !payment.id?.trim()) return false;

    const invoice = await this.invoices.findOne({ where: { id: invoiceId } });
    if (!invoice) {
      this.log.warn(`Conta a receber corporativa: fatura ${invoiceId} não encontrada (Asaas ${payment.id}).`);
      return false;
    }

    const company = await this.companies.findOne({ where: { id: invoice.companyId } });
    if (!company) {
      this.log.warn(`Conta a receber corporativa: empresa ${invoice.companyId} não encontrada.`);
      return false;
    }

    const companyName = company.tradeName?.trim() || company.legalName;
    const monthLabel = monthLabelPt(invoice.monthKey);
    const description =
      payment.description?.trim() ||
      `Benefício corporativo Movly — ${monthLabel} — ${companyName}`;

    const result = await this.connectFinance.syncAsaasPayment({
      payment,
      holderName: companyName,
      holderKey: `company:${company.id}`,
      companyName,
      category: CONNECT_RECEIVABLE_CATEGORY_CORPORATE_INVOICE,
      description,
      notes: `Fatura mensal corporativa ${invoice.monthKey} (id ${invoice.id}). Asaas ${payment.id}.`,
      webhookEvent: webhookEvent?.trim() || null,
    });

    const receivableId = result.receivableId;
    if (receivableId) {
      const dueDate = dueDateForInvoiceMonth(invoice.monthKey);
      await this.receivables.update({ id: receivableId }, { dueDate });
    } else {
      this.log.warn(
        `Conta a receber não criada para fatura corporativa ${invoice.id} (Asaas ${payment.id}). Verifique centro de custo / plano de contas.`,
      );
    }
    return Boolean(receivableId);
  }

  async syncInvoiceWhenPaid(invoice: CompanyInvoice, payment: AsaasPayment): Promise<void> {
    if (invoice.status !== 'paid') return;
    await this.syncAsaasPayment(payment);
  }

  /** Reprocessa financeiro para fatura já paga (backfill). */
  async backfillReceivableForInvoice(invoiceId: string): Promise<boolean> {
    const invoice = await this.invoices.findOne({ where: { id: invoiceId } });
    if (!invoice?.asaasPaymentId?.trim() || !this.asaas.isConfigured()) return false;
    const payment = await this.asaas.getPaymentIfExists(invoice.asaasPaymentId);
    if (!payment) return false;
    return this.syncAsaasPayment(payment);
  }
}