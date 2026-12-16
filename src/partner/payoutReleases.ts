import type { AsaasPayment } from '../asaas/asaas.types';
import type {
  ApiStore,
  DailyPassSaleRecord,
  MonthlyPayout,
  PayoutReleaseEntry,
  PayoutReleaseKind,
  PayoutReleaseStatus,
  WithdrawalRequestRecord,
} from './types';

/**
 * Liberação de saldo para saque por pagamento (consulta saúde / diária academia).
 *
 * Regra:
 * - Cada venda paga no app gera uma entrada em `store.payoutReleases` com o valor líquido
 *   (bruto − taxa da plataforma) do recebedor (unidade de saúde ou academia).
 * - A entrada só entra no saldo de saque quando o Asaas indica que o valor foi compensado
 *   na conta (status RECEIVED / RECEIVED_IN_CASH, com `creditDate`).
 * - Enquanto o Asaas só confirmou (CONFIRMED, típico de cartão), fica "a liberar", com a
 *   previsão `estimatedCreditDate` para exibição.
 * - Estorno / chargeback / exclusão no Asaas tira a entrada do saldo.
 * - Vendas sem vínculo com cobrança Asaas (legado) ficam "sem vínculo" e não liberam saque.
 */

export const ASAAS_RECEIVED_STATUSES = new Set([
  'RECEIVED',
  'RECEIVED_IN_CASH',
]);
export const ASAAS_CONFIRMED_STATUSES = new Set(['CONFIRMED']);
export const ASAAS_REVERSED_STATUSES = new Set([
  'REFUNDED',
  'REFUND_REQUESTED',
  'REFUND_IN_PROGRESS',
  'CHARGEBACK_REQUESTED',
  'CHARGEBACK_DISPUTE',
  'AWAITING_CHARGEBACK_REVERSAL',
  'DELETED',
]);

/** Saques que reservam ou já consumiram saldo. */
export const WITHDRAWAL_COMMITTED_STATUSES = new Set<
  WithdrawalRequestRecord['status']
>(['registered', 'processing', 'paid']);

export const CONNECT_ONE_TIME_REF_PREFIX = 'connect-one-time:';

