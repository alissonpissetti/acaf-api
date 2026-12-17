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
 *   na conta (status RECEIVED / RECEIVED_IN_CASH) E informa a data de liberação (`creditDate`)
 *   E essa data já chegou (data civil America/Sao_Paulo). Sem `creditDate` não há data de
 *   liberação: o valor nunca entra no saldo (fica "a compensar" se houver previsão).
 * - Enquanto o Asaas só confirmou (CONFIRMED, típico de cartão), fica "a liberar", com a
 *   previsão `estimatedCreditDate` para exibição.
 * - Estorno / chargeback / exclusão no Asaas tira a entrada do saldo.
 * - Vendas sem vínculo com cobrança Asaas (legado) ficam "sem vínculo" e não liberam saque.
 * - Sem data de liberação (`creditDate`) e sem previsão de recebimento (`estimatedCreditDate`)
 *   a venda não entra no saldo, não conta como "a liberar" e é escondida dos extratos do portal
 *   (`classifyRelease` → `no_forecast`).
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

/**
 * Como a entrada aparece para o parceiro (saldo de saque e extrato):
 * - withdrawable: compensada (status available) com `creditDate` já atingida → entra no saldo.
 * - pending: tem data esperada de recebimento (`creditDate` futura ou `estimatedCreditDate`)
 *   → aparece como "a compensar", não entra no saldo.
 * - reversed: estornada (aparece no extrato como estornada, fora do saldo).
 * - no_forecast: sem data de liberação e sem previsão (inclui vendas sem cobrança vinculada)
 *   → nunca entra no saldo e não aparece no extrato.
 */
export type ReleaseVisibility =
  'withdrawable' | 'pending' | 'reversed' | 'no_forecast';

type ReleaseDates = Pick<
  PayoutReleaseEntry,
  'status' | 'creditDate' | 'estimatedCreditDate'
> &
  Partial<Pick<PayoutReleaseEntry, 'attendance'>>;

/** Data em que o valor fica (ou deve ficar) disponível: `creditDate` do Asaas ou, na falta, a previsão. */
export function releaseExpectedDate(
  e: Pick<PayoutReleaseEntry, 'creditDate' | 'estimatedCreditDate'>,
): string | undefined {
  return dateOnly(e.creditDate) ?? dateOnly(e.estimatedCreditDate);
}

export function classifyRelease(
  e: ReleaseDates,
  today: string,
): ReleaseVisibility {
  if (e.status === 'reversed') return 'reversed';
  if (e.status === 'unlinked') return 'no_forecast';
  const credit = dateOnly(e.creditDate);
  if (e.status === 'available' && credit && credit <= today) {
    // Consulta paga ainda sem atendimento confirmado (QR): compensada, mas fica "a compensar"
    // até a confirmação; se o horário passar sem confirmação, é estornada.
    if (e.attendance === 'pending') return 'pending';
    return 'withdrawable';
  }
  return releaseExpectedDate(e) ? 'pending' : 'no_forecast';
}

/** Só libera saque com status compensado, `creditDate` informada e já atingida. */
export function isWithdrawableRelease(e: ReleaseDates, today: string): boolean {
  return classifyRelease(e, today) === 'withdrawable';
}

/** Status exibido no portal (compensada com data futura aparece como a compensar). */
function effectiveSettlementStatus(
  e: PayoutReleaseEntry,
  vis: ReleaseVisibility,
): PayoutReleaseStatus {
  if (vis === 'withdrawable') return 'available';
  if (vis === 'pending' && e.status === 'available') return 'pending_credit';
  return e.status;
}

/** Cópia da entrada como o portal deve vê-la (status e datas efetivos). */
function releaseForPortal(
  e: PayoutReleaseEntry,
  vis: ReleaseVisibility,
): PayoutReleaseEntry {
  return {
    ...e,
    status: effectiveSettlementStatus(e, vis),
    estimatedCreditDate:
      vis === 'pending' ? releaseExpectedDate(e) : e.estimatedCreditDate,
    availableAt: vis === 'withdrawable' ? dateOnly(e.creditDate) : undefined,
  };
}

export type AsaasReleaseDecision = {
  status: PayoutReleaseStatus;
  availableAt?: string;
};

