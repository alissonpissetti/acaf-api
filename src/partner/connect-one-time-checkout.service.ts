import { BadRequestException, Inject, Injectable, NotFoundException, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  AsaasClient,
  asaasPaymentPending,
  asaasPaymentSucceeded,
} from '../asaas/asaas.client';
import {
  buildCreditCardHolderInfo,
  parseConnectCardInput,
  resolveAsaasRemoteIp,
  resolveConnectCheckoutCpf,
  resolveHolderPhone,
} from '../asaas/connect-card-input';
import { resolveConnectAsaasCustomerId } from '../asaas/connect-asaas-customer';
import type { AsaasPayment } from '../asaas/asaas.types';
import { connectFallbackMemberEmail } from '../asaas/connect-checkout-identity';
import { UsersService } from '../users/users.service';
import {
  findConnectMemberForPlatformUser,
  findConnectSavedPaymentMethod,
  reconcileConnectMemberForPlatformUser,
} from './connectMember';
import type { ConnectMemberRecord } from './types';
import { PartnerStorePersistenceService } from './partner-store-persistence.service';
import { loadStore, updateStore } from './store';
import type { ConnectOneTimeCheckoutRecord } from './types';

type OneTimeRow = ConnectOneTimeCheckoutRecord & { paymentId: string };

export type OneTimeCardChargeInput = {
  method?: 'credit_card' | 'apple_pay';
  cardLastFour?: string;
  paymentMethodId?: string;
  card?: {
    holderName: string;
    number: string;
    expiryMonth: string;
    expiryYear: string;
    cvv: string;
    brand?: string;
  };
  remoteIp?: string;
};

@Injectable()
export class ConnectOneTimeCheckoutService {
  private static readonly MAX_AGE_MS = 48 * 60 * 60 * 1000;

  constructor(
    private readonly asaas: AsaasClient,
    private readonly config: ConfigService,
    private readonly storePersistence: PartnerStorePersistenceService,
    @Inject(forwardRef(() => UsersService))
    private readonly users: UsersService,
  ) {}

  private static amountsMatch(a: number, b: number): boolean {
    return Math.abs(a - b) < 0.009;
  }

  /** Status e datas de compensação devolvidos pelo Asaas (YYYY-MM-DD). */
  private static asaasSnapshot(p: AsaasPayment | null | undefined): Pick<
    ConnectOneTimeCheckoutRecord,
    'asaasStatus' | 'confirmedDate' | 'paymentDate' | 'estimatedCreditDate' | 'creditDate'
  > {
    if (!p) return {};
    const d = (v?: string) => (v?.trim() ? v.trim().slice(0, 10) : undefined);
    return {
      asaasStatus: p.status ? String(p.status).toUpperCase() : undefined,
      confirmedDate: d(p.confirmedDate),
      paymentDate: d(p.paymentDate) ?? d(p.clientPaymentDate),
      estimatedCreditDate: d(p.estimatedCreditDate),
      creditDate: d(p.creditDate),
    };
  }

  private readRows(): Map<string, OneTimeRow> {
    const store = loadStore();
    const raw = store.connectOneTimeCheckouts ?? {};
    const now = Date.now();
    const map = new Map<string, OneTimeRow>();
    let pruned = false;
    for (const [paymentId, row] of Object.entries(raw)) {
      if (!row || now - row.createdAt > ConnectOneTimeCheckoutService.MAX_AGE_MS) {
        pruned = true;
        continue;
      }
      map.set(paymentId, { ...row, paymentId });
    }
    if (pruned) {
      this.writeRows(map);
    }
    return map;
  }

  private toCheckoutRecord(row: OneTimeRow): ConnectOneTimeCheckoutRecord {
    return {
      userId: row.userId,
      amount: row.amount,
      method: row.method,
      status: row.status,
      createdAt: row.createdAt,
      pixSessionId: row.pixSessionId,
      asaasPaymentId: row.asaasPaymentId,
      asaasStatus: row.asaasStatus,
      confirmedDate: row.confirmedDate,
      paymentDate: row.paymentDate,
      estimatedCreditDate: row.estimatedCreditDate,
      creditDate: row.creditDate,
    };
  }

  private writeRows(map: Map<string, OneTimeRow>) {
    updateStore((s) => {
      const next = { ...(s.connectOneTimeCheckouts ?? {}) };
      for (const [id, row] of map) {
        next[id] = this.toCheckoutRecord(row);
      }
      return { ...s, connectOneTimeCheckouts: next };
    });
  }