export function connectOneTimePaymentIdFromExternalReference(
  ref: string | undefined | null,
): string | null {
  const raw = (ref ?? '').trim();
  if (!raw.startsWith(CONNECT_ONE_TIME_REF_PREFIX)) return null;
  const id =
    raw.slice(CONNECT_ONE_TIME_REF_PREFIX.length).split('|')[0]?.trim() ?? '';
  return id || null;
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function dateOnly(value: string | undefined | null): string | undefined {
  const v = (value ?? '').trim();
  if (!v) return undefined;
  return v.slice(0, 10);
}

/** Data civil America/Sao_Paulo (YYYY-MM-DD). */
export function brDateKey(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export type AsaasReleaseDecision = {
  status: PayoutReleaseStatus;
  availableAt?: string;
};

/** Converte o status Asaas em estado de liberação do saldo. */
export function releaseDecisionFromAsaas(
  payment: AsaasPayment,
  now: Date,
): AsaasReleaseDecision {
  const s = String(payment.status ?? '').toUpperCase();
  if (ASAAS_REVERSED_STATUSES.has(s)) return { status: 'reversed' };
  if (ASAAS_RECEIVED_STATUSES.has(s)) {
    return {
      status: 'available',
      availableAt:
        dateOnly(payment.creditDate) ??
        dateOnly(payment.clientPaymentDate) ??
        dateOnly(payment.paymentDate) ??
        brDateKey(now),
    };
  }
  if (ASAAS_CONFIRMED_STATUSES.has(s)) return { status: 'pending_credit' };
  return { status: 'pending_payment' };
}

export function ensurePayoutReleases(store: ApiStore): PayoutReleaseEntry[] {
  if (!Array.isArray(store.payoutReleases)) store.payoutReleases = [];
  return store.payoutReleases;
}

export function ensureWithdrawalRequests(
  store: ApiStore,
): WithdrawalRequestRecord[] {
  if (!Array.isArray(store.withdrawalRequests)) store.withdrawalRequests = [];
  return store.withdrawalRequests;
}

/** Cria (ou atualiza valores de) a entrada de liberação de uma venda. Idempotente por `sale.id`. */
export function upsertReleaseForSale(
  store: ApiStore,
  input: {
    sale: DailyPassSaleRecord;
    unitId: string;
    kind: PayoutReleaseKind;
    connectOneTimePaymentId?: string | null;
    now?: Date;
  },
): PayoutReleaseEntry {
  const list = ensurePayoutReleases(store);
  const nowIso = (input.now ?? new Date()).toISOString();
  const paymentId = input.connectOneTimePaymentId?.trim() || undefined;
  const checkout = paymentId
    ? store.connectOneTimeCheckouts?.[paymentId]
    : undefined;
  const existing = list.find((r) => r.id === input.sale.id);
  if (existing) {
    if (existing.status !== 'available' && existing.status !== 'reversed') {
      existing.gross = round2(input.sale.gross);
      existing.feePercent = input.sale.feePercent;
      existing.net = round2(input.sale.net);
    }
    existing.connectOneTimePaymentId ??= paymentId;
    existing.asaasPaymentId ??= checkout?.asaasPaymentId;
    existing.updatedAt = nowIso;
    return existing;
  }
  const entry: PayoutReleaseEntry = {
    id: input.sale.id,
    unitId: input.unitId,
    kind: input.kind,
    saleDate: input.sale.date,
    holderName: input.sale.studentName,
    gross: round2(input.sale.gross),
    feePercent: input.sale.feePercent,
    net: round2(input.sale.net),
    connectOneTimePaymentId: paymentId,
    asaasPaymentId: checkout?.asaasPaymentId,
    status: paymentId ? 'pending_payment' : 'unlinked',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  if (checkout?.asaasStatus) {
    applyAsaasSnapshotToEntry(
      entry,
      {
        id: checkout.asaasPaymentId ?? '',
        status: checkout.asaasStatus,
        confirmedDate: checkout.confirmedDate,
        paymentDate: checkout.paymentDate,
        estimatedCreditDate: checkout.estimatedCreditDate,
        creditDate: checkout.creditDate,
      },
      input.now ?? new Date(),
    );
  }
  list.push(entry);
  syncSaleSettlementFields(store, entry);
  return entry;
}

function releaseSnapshot(e: PayoutReleaseEntry): string {
  return JSON.stringify({
    ...e,
    lastAsaasSyncAt: undefined,
    updatedAt: undefined,
  });
}

function applyAsaasSnapshotToEntry(
  entry: PayoutReleaseEntry,
  payment: AsaasPayment,
  now: Date,
): boolean {
  const before = releaseSnapshot(entry);
  const decision = releaseDecisionFromAsaas(payment, now);
  if (payment.id) entry.asaasPaymentId = payment.id;
  entry.asaasStatus = payment.status
    ? String(payment.status).toUpperCase()
    : entry.asaasStatus;
  entry.confirmedDate = dateOnly(payment.confirmedDate) ?? entry.confirmedDate;
  entry.paymentDate = dateOnly(payment.paymentDate) ?? entry.paymentDate;
  entry.estimatedCreditDate =
    dateOnly(payment.estimatedCreditDate) ?? entry.estimatedCreditDate;
  entry.creditDate = dateOnly(payment.creditDate) ?? entry.creditDate;
  // Estorno é definitivo: não volta a liberar por evento atrasado.
  if (entry.status !== 'reversed') {
    entry.status = decision.status;
  }
  if (entry.status === 'available') {
    entry.availableAt = entry.availableAt ?? decision.availableAt;
  } else if (entry.status === 'reversed') {
    entry.reversedAt = entry.reversedAt ?? now.toISOString();
  }
  entry.lastAsaasSyncAt = now.toISOString();
  const changed = before !== releaseSnapshot(entry);
  if (changed) entry.updatedAt = now.toISOString();
  return changed;
}

/** Copia o estado da liberação para a linha do extrato (badge de compensação). */
function syncSaleSettlementFields(
  store: ApiStore,
  entry: PayoutReleaseEntry,
): void {
  const patch = (sale: DailyPassSaleRecord) => {
    if (sale.id !== entry.id) return;
    sale.settlementStatus = entry.status;
    sale.estimatedCreditDate = entry.estimatedCreditDate;
    sale.availableAt = entry.availableAt;
    if (entry.connectOneTimePaymentId)
      sale.connectOneTimePaymentId = entry.connectOneTimePaymentId;
  };
  const open = store.payoutsByUnit[entry.unitId];
  open?.recentDailySales.forEach(patch);
  for (const month of store.payoutHistoryByUnit?.[entry.unitId] ?? []) {
    month.recentDailySales.forEach(patch);
  }
}

/**
 * Aplica um pagamento Asaas (webhook ou consulta) às entradas vinculadas ao checkout avulso.
 * Também guarda o snapshot no checkout para vendas registradas depois do webhook.
 * Retorna true se algo mudou.
 */
export function applyAsaasPaymentToReleases(
  store: ApiStore,
  payment: AsaasPayment,
  now = new Date(),
): boolean {
  const paymentId = connectOneTimePaymentIdFromExternalReference(
    payment.externalReference,
  );
  const asaasId = payment.id?.trim();
  let changed = false;

  if (paymentId && store.connectOneTimeCheckouts?.[paymentId]) {
    const row = store.connectOneTimeCheckouts[paymentId];
    const next = {
      ...row,
      asaasPaymentId: row.asaasPaymentId ?? asaasId,
      asaasStatus: payment.status
        ? String(payment.status).toUpperCase()
        : row.asaasStatus,
      confirmedDate: dateOnly(payment.confirmedDate) ?? row.confirmedDate,
      paymentDate: dateOnly(payment.paymentDate) ?? row.paymentDate,
      estimatedCreditDate:
        dateOnly(payment.estimatedCreditDate) ?? row.estimatedCreditDate,
      creditDate: dateOnly(payment.creditDate) ?? row.creditDate,
    };
    if (JSON.stringify(next) !== JSON.stringify(row)) {
      store.connectOneTimeCheckouts[paymentId] = next;
      changed = true;
    }
  }

  for (const entry of ensurePayoutReleases(store)) {
    const match =
      (paymentId && entry.connectOneTimePaymentId === paymentId) ||
      (asaasId && entry.asaasPaymentId === asaasId);
    if (!match) continue;
    applyAsaasSnapshotToEntry(entry, payment, now);
    // Sempre persiste: lastAsaasSyncAt controla a frequência do job.
    changed = true;
    if (entry.status === 'reversed')
      removeReversedSaleFromOpenPayout(store, entry);
    syncSaleSettlementFields(store, entry);
  }
  return changed;
}

/** Marca como estornada (ex.: cancelamento com estorno feito pela própria API). */
export function markReleaseReversedForPayment(
  store: ApiStore,
  connectOneTimePaymentId: string,
  now = new Date(),
): boolean {
  const id = connectOneTimePaymentId.trim();
  if (!id) return false;
  let changed = false;
  for (const entry of ensurePayoutReleases(store)) {
    if (entry.connectOneTimePaymentId !== id || entry.status === 'reversed')
      continue;
    entry.status = 'reversed';
    entry.reversedAt = now.toISOString();
    entry.updatedAt = now.toISOString();
    removeReversedSaleFromOpenPayout(store, entry);
    syncSaleSettlementFields(store, entry);
    changed = true;
  }
  return changed;
}

/**
 * Venda estornada sai do total do mês em aberto (a linha continua no extrato marcada como estornada).
 * Meses já pagos não são alterados.
 */
function removeReversedSaleFromOpenPayout(
  store: ApiStore,
  entry: PayoutReleaseEntry,
): void {
  if (entry.removedFromPayoutTotals) return;
  const adjust = (p: MonthlyPayout | undefined): boolean => {
    if (!p || p.status === 'paid') return false;
    if (!p.recentDailySales.some((s) => s.id === entry.id)) return false;
    p.dailyPassGross = Math.max(0, round2(p.dailyPassGross - entry.gross));
    p.dailyPassNet = Math.max(0, round2(p.dailyPassNet - entry.net));
    p.totalNet = round2(p.dailyPassNet + p.connectRepasseTotal);
    return true;
  };
  const open = store.payoutsByUnit[entry.unitId];
  const touched = adjust(open);
  const history = store.payoutHistoryByUnit?.[entry.unitId];
  if (history?.length && open) {
    const lastIdx = history.length - 1;
    if (history[lastIdx].status !== 'paid' && touched) {
      history[lastIdx] = { ...open };
    }
  }
  if (touched) entry.removedFromPayoutTotals = true;
}

/** Recalcula o líquido de entradas ainda não liberadas (mudança de taxa no admin). */
export function recalcPendingReleaseNet(
  store: ApiStore,
  unitId: string,
  netFromGross: (gross: number) => number,
  feePercent: number,
): void {
  for (const entry of ensurePayoutReleases(store)) {
    if (entry.unitId !== unitId) continue;
    if (entry.status === 'available' || entry.status === 'reversed') continue;
    entry.feePercent = feePercent;
    entry.net = netFromGross(entry.gross);
  }
}

/** Entradas que o job deve reconsultar no Asaas. */
export function releasesDueForAsaasRefresh(
  store: ApiStore,
  now: Date,
  minIntervalMs: number,
): PayoutReleaseEntry[] {
  const today = brDateKey(now);
  return ensurePayoutReleases(store).filter((entry) => {
    if (entry.status !== 'pending_payment' && entry.status !== 'pending_credit')
      return false;
    if (!entry.asaasPaymentId && !entry.connectOneTimePaymentId) return false;
    const last = entry.lastAsaasSyncAt ? Date.parse(entry.lastAsaasSyncAt) : 0;
    const elapsed = now.getTime() - last;
    // Na data prevista (ou depois) reconsulta a cada intervalo; antes disso, no máximo 1x a cada 12h.
    const due =
      !entry.estimatedCreditDate || entry.estimatedCreditDate <= today;
    return elapsed >= (due ? minIntervalMs : 12 * 60 * 60 * 1000);
  });
}

export type WithdrawalBalance = {
  unitIds: string[];
  /** Líquido já compensado no Asaas (soma das entradas liberadas). */
  releasedGross: number;
  releasedPlatformFee: number;
  releasedNet: number;
  /** Saques registrados, em processamento ou pagos. */
  withdrawalsCommitted: number;
  /** Saldo disponível para novo saque. */
  available: number;
  /** Pagos, aguardando compensação no Asaas. */
  pendingGross: number;
  pendingNet: number;
  pendingCount: number;
  nextEstimatedCreditDate: string | null;
  /** Vendas sem cobrança Asaas vinculada (não liberam saque). */
  unlinkedNet: number;
  unlinkedCount: number;
  reversedNet: number;
  minWithdrawalAmount: number;
  entries: PayoutReleaseEntry[];
  withdrawals: WithdrawalRequestRecord[];
};

export const MIN_WITHDRAWAL_AMOUNT = 100;

function committedByUnit(store: ApiStore): Map<string, number> {
  const map = new Map<string, number>();
  for (const w of ensureWithdrawalRequests(store)) {
    if (!WITHDRAWAL_COMMITTED_STATUSES.has(w.status)) continue;
    for (const a of w.allocations) {
      map.set(a.unitId, round2((map.get(a.unitId) ?? 0) + a.amount));
    }
  }
  return map;
}

export function availableByUnit(
  store: ApiStore,
  unitIds: string[],
): Map<string, number> {
  const ids = new Set(unitIds);
  const released = new Map<string, number>();
  for (const e of ensurePayoutReleases(store)) {
    if (!ids.has(e.unitId) || e.status !== 'available') continue;
    released.set(e.unitId, round2((released.get(e.unitId) ?? 0) + e.net));
  }
  const committed = committedByUnit(store);
  const out = new Map<string, number>();
  for (const id of unitIds) {
    out.set(
      id,
      Math.max(0, round2((released.get(id) ?? 0) - (committed.get(id) ?? 0))),
    );
  }
  return out;
}

export function computeWithdrawalBalance(
  store: ApiStore,
  unitIds: string[],
): WithdrawalBalance {
  const ids = new Set(unitIds);
  const entries = ensurePayoutReleases(store)
    .filter((e) => ids.has(e.unitId))
    .sort(
      (a, b) =>
        b.saleDate.localeCompare(a.saleDate) ||
        b.createdAt.localeCompare(a.createdAt),
    );
  let releasedGross = 0;
  let releasedNet = 0;
  let pendingGross = 0;
  let pendingNet = 0;
  let pendingCount = 0;
  let unlinkedNet = 0;
  let unlinkedCount = 0;
  let reversedNet = 0;
  let nextEstimated: string | null = null;
  for (const e of entries) {
    if (e.status === 'available') {
      releasedGross += e.gross;
      releasedNet += e.net;
    } else if (
      e.status === 'pending_credit' ||
      e.status === 'pending_payment'
    ) {
      pendingGross += e.gross;
      pendingNet += e.net;
      pendingCount += 1;
      if (
        e.estimatedCreditDate &&
        (!nextEstimated || e.estimatedCreditDate < nextEstimated)
      ) {
        nextEstimated = e.estimatedCreditDate;
      }
    } else if (e.status === 'unlinked') {
      unlinkedNet += e.net;
      unlinkedCount += 1;
    } else if (e.status === 'reversed') {
      reversedNet += e.net;
    }
  }
  const withdrawals = ensureWithdrawalRequests(store)
    .filter((w) => w.allocations.some((a) => ids.has(a.unitId)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const committedMap = committedByUnit(store);
  let withdrawalsCommitted = 0;
  for (const id of ids) withdrawalsCommitted += committedMap.get(id) ?? 0;
  const perUnit = availableByUnit(store, unitIds);
  let available = 0;
  for (const v of perUnit.values()) available += v;
  return {
    unitIds,
    releasedGross: round2(releasedGross),
    releasedPlatformFee: round2(releasedGross - releasedNet),
    releasedNet: round2(releasedNet),
    withdrawalsCommitted: round2(withdrawalsCommitted),
    available: round2(available),
    pendingGross: round2(pendingGross),
    pendingNet: round2(pendingNet),
    pendingCount,
    nextEstimatedCreditDate: nextEstimated,
    unlinkedNet: round2(unlinkedNet),
    unlinkedCount,
    reversedNet: round2(reversedNet),
    minWithdrawalAmount: MIN_WITHDRAWAL_AMOUNT,
    entries: entries.slice(0, 200),
    withdrawals,
  };
}

/** Distribui o valor do saque entre as unidades do escopo (maior saldo primeiro). */
export function allocateWithdrawal(
  store: ApiStore,
  unitIds: string[],
  amount: number,
): { unitId: string; amount: number }[] | null {
  const perUnit = [...availableByUnit(store, unitIds).entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1]);
  let remaining = round2(amount);
  const out: { unitId: string; amount: number }[] = [];
  for (const [unitId, avail] of perUnit) {
    if (remaining <= 0) break;
    const take = round2(Math.min(avail, remaining));
    if (take > 0) {
      out.push({ unitId, amount: take });
      remaining = round2(remaining - take);
    }
  }
  return remaining > 0.009 ? null : out;
}