/** Converte o status Asaas em estado de liberação do saldo. */
export function releaseDecisionFromAsaas(
  payment: AsaasPayment,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _now?: Date,
): AsaasReleaseDecision {
  const s = String(payment.status ?? '').toUpperCase();
  if (ASAAS_REVERSED_STATUSES.has(s)) return { status: 'reversed' };
  if (ASAAS_RECEIVED_STATUSES.has(s)) {
    // Sem `creditDate` o Asaas não informou a data de liberação: não libera saque
    // (não usamos data de pagamento nem "hoje" como substituto).
    const creditDate = dateOnly(payment.creditDate);
    if (!creditDate) return { status: 'pending_credit' };
    return { status: 'available', availableAt: creditDate };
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
    /** Consulta saúde: exige confirmação do atendimento antes de liberar saque. */
    requireAttendance?: boolean;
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
  if (input.requireAttendance) entry.attendance = 'pending';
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
  const decision = releaseDecisionFromAsaas(
    { ...payment, creditDate: payment.creditDate ?? entry.creditDate },
    now,
  );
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
    entry.availableAt = decision.availableAt ?? entry.availableAt;
  } else {
    entry.availableAt = undefined;
    if (entry.status === 'reversed') {
      entry.reversedAt = entry.reversedAt ?? now.toISOString();
    }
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
    sale.estimatedCreditDate = entry.estimatedCreditDate ?? entry.creditDate;
    sale.availableAt =
      entry.status === 'available' ? entry.availableAt : undefined;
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
 * Atendimento da consulta confirmado (QR lido dentro da janela): a venda pode entrar no saldo
 * assim que o Asaas compensar. Idempotente; não mexe em entradas estornadas.
 */
export function markReleaseAttendanceConfirmedForPayment(
  store: ApiStore,
  connectOneTimePaymentId: string,
  now = new Date(),
): boolean {
  const id = connectOneTimePaymentId.trim();
  if (!id) return false;
  let changed = false;
  for (const entry of ensurePayoutReleases(store)) {
    if (entry.connectOneTimePaymentId !== id) continue;
    if (entry.status === 'reversed' || entry.attendance !== 'pending') continue;
    entry.attendance = 'confirmed';
    entry.updatedAt = now.toISOString();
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
    const pending =
      entry.status === 'pending_payment' || entry.status === 'pending_credit';
    // Compensada sem data de liberação (legado) também é reconsultada até o Asaas informar `creditDate`.
    const availableWithoutCreditDate =
      entry.status === 'available' && !entry.creditDate;
    if (!pending && !availableWithoutCreditDate) return false;
    if (!entry.asaasPaymentId && !entry.connectOneTimePaymentId) return false;
    const last = entry.lastAsaasSyncAt ? Date.parse(entry.lastAsaasSyncAt) : 0;
    const elapsed = now.getTime() - last;
    // Na data prevista (ou depois) reconsulta a cada intervalo; antes disso, no máximo 1x a cada 12h.
    const expected = releaseExpectedDate(entry);
    const due = !expected || expected <= today;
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
  /**
   * Vendas sem data de liberação e sem previsão de recebimento (inclui as sem vínculo):
   * nunca entram no saldo e não aparecem em `entries` nem no extrato.
   */
  withoutForecastNet: number;
  withoutForecastCount: number;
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
  now: Date = new Date(),
): Map<string, number> {
  const ids = new Set(unitIds);
  const today = brDateKey(now);
  const released = new Map<string, number>();
  for (const e of ensurePayoutReleases(store)) {
    if (!ids.has(e.unitId) || !isWithdrawableRelease(e, today)) continue;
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
  now: Date = new Date(),
): WithdrawalBalance {
  const ids = new Set(unitIds);
  const today = brDateKey(now);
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
  let withoutForecastNet = 0;
  let withoutForecastCount = 0;
  let reversedNet = 0;
  let nextEstimated: string | null = null;
  const visible: PayoutReleaseEntry[] = [];
  for (const e of entries) {
    const vis = classifyRelease(e, today);
    if (e.status === 'unlinked') {
      unlinkedNet += e.net;
      unlinkedCount += 1;
    }
    if (vis === 'no_forecast') {
      withoutForecastNet += e.net;
      withoutForecastCount += 1;
      continue;
    }
    visible.push(releaseForPortal(e, vis));
    if (vis === 'withdrawable') {
      releasedGross += e.gross;
      releasedNet += e.net;
    } else if (vis === 'pending') {
      pendingGross += e.gross;
      pendingNet += e.net;
      pendingCount += 1;
      const expected = releaseExpectedDate(e);
      if (expected && (!nextEstimated || expected < nextEstimated)) {
        nextEstimated = expected;
      }
    } else if (vis === 'reversed') {
      reversedNet += e.net;
    }
  }
  const withdrawals = ensureWithdrawalRequests(store)
    .filter((w) => w.allocations.some((a) => ids.has(a.unitId)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const committedMap = committedByUnit(store);
  let withdrawalsCommitted = 0;
  for (const id of ids) withdrawalsCommitted += committedMap.get(id) ?? 0;
  const perUnit = availableByUnit(store, unitIds, now);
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
    withoutForecastNet: round2(withoutForecastNet),
    withoutForecastCount,
    reversedNet: round2(reversedNet),
    minWithdrawalAmount: MIN_WITHDRAWAL_AMOUNT,
    entries: visible.slice(0, 200),
    withdrawals,
  };
}

/** Distribui o valor do saque entre as unidades do escopo (maior saldo primeiro). */
export function allocateWithdrawal(
  store: ApiStore,
  unitIds: string[],
  amount: number,
  now: Date = new Date(),
): { unitId: string; amount: number }[] | null {
  const perUnit = [...availableByUnit(store, unitIds, now).entries()]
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

/**
 * Mês do extrato como o portal deve ver: só vendas com data de liberação ou previsão de
 * recebimento (ou estornadas). Vendas sem previsão (inclui sem cobrança vinculada) saem da
 * lista e dos totais de diária/consulta do mês. Meses já pagos (repasse legado) não mudam.
 * Não altera o store: devolve uma cópia.
 */
export function payoutForStatement(
  payout: MonthlyPayout,
  releasesById: Map<string, PayoutReleaseEntry>,
  today: string,
): MonthlyPayout {
  if (payout.status === 'paid') return payout;
  let hiddenGross = 0;
  let hiddenNet = 0;
  const sales: DailyPassSaleRecord[] = [];
  for (const sale of payout.recentDailySales ?? []) {
    const entry = releasesById.get(sale.id);
    const vis = entry ? classifyRelease(entry, today) : 'no_forecast';
    if (!entry || vis === 'no_forecast') {
      hiddenGross += sale.gross;
      hiddenNet += sale.net;
      continue;
    }
    const view = releaseForPortal(entry, vis);
    sales.push({
      ...sale,
      settlementStatus: view.status,
      estimatedCreditDate: view.estimatedCreditDate,
      availableAt: view.availableAt,
    });
  }
  const originalSales = payout.recentDailySales ?? [];
  const listedGross = round2(
    originalSales.reduce((sum, sale) => sum + (sale.gross ?? 0), 0),
  );
  // A lista recente é limitada (40). Se ela cobre o bruto do mês, o líquido do
  // extrato passa a ser a soma dos repasses das vendas que ficaram visíveis.
  // O líquido gravado é taxa sobre o bruto total e não bate com a soma das linhas
  // quando as taxas por venda diferem.
  const listCoversMonth =
    Math.abs(listedGross - payout.dailyPassGross) < 0.02 ||
    originalSales.length < 40;
  let dailyPassGross: number;
  let dailyPassNet: number;
  if (hiddenGross === 0 && hiddenNet === 0) {
    dailyPassGross = payout.dailyPassGross;
    dailyPassNet = payout.dailyPassNet;
  } else if (listCoversMonth) {
    dailyPassGross = round2(sales.reduce((sum, sale) => sum + (sale.gross ?? 0), 0));
    dailyPassNet = round2(sales.reduce((sum, sale) => sum + (sale.net ?? 0), 0));
  } else {
    dailyPassGross = Math.max(0, round2(payout.dailyPassGross - hiddenGross));
    dailyPassNet = Math.max(0, round2(payout.dailyPassNet - hiddenNet));
  }
  return {
    ...payout,
    dailyPassGross,
    dailyPassNet,
    totalNet: round2(dailyPassNet + payout.connectRepasseTotal),
    recentDailySales: sales,
  };
}

/** Aplica `payoutForStatement` a todos os meses (abertos) das unidades do store. */
export function statementPayoutsFromStore(
  store: Pick<
    ApiStore,
    'payoutsByUnit' | 'payoutHistoryByUnit' | 'payoutReleases'
  >,
  now: Date = new Date(),
): {
  payoutsByUnit: Record<string, MonthlyPayout>;
  payoutHistoryByUnit: Record<string, MonthlyPayout[]>;
} {
  const today = brDateKey(now);
  const releasesById = new Map<string, PayoutReleaseEntry>();
  for (const e of store.payoutReleases ?? []) releasesById.set(e.id, e);
  const payoutsByUnit: Record<string, MonthlyPayout> = {};
  for (const [unitId, p] of Object.entries(store.payoutsByUnit ?? {})) {
    payoutsByUnit[unitId] = payoutForStatement(p, releasesById, today);
  }
  const payoutHistoryByUnit: Record<string, MonthlyPayout[]> = {};
  for (const [unitId, months] of Object.entries(
    store.payoutHistoryByUnit ?? {},
  )) {
    payoutHistoryByUnit[unitId] = (months ?? []).map((m) =>
      payoutForStatement(m, releasesById, today),
    );
  }
  return { payoutsByUnit, payoutHistoryByUnit };
}