  private upsertOneTimeRow(row: OneTimeRow): void {
    const id = row.paymentId;
    updateStore((s) => ({
      ...s,
      connectOneTimeCheckouts: {
        ...(s.connectOneTimeCheckouts ?? {}),
        [id]: this.toCheckoutRecord(row),
      },
    }));
  }

  private async commitRows(map: Map<string, OneTimeRow>): Promise<void> {
    this.writeRows(map);
    void this.storePersistence.whenPersisted();
  }

  private commitOneTimeRow(row: OneTimeRow): void {
    this.upsertOneTimeRow(row);
    void this.storePersistence.whenPersisted();
  }

  private async recoverPaidCheckoutRowForRefund(
    userId: string,
    paymentId: string,
  ): Promise<OneTimeRow | null> {
    if (!this.asaas.isConfigured()) return null;
    const externalReference = `connect-one-time:${paymentId}`;
    try {
      const payments = await this.asaas.listPayments({ externalReference, limit: '5' });
      const hit = payments.find((p) => asaasPaymentSucceeded(p.status));
      if (!hit?.id) return null;
      const value = Number(hit.value);
      if (!Number.isFinite(value) || value <= 0) return null;
      const billing = String(hit.billingType ?? '').toUpperCase();
      const method: ConnectOneTimeCheckoutRecord['method'] =
        billing === 'PIX' ? 'pix' : 'credit_card';
      return {
        paymentId,
        userId,
        amount: value,
        method,
        status: 'consumed',
        createdAt: Date.now(),
        asaasPaymentId: hit.id,
      };
    } catch {
      return null;
    }
  }

  private async recoverPaidCheckoutRow(
    userId: string,
    paymentId: string,
    expectedAmount: number,
  ): Promise<OneTimeRow | null> {
    const row = await this.recoverPixCheckoutRowFromAsaas(userId, paymentId, expectedAmount);
    if (!row || row.status !== 'paid') return null;
    return row;
  }

  /**
   * Reconstrói o checkout no store a partir do Asaas quando o JSON local foi perdido
   * (restart da API, outra instância, etc.), usando externalReference connect-one-time:{paymentId}.
   */
  private async recoverPixCheckoutRowFromAsaas(
    userId: string,
    paymentId: string,
    expectedAmount: number,
  ): Promise<OneTimeRow | null> {
    if (!this.asaas.isConfigured()) return null;
    const externalReference = `connect-one-time:${paymentId}`;
    try {
      const payments = await this.asaas.listPayments({ externalReference, limit: '10' });
      const pixPayments = payments.filter(
        (p) => String(p.billingType ?? '').toUpperCase() === 'PIX',
      );
      if (pixPayments.length === 0) return null;

      const paidHit = pixPayments.find((p) => asaasPaymentSucceeded(p.status));
      const pendingHit = pixPayments.find((p) => asaasPaymentPending(p.status));
      const hit = paidHit ?? pendingHit ?? pixPayments[0];
      if (!hit?.id) return null;

      const value = Number(hit.value);
      if (!Number.isFinite(value) || !ConnectOneTimeCheckoutService.amountsMatch(value, expectedAmount)) {
        return null;
      }

      const status: ConnectOneTimeCheckoutRecord['status'] = asaasPaymentSucceeded(hit.status)
        ? 'paid'
        : asaasPaymentPending(hit.status)
          ? 'pix_pending'
          : 'pix_pending';

      return {
        paymentId,
        userId,
        amount: value,
        method: 'pix',
        status,
        createdAt: Date.now(),
        asaasPaymentId: hit.id,
        ...ConnectOneTimeCheckoutService.asaasSnapshot(hit),
      };
    } catch {
      return null;
    }
  }

  private async ensurePixCheckoutRow(
    userId: string,
    paymentId: string,
    amount: number,
  ): Promise<{ map: Map<string, OneTimeRow>; row: OneTimeRow }> {
    const trimmedUser = userId.trim();
    const id = paymentId.trim();
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Valor inválido.');
    }

    let map = this.readRows();
    const existing = map.get(id);
    if (existing) {
      if (existing.userId.trim() !== trimmedUser) {
        throw new NotFoundException('PIX não encontrado. Gere o código novamente.');
      }
      if (!ConnectOneTimeCheckoutService.amountsMatch(existing.amount, amount)) {
        throw new BadRequestException('Valor do PIX não confere com o checkout.');
      }
      return { map, row: existing };
    }

