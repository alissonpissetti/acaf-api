import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  AsaasCustomer,
  AsaasErrorBody,
  AsaasListResponse,
  AsaasPayment,
  AsaasPixQrCode,
  AsaasSubscription,
} from './asaas.types';

export type AsaasBillingType = 'BOLETO' | 'CREDIT_CARD' | 'PIX' | 'UNDEFINED';

const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_SANDBOX_URL = 'https://api-sandbox.asaas.com/v3';

export type AsaasCreditCardInput = {
  holderName: string;
  number: string;
  expiryMonth: string;
  expiryYear: string;
  ccv: string;
};

export type AsaasCreditCardHolderInfo = {
  name: string;
  email: string;
  cpfCnpj: string;
  postalCode: string;
  addressNumber: string;
  phone: string;
  mobilePhone?: string;
};

@Injectable()
export class AsaasClient {
  private readonly apiKey: string | null;
  private readonly baseUrl: string;

  constructor(private readonly config: ConfigService) {
    this.apiKey = this.config.get<string>('ASAAS_API_KEY')?.trim() || null;
    const raw =
      this.config.get<string>('ASAAS_API_URL')?.trim() ||
      this.config.get<string>('ASAAS_API_BASE_URL')?.trim() ||
      DEFAULT_SANDBOX_URL;
    this.baseUrl = raw.replace(/\/$/, '');
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async findCustomerByExternalReference(externalReference: string): Promise<AsaasCustomer | null> {
    const list = await this.get<AsaasListResponse<AsaasCustomer>>('/customers', {
      externalReference,
      limit: '1',
    });
    const row = list.data?.[0];
    return row?.id ? row : null;
  }

  async createCustomer(input: {
    name: string;
    cpfCnpj: string;
    email: string;
    phone?: string;
    externalReference: string;
  }): Promise<AsaasCustomer> {
    return this.post<AsaasCustomer>('/customers', {
      name: input.name,
      cpfCnpj: input.cpfCnpj,
      email: input.email,
      phone: input.phone,
      mobilePhone: input.phone,
      externalReference: input.externalReference,
      notificationDisabled: true,
    });
  }

  async updateCustomer(
    customerId: string,
    patch: { externalReference?: string; name?: string; email?: string },
  ): Promise<AsaasCustomer> {
    return this.put<AsaasCustomer>(`/customers/${encodeURIComponent(customerId)}`, patch);
  }

  async createCreditCardSubscription(input: {
    customerId: string;
    value: number;
    description: string;
    externalReference?: string;
    creditCard?: AsaasCreditCardInput;
    creditCardHolderInfo?: AsaasCreditCardHolderInfo;
    creditCardToken?: string;
    remoteIp?: string;
  }): Promise<AsaasSubscription> {
    const nextDueDate = formatAsaasDate(new Date());
    const body: Record<string, unknown> = {
      customer: input.customerId,
      billingType: 'CREDIT_CARD',
      cycle: 'MONTHLY',
      value: input.value,
      nextDueDate,
      description: input.description,
      externalReference: input.externalReference,
    };
    const token = input.creditCardToken?.trim();
    if (token) {
      body.creditCardToken = token;
      const remoteIp = input.remoteIp?.trim();
      if (remoteIp) body.remoteIp = remoteIp;
    } else if (input.creditCard && input.creditCardHolderInfo) {
      body.creditCard = input.creditCard;
      body.creditCardHolderInfo = input.creditCardHolderInfo;
    } else {
      throw new Error('Informe creditCardToken ou creditCard.');
    }
    return this.post<AsaasSubscription>('/subscriptions', body);
  }

  async getSubscription(subscriptionId: string): Promise<AsaasSubscription> {
    return this.get<AsaasSubscription>(`/subscriptions/${encodeURIComponent(subscriptionId)}`);
  }

  async updateSubscription(
    subscriptionId: string,
    patch: { value?: number; description?: string; externalReference?: string },
  ): Promise<AsaasSubscription> {
    return this.put<AsaasSubscription>(`/subscriptions/${encodeURIComponent(subscriptionId)}`, patch);
  }

  /**
   * Atualiza o cartão da recorrência (`PUT /subscriptions/{id}/creditCard`).
   * Preferir `creditCardToken` tokenizado no cadastro — ver tokenizeCreditCard.
   */
  async updateCreditCardSubscription(
    subscriptionId: string,
    input: {
      remoteIp: string;
      creditCard?: AsaasCreditCardInput;
      creditCardHolderInfo?: AsaasCreditCardHolderInfo;
      creditCardToken?: string;
    },
  ): Promise<AsaasSubscription> {
    const body: Record<string, unknown> = { remoteIp: input.remoteIp };
    const token = input.creditCardToken?.trim();
    if (token) {
      body.creditCardToken = token;
    } else if (input.creditCard && input.creditCardHolderInfo) {
      body.creditCard = input.creditCard;
      body.creditCardHolderInfo = input.creditCardHolderInfo;
    } else {
      throw new Error('Informe creditCardToken ou creditCard.');
    }
    return this.put<AsaasSubscription>(
      `/subscriptions/${encodeURIComponent(subscriptionId)}/creditCard`,
      body,
    );
  }

  /** Tokeniza cartão do customer para reutilizar em assinaturas sem reenviar PAN/CVV. */
  async tokenizeCreditCard(input: {
    customerId: string;
    creditCard: AsaasCreditCardInput;
    creditCardHolderInfo: AsaasCreditCardHolderInfo;
    remoteIp: string;
  }): Promise<{ creditCardToken: string }> {
    const row = await this.post<{ creditCardToken?: string }>('/creditCard/tokenizeCreditCard', {
      customer: input.customerId,
      creditCard: input.creditCard,
      creditCardHolderInfo: input.creditCardHolderInfo,
      remoteIp: input.remoteIp,
    });
    const token = row.creditCardToken?.trim();
    if (!token) {
      throw new Error('Token de cartão não retornado pelo Asaas.');
    }
    return { creditCardToken: token };
  }

  async createCustomerCreditCardPayment(input: {
    customerId: string;
    value: number;
    description: string;
    externalReference?: string;
  }): Promise<AsaasPayment> {
    const dueDate = formatAsaasDate(new Date());
    return this.post<AsaasPayment>('/payments', {
      customer: input.customerId,
      billingType: 'CREDIT_CARD',
      value: input.value,
      dueDate,
      description: input.description,
      externalReference: input.externalReference,
    });
  }

  async listSubscriptionPayments(subscriptionId: string, limit = 5): Promise<AsaasPayment[]> {
    const list = await this.get<AsaasListResponse<AsaasPayment>>(
      `/subscriptions/${encodeURIComponent(subscriptionId)}/payments`,
      { limit: String(limit) },
    );
    return list.data ?? [];
  }

  async getPayment(paymentId: string): Promise<AsaasPayment> {
    return this.get<AsaasPayment>(`/payments/${encodeURIComponent(paymentId)}`);
  }

  async listPayments(query: Record<string, string>): Promise<AsaasPayment[]> {
    const list = await this.get<AsaasListResponse<AsaasPayment>>('/payments', query);
    return list.data ?? [];
  }

  /** `null` quando o id não existe no ambiente Asaas atual (ex.: cobrança de produção com API sandbox). */
  async getPaymentIfExists(paymentId: string): Promise<AsaasPayment | null> {
    try {
      return await this.getPayment(paymentId);
    } catch (error) {
      if (asaasGatewayNotFoundError(error)) return null;
      throw error;
    }
  }

  async createBillingPayment(input: {
    customerId: string;
    billingType: AsaasBillingType;
    value: number;
    dueDate?: string;
    description: string;
    externalReference?: string;
  }): Promise<AsaasPayment> {
    const dueDate = input.dueDate?.trim() || formatAsaasDate(new Date());
    return this.post<AsaasPayment>('/payments', {
      customer: input.customerId,
      billingType: input.billingType,
      value: input.value,
      dueDate,
      description: input.description,
      externalReference: input.externalReference,
    });
  }

  async createAndCaptureCreditCardPayment(input: {
    customerId: string;
    value: number;
    description: string;
    externalReference?: string;
    creditCard?: AsaasCreditCardInput;
    creditCardHolderInfo?: AsaasCreditCardHolderInfo;
    creditCardToken?: string;
    remoteIp: string;
  }): Promise<AsaasPayment> {
    const dueDate = formatAsaasDate(new Date());
    const body: Record<string, unknown> = {
      customer: input.customerId,
      billingType: 'CREDIT_CARD',
      value: input.value,
      dueDate,
      description: input.description,
      externalReference: input.externalReference,
      remoteIp: input.remoteIp.trim(),
    };
    const token = input.creditCardToken?.trim();
    if (token) {
      body.creditCardToken = token;
    } else if (input.creditCard && input.creditCardHolderInfo) {
      body.creditCard = input.creditCard;
      body.creditCardHolderInfo = input.creditCardHolderInfo;
    } else {
      throw new Error('Informe creditCardToken ou creditCard.');
    }
    return this.post<AsaasPayment>('/payments', body, { timeoutMs: 65_000 });
  }

  async getPaymentIdentificationField(paymentId: string): Promise<{
    identificationField?: string;
    barCode?: string;
    nossoNumero?: string;
  }> {
    return this.get(`/payments/${encodeURIComponent(paymentId)}/identificationField`);
  }

  async getPaymentPixQrCode(paymentId: string): Promise<AsaasPixQrCode> {
    return this.get<AsaasPixQrCode>(`/payments/${encodeURIComponent(paymentId)}/pixQrCode`);
  }

  /**
   * Cancela (remove) a assinatura recorrente no Asaas. Retorna false se já estava removida/inativa.
   */
  async deleteSubscription(subscriptionId: string): Promise<boolean> {
    const id = subscriptionId?.trim();
    if (!id) return false;
    const current = await this.getSubscription(id);
    const state = current as unknown as { deleted?: boolean; status?: string };
    if (state.deleted === true || state.status === 'INACTIVE') return false;
    await this.request<unknown>('DELETE', `${this.baseUrl}/subscriptions/${encodeURIComponent(id)}`);
    return true;
  }

  async deletePayment(paymentId: string): Promise<void> {
    const id = paymentId?.trim();
    if (!id) return;
    await this.request<void>('DELETE', `${this.baseUrl}/payments/${encodeURIComponent(id)}`);
  }

  /** Estorno total (PIX ou cartão) no Asaas. */
  async refundPayment(
    paymentId: string,
    input?: { value?: number; description?: string },
  ): Promise<void> {
    const id = paymentId?.trim();
    if (!id) {
      throw new Error('paymentId obrigatório para estorno.');
    }
    const body: Record<string, unknown> = {};
    if (input?.value != null && Number.isFinite(input.value) && input.value > 0) {
      body.value = Math.round(input.value * 100) / 100;
    }
    if (input?.description?.trim()) {
      body.description = input.description.trim();
    }
    await this.post(`/payments/${encodeURIComponent(id)}/refund`, body);
  }

  private async get<T>(path: string, query?: Record<string, string>): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v) url.searchParams.set(k, v);
      }
    }
    return this.request<T>('GET', url.toString());
  }

  private async post<T>(
    path: string,
    body: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    return this.request<T>('POST', `${this.baseUrl}${path}`, body, options);
  }

  private async put<T>(path: string, body: Record<string, unknown>): Promise<T> {
    return this.request<T>('PUT', `${this.baseUrl}${path}`, body);
  }

  private async request<T>(
    method: string,
    url: string,
    body?: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    if (!this.apiKey) {
      throw new Error('ASAAS_API_KEY não configurada.');
    }
    const controller = new AbortController();
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
        access_token: this.apiKey,
        'User-Agent': 'MovlyPlatform/1.0',
      };
      const init: RequestInit = { method, headers, signal: controller.signal };
      if (body != null) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const response = await fetch(url, init);
      const data = (await response.json().catch(() => null)) as (T & AsaasErrorBody) | null;
      if (!response.ok) {
        throw new BadRequestException(this.messageFromAsaas(data, response.status));
      }
      if (data == null) {
        throw new Error('Resposta vazia do Asaas.');
      }
      return data;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('Tempo esgotado ao comunicar com o Asaas.');
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private messageFromAsaas(data: AsaasErrorBody | null, status: number): string {
    const errors = data?.errors;
    if (Array.isArray(errors) && errors.length) {
      const parts = errors
        .map((e) => e.description?.trim() || e.code?.trim())
        .filter(Boolean) as string[];
      if (parts.length) return parts.join(' ');
    }
    return `Falha no gateway de pagamento (HTTP ${status}).`;
  }
}

