import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AsaasClient } from '../asaas/asaas.client';
import type { AsaasPayment } from '../asaas/asaas.types';
import { PartnerStorePersistenceService } from './partner-store-persistence.service';
import {
  CONNECT_ONE_TIME_REF_PREFIX,
  MIN_WITHDRAWAL_AMOUNT,
  allocateWithdrawal,
  applyAsaasPaymentToReleases,
  computeWithdrawalBalance,
  ensurePayoutReleases,
  ensureWithdrawalRequests,
  markReleaseAttendanceConfirmedForPayment,
  markReleaseReversedForPayment,
  releasesDueForAsaasRefresh,
  type WithdrawalBalance,
} from './payoutReleases';
import { loadStore, updateStore, updateStoreIf } from './store';
import type { PayoutReleaseEntry, WithdrawalRequestRecord } from './types';

/** Reconsulta no Asaas a cada 30 min para entradas já na data prevista de crédito. */
export const PAYOUT_RELEASE_REFRESH_MIN_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Orquestra a liberação de saldo (compensação Asaas → saque) e os saques do parceiro.
 * A regra em si fica em `payoutReleases.ts` (funções puras sobre o store).
 */
@Injectable()
export class PayoutReleaseService {
  private readonly log = new Logger(PayoutReleaseService.name);

  constructor(
    private readonly asaas: AsaasClient,
    private readonly storePersistence: PartnerStorePersistenceService,
  ) {}

  /** Aplica um pagamento Asaas já carregado (webhook / checkout). */
  applyPayment(payment: AsaasPayment): boolean {
    const updated = updateStoreIf((s) =>
      applyAsaasPaymentToReleases(s, payment, new Date()),
    );
    if (updated) void this.storePersistence.whenPersisted();
    return Boolean(updated);
  }

  /** Busca o pagamento no Asaas e atualiza a liberação da venda paga pelo checkout avulso. */
  async refreshForConnectPayment(
    connectOneTimePaymentId: string,
  ): Promise<void> {
    const id = connectOneTimePaymentId.trim();
    if (!id) return;
    const entry = ensurePayoutReleases(loadStore()).find(
      (e) => e.connectOneTimePaymentId === id,
    );
    const payment = await this.fetchPayment(
      entry ?? { connectOneTimePaymentId: id },
    );
    if (payment) this.applyPayment(payment);
  }

  /** Job: reconsulta entradas pendentes (na data prevista de crédito ou sem previsão). */
  async refreshDue(
    now = new Date(),
  ): Promise<{ checked: number; released: number }> {
    if (!this.asaas.isConfigured()) return { checked: 0, released: 0 };
    await this.storePersistence.whenReady();
    const due = releasesDueForAsaasRefresh(
      loadStore(),
      now,
      PAYOUT_RELEASE_REFRESH_MIN_INTERVAL_MS,
    );
    let released = 0;
    for (const entry of due.slice(0, 100)) {
      const before = entry.status;
      const payment = await this.fetchPayment(entry);
      if (!payment) continue;
      this.applyPayment(payment);
      const after = ensurePayoutReleases(loadStore()).find(
        (e) => e.id === entry.id,
      )?.status;
      if (before !== 'available' && after === 'available') released += 1;
    }
    return { checked: due.length, released };
  }

  /** Cancelamento com estorno feito pela API: tira a venda do saldo imediatamente. */
  markReversed(connectOneTimePaymentId: string): void {
    const updated = updateStoreIf((s) =>
      markReleaseReversedForPayment(s, connectOneTimePaymentId),
    );
    if (updated) void this.storePersistence.whenPersisted();
  }

  /** Check-in da consulta confirmado: a venda pode entrar no saldo quando o Asaas compensar. */
  markAttendanceConfirmed(connectOneTimePaymentId: string): void {
    const updated = updateStoreIf((s) =>
      markReleaseAttendanceConfirmedForPayment(s, connectOneTimePaymentId),
    );
    if (updated) void this.storePersistence.whenPersisted();
  }

  balance(unitIds: string[]): WithdrawalBalance {
    return computeWithdrawalBalance(loadStore(), unitIds);
  }

  async createWithdrawal(
    unitIds: string[],
    body: {
      amount?: number;
      payoutMethodId?: string;
      payoutMethodLabel?: string;
      note?: string;
    },
    requestedByUserId?: string | null,
  ): Promise<{
    withdrawal: WithdrawalRequestRecord;
    balance: WithdrawalBalance;
  }> {
    const amount = Math.round(Number(body.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Informe um valor válido.');
    }
    if (amount < MIN_WITHDRAWAL_AMOUNT) {
      throw new BadRequestException(
        'Valor mínimo para saque: R$ ' +
          MIN_WITHDRAWAL_AMOUNT.toFixed(2).replace('.', ',') +
          '.',
      );
    }
    const payoutMethodId = body.payoutMethodId?.trim();
    if (!payoutMethodId) {
      throw new BadRequestException('Cadastre e selecione uma chave Pix.');
    }
    if (!unitIds.length) {
      throw new BadRequestException('Nenhuma unidade no escopo do saque.');
    }

    const holder: { created: WithdrawalRequestRecord | null } = {
      created: null,
    };
    updateStore((s) => {
      const allocations = allocateWithdrawal(s, unitIds, amount);
      if (!allocations) return;
      const nowIso = new Date().toISOString();
      const created: WithdrawalRequestRecord = {
        id: 'wd-' + randomUUID(),
        createdAt: nowIso,
        updatedAt: nowIso,
        amount,
        allocations,
        payoutMethodId,
        payoutMethodLabel:
          body.payoutMethodLabel?.trim().slice(0, 200) || undefined,
        note: body.note?.trim().slice(0, 500) || undefined,
        status: 'registered',
        requestedByUserId: requestedByUserId ?? null,
      };
      ensureWithdrawalRequests(s).push(created);
      holder.created = created;
    });
    const created = holder.created;
    if (!created) {
      const bal = this.balance(unitIds);
      throw new BadRequestException(
        'Saldo disponível para saque: R$ ' +
          bal.available.toFixed(2).replace('.', ',') +
          '.',
      );
    }
    await this.storePersistence.whenPersisted();
    return { withdrawal: created, balance: this.balance(unitIds) };
  }

  private async fetchPayment(
    entry: Pick<
      PayoutReleaseEntry,
      'asaasPaymentId' | 'connectOneTimePaymentId'
    >,
  ): Promise<AsaasPayment | null> {
    if (!this.asaas.isConfigured()) return null;
    try {
      if (entry.asaasPaymentId) {
        return await this.asaas.getPaymentIfExists(entry.asaasPaymentId);
      }
      if (entry.connectOneTimePaymentId) {
        const list = await this.asaas.listPayments({
          externalReference:
            CONNECT_ONE_TIME_REF_PREFIX + entry.connectOneTimePaymentId,
          limit: '10',
        });
        const order = ['RECEIVED', 'RECEIVED_IN_CASH', 'CONFIRMED'];
        const best =
          order
            .map((st) =>
              list.find((p) => String(p.status).toUpperCase() === st),
            )
            .find(Boolean) ?? list[0];
        return best ?? null;
      }
    } catch (err) {
      this.log.warn(
        'Liberação de saldo: falha ao consultar Asaas (' +
          (entry.asaasPaymentId ?? entry.connectOneTimePaymentId) +
          '): ' +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    return null;
  }
}