    const recovered = await this.recoverPixCheckoutRowFromAsaas(trimmedUser, id, amount);
    if (!recovered) {
      throw new NotFoundException('PIX não encontrado. Gere o código novamente.');
    }
    map.set(id, recovered);
    await this.commitRows(map);
    return { map, row: recovered };
  }

  private async resolveMember(userId: string): Promise<{ name: string; member: ConnectMemberRecord }> {
    const user = await this.users.findById(userId.trim());
    if (!user?.active) {
      throw new BadRequestException('Entre na sua conta Movly para pagar.');
    }
    updateStore((s) => {
      reconcileConnectMemberForPlatformUser(s, {
        id: user.id,
        name: user.name,
        email: user.email,
        cpf: user.cpf,
      });
    });
    const store = loadStore();
    const member = findConnectMemberForPlatformUser(store, {
      id: user.id,
      name: user.name,
      email: user.email,
      cpf: user.cpf,
    });
    if (!member) {
      throw new BadRequestException('Não foi possível vincular sua conta para cobrança.');
    }
    return { name: user.name.trim(), member };
  }

  private async asaasCustomerId(
    userId: string,
    member: ConnectMemberRecord,
    holderName: string,
    holderCpf?: string | null,
    holderPhone?: string | null,
    holderEmail?: string | null,
  ): Promise<string> {
    return resolveConnectAsaasCustomerId(this.asaas, this.config, member, holderName, {
      platformUserId: userId,
      holderCpf: holderCpf ?? member.holderCpf,
      holderPhone: holderPhone ?? member.holderPhone,
      holderEmail: holderEmail ?? member.holderEmail,
    });
  }

  async startPixSession(userId: string, amount: number) {
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Valor inválido para PIX.');
    }
    if (!this.asaas.isConfigured()) {
      throw new BadRequestException(
        'Pagamento PIX indisponível: configure ASAAS_API_KEY (sandbox ou produção) na API.',
      );
    }

    const { name, member } = await this.resolveMember(userId);
    const customerId = await this.asaasCustomerId(userId, member, name, member.holderCpf, member.holderPhone);

    const paymentId = randomUUID();
    const sessionId = randomUUID();
    const map = this.readRows();
    for (const [id, row] of map) {
      if (row.userId === userId && row.status === 'pix_pending') {
        map.delete(id);
      }
    }

    const asaasPayment = await this.asaas.createBillingPayment({
      customerId,
      billingType: 'PIX',
      value: Math.round(amount * 100) / 100,
      description: 'Consulta Movly Saúde',
      externalReference: `connect-one-time:${paymentId}`,
    });

    let copyPaste: string | null = null;
    let pixQrCodeImage: string | null = null;
    try {
      const pix = await this.asaas.getPaymentPixQrCode(asaasPayment.id);
      copyPaste = pix.payload?.trim() || null;
      pixQrCodeImage = pix.encodedImage?.trim() || null;
    } catch {
      throw new BadRequestException(
        'Cobrança PIX criada no Asaas, mas o QR ainda não está pronto. Aguarde alguns segundos e tente de novo.',
      );
    }

    if (!copyPaste) {
      throw new BadRequestException('O Asaas não retornou o código PIX. Verifique o sandbox e tente outra vez.');
    }

    map.set(paymentId, {
      paymentId,
      userId,
      amount,
      method: 'pix',
      status: 'pix_pending',
      createdAt: Date.now(),
      pixSessionId: sessionId,
      asaasPaymentId: asaasPayment.id,
    });
    await this.commitRows(map);
    void this.storePersistence.whenPersisted();

    return {
      paymentId,
      pixSessionId: sessionId,
      copyPaste,
      pixQrCodeImage,
      asaasPaymentId: asaasPayment.id,
    };
  }

  async confirmPixPayment(userId: string, paymentId: string, amount: number) {
    const id = paymentId.trim();
    const { map, row } = await this.ensurePixCheckoutRow(userId, id, amount);

    if (row.status === 'paid') {
      return { paymentId: id, outcome: 'paid' as const };
    }
    if (row.method !== 'pix' || row.status !== 'pix_pending') {
      throw new BadRequestException('Este PIX já foi utilizado ou expirou.');
    }

    const asaasId = row.asaasPaymentId?.trim();
    if (!asaasId) {
      row.status = 'paid';
      map.set(row.paymentId, row);
      await this.commitRows(map);
      return { paymentId: id, outcome: 'paid' as const };
    }

    const payment = await this.waitForAsaasPayment(asaasId);
    if (!asaasPaymentSucceeded(payment.status)) {
      if (asaasPaymentPending(payment.status)) {
        throw new BadRequestException(
          'PIX ainda não confirmado no Asaas. Pague pelo app do banco ou confirme no painel sandbox do Asaas e tente novamente.',
        );
      }
      throw new BadRequestException(
        `Pagamento PIX não aprovado (status: ${payment.status ?? 'desconhecido'}).`,
      );
    }

    row.status = 'paid';
    Object.assign(row, ConnectOneTimeCheckoutService.asaasSnapshot(payment));
    map.set(row.paymentId, row);
    await this.commitRows(map);
    return { paymentId: id, outcome: 'paid' as const, asaasStatus: payment.status };
  }

  /** Consulta rápida no Asaas (app faz poll enquanto o usuário paga o PIX). */
  async pollPixPayment(userId: string, paymentId: string, amount: number) {
    const id = paymentId.trim();
    const { map, row } = await this.ensurePixCheckoutRow(userId, id, amount);

    if (row.status === 'paid') {
      return { paymentId: id, outcome: 'paid' as const };
    }
    if (row.method !== 'pix' || row.status !== 'pix_pending') {
      throw new BadRequestException('Este PIX já foi utilizado ou expirou.');
    }

    const asaasId = row.asaasPaymentId?.trim();
    if (!asaasId) {
      return { paymentId: id, outcome: 'pending' as const };
    }

    const payment = await this.asaas.getPayment(asaasId);
    if (asaasPaymentSucceeded(payment.status)) {
      row.status = 'paid';
      Object.assign(row, ConnectOneTimeCheckoutService.asaasSnapshot(payment));
      map.set(row.paymentId, row);
      await this.commitRows(map);
      return {
        paymentId: id,
        outcome: 'paid' as const,
        asaasStatus: payment.status,
      };
    }
    if (asaasPaymentPending(payment.status)) {
      return {
        paymentId: id,
        outcome: 'pending' as const,
        asaasStatus: payment.status,
      };
    }
    throw new BadRequestException(
      `Pagamento PIX não aprovado (status: ${payment.status ?? 'desconhecido'}).`,
    );
  }

  async chargeCard(userId: string, amount: number, input: OneTimeCardChargeInput) {
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Valor inválido.');
    }
    if (!this.asaas.isConfigured()) {
      throw new BadRequestException(
        'Pagamento com cartão indisponível: configure ASAAS_API_KEY na API.',
      );
    }

    const { name, member } = await this.resolveMember(userId);
    const customerId = await this.asaasCustomerId(userId, member, name);
    const remoteIp = resolveAsaasRemoteIp(this.config, input.remoteIp);
    const paymentId = randomUUID();

    let asaasPayment;
    const method = input.method === 'apple_pay' ? 'apple_pay' : 'credit_card';

    if (input.paymentMethodId?.trim()) {
      const saved = findConnectSavedPaymentMethod(member.savedPaymentMethods ?? [], input.paymentMethodId.trim());
      if (!saved) {
        throw new BadRequestException('Cartão salvo não encontrado na sua carteira.');
      }
      const token = saved.asaasToken?.trim();
      if (!token) {
        throw new BadRequestException(
          'Este cartão salvo precisa ser cadastrado de novo para cobrança avulsa.',
        );
      }
      asaasPayment = await this.asaas.createAndCaptureCreditCardPayment({
        customerId,
        value: Math.round(amount * 100) / 100,
        description: 'Consulta Movly Saúde',
        externalReference: `connect-one-time:${paymentId}`,
        creditCardToken: token,
        remoteIp,
      });
    } else if (input.card) {
      const parsed = parseConnectCardInput({
        holderName: input.card.holderName,
        number: input.card.number,
        expiryMonth: input.card.expiryMonth,
        expiryYear: input.card.expiryYear,
        cvv: input.card.cvv,
        brandHint: input.card.brand,
      });
      if (parsed.lastFour === '0000') {
        return { outcome: 'declined' as const, message: 'Pagamento recusado pelo emissor do cartão.' };
      }
      const cpf = resolveConnectCheckoutCpf(member.holderCpf, this.config);
      const phone = resolveHolderPhone(member.holderPhone, this.config);
      const email = member.holderEmail?.trim() || connectFallbackMemberEmail(name);
      asaasPayment = await this.asaas.createAndCaptureCreditCardPayment({
        customerId,
        value: Math.round(amount * 100) / 100,
        description: 'Consulta Movly Saúde',
        externalReference: `connect-one-time:${paymentId}`,
        creditCard: parsed.creditCard,
        creditCardHolderInfo: buildCreditCardHolderInfo({
          holderName: parsed.holderName,
          email,
          cpfCnpj: cpf,
          phone,
          config: this.config,
        }),
        remoteIp,
      });
    } else {
      throw new BadRequestException('Informe os dados do cartão ou selecione um cartão salvo.');
    }

    const settled = await this.waitForAsaasPayment(asaasPayment.id);
    if (!asaasPaymentSucceeded(settled.status)) {
      return {
        outcome: 'declined' as const,
        message: `Pagamento recusado ou pendente (status: ${settled.status ?? 'desconhecido'}).`,
      };
    }

    this.commitOneTimeRow({
      paymentId,
      userId,
      amount,
      method,
      status: 'paid',
      createdAt: Date.now(),
      asaasPaymentId: settled.id,
      ...ConnectOneTimeCheckoutService.asaasSnapshot(settled),
    });
    return { paymentId, outcome: 'paid' as const, asaasStatus: settled.status };
  }

  async consumeForHealthBooking(userId: string, paymentId: string, expectedAmount: number) {
    const id = paymentId.trim();
    let map = this.readRows();
    let row = map.get(id);
    if (!row || row.userId !== userId) {
      const recovered = await this.recoverPaidCheckoutRow(userId, id, expectedAmount);
      if (recovered) {
        map.set(id, recovered);
        await this.commitRows(map);
        row = recovered;
      }
    }
    if (!row || row.userId !== userId) {
      throw new BadRequestException(
        'Pagamento não encontrado. Se o cartão foi aprovado, aguarde alguns segundos e tente de novo, ou refaça o pagamento.',
      );
    }
    if (row.status !== 'paid') {
      throw new BadRequestException('Pagamento ainda não confirmado. Finalize o PIX ou use outro cartão.');
    }
    if (!ConnectOneTimeCheckoutService.amountsMatch(row.amount, expectedAmount)) {
      throw new BadRequestException(
        `Valor pago (R$ ${row.amount.toFixed(2)}) não confere com o valor da consulta (R$ ${expectedAmount.toFixed(2)}). Volte e abra o checkout de novo.`,
      );
    }
    row.status = 'consumed';
    map.set(id, row);
    await this.commitRows(map);
    return { ok: true as const };
  }

  /**
   * Estorno no Asaas após cancelamento de consulta (pagamento já consumido na reserva).
   */
  async refundHealthBookingPayment(
    userId: string,
    connectPaymentId: string,
    options?: { description?: string },
  ): Promise<{ ok: true; alreadyRefunded?: boolean } | { ok: false; message: string }> {
    const trimmedUser = userId.trim();
    const id = connectPaymentId.trim();
    if (!id) {
      return { ok: false, message: 'Pagamento da consulta não vinculado.' };
    }
    let map = this.readRows();
    let row = map.get(id);
    if (!row || row.userId !== trimmedUser) {
      const recovered = await this.recoverPaidCheckoutRowForRefund(trimmedUser, id);
      if (recovered) {
        map.set(id, recovered);
        await this.commitRows(map);
        row = recovered;
      }
    }
    if (!row || row.userId !== trimmedUser) {
      return { ok: false, message: 'Pagamento não encontrado para estorno.' };
    }
    if (row.status === 'refunded') {
      return { ok: true, alreadyRefunded: true };
    }
    if (row.status !== 'consumed' && row.status !== 'paid') {
      return {
        ok: false,
        message: 'Pagamento ainda não está em situação que permita estorno.',
      };
    }
    const asaasId = row.asaasPaymentId?.trim();
    if (!asaasId) {
      return { ok: false, message: 'Cobrança no gateway não encontrada para estorno.' };
    }
    if (!this.asaas.isConfigured()) {
      return { ok: false, message: 'Gateway de pagamento indisponível no momento.' };
    }
    try {
      await this.asaas.refundPayment(asaasId, {
        description: options?.description?.trim() || 'Cancelamento de consulta Movly Saúde',
      });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        message: raw.includes('ASAAS')
          ? 'Não foi possível concluir o estorno no gateway. Tente de novo ou fale com a clínica.'
          : raw.slice(0, 240),
      };
    }
    row.status = 'refunded';
    map.set(id, row);
    await this.commitRows(map);
    return { ok: true };
  }

  private async waitForAsaasPayment(paymentId: string) {
    const delays = [0, 600, 1200, 2000, 3500, 5000];
    let last = await this.asaas.getPayment(paymentId);
    for (const ms of delays) {
      if (ms > 0) {
        await new Promise((r) => setTimeout(r, ms));
      }
      last = await this.asaas.getPayment(paymentId);
      if (asaasPaymentSucceeded(last.status) || !asaasPaymentPending(last.status)) {
        return last;
      }
    }
    return last;
  }
}