/** Cobrança inexistente no ambiente (404 do Asaas). */
export function asaasGatewayNotFoundError(error: unknown): boolean {
  if (!(error instanceof BadRequestException)) return false;
  const res = error.getResponse();
  const msg =
    typeof res === 'string'
      ? res
      : res && typeof res === 'object' && 'message' in res
        ? String((res as { message?: string | string[] }).message ?? '')
        : error.message;
  const text = (Array.isArray(msg) ? msg.join(' ') : msg).toLowerCase();
  return text.includes('http 404') || text.includes('não encontrad') || text.includes('not found');
}

function formatAsaasDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Estados que indicam cobrança autorizada ou recebida no cartão. */
export function asaasPaymentSucceeded(status: string | undefined): boolean {
  const s = (status ?? '').toUpperCase();
  return s === 'CONFIRMED' || s === 'RECEIVED' || s === 'RECEIVED_IN_CASH';
}

/** Pagamento ainda em processamento no cartão (sandbox pode demorar segundos). */
export function asaasPaymentPending(status: string | undefined): boolean {
  const s = (status ?? '').toUpperCase();
  return s === 'PENDING' || s === 'AUTHORIZED';
}

/** Resultado de cobrança da assinatura Movly exposto ao app (upgrade / checkout). */
export type ConnectPaymentOutcome = 'confirmed' | 'pending_payment' | 'failed';

/** CONFIRMED/RECEIVED quitam recebível; PENDING/AUTHORIZED aguardam; demais = falha. */
export function connectPaymentOutcomeFromAsaasStatus(
  status: string | undefined,
): ConnectPaymentOutcome {
  if (asaasPaymentSucceeded(status)) return 'confirmed';
  if (asaasPaymentPending(status)) return 'pending_payment';
  return 'failed';
}
