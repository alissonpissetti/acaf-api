import { normalizeHolderKey } from './checkIn';
import { brDateKeyFromIso } from './gymLocalTime';
import { verticalForUnit } from './movly-vertical';
import { registerHealthConsultationSale } from './dailyPassSales';
import type { ApiStore, DailyPassSaleRecord, GymUnit } from './types';

export const HEALTH_SALE_ID_PREFIX = 'sale-hc-';

/** Dados de consulta avulsa usados para enriquecer lançamentos no extrato. */
export type HealthConsultationSaleLookupRow = {
  paymentId: string;
  unitId: string;
  holderName: string;
  pricePaid: number;
  occurrenceDate: string;
  appointmentStartAt: string;
  appointmentEndAt: string;
  professionalName: string;
  specialty: string;
};

export type HealthConsultationSaleBackfillOptions = {
  /** Cria venda no repasse aberto quando há pagamento/agenda mas não há `sale-hc-*`. */
  createMissingSales?: boolean;
};

export type HealthConsultationSaleBackfillResult = {
  enriched: number;
  created: number;
  skippedFitness: number;
};

export function paymentIdFromHealthSaleId(saleId: string): string | null {
  if (!saleId.startsWith(HEALTH_SALE_ID_PREFIX)) return null;
  const id = saleId.slice(HEALTH_SALE_ID_PREFIX.length).trim();
  return id || null;
}

function amountsMatch(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.009;
}

function roundGross(g: number): number {
  if (!Number.isFinite(g) || g < 0) return 0;
  return Math.round(g * 100) / 100;
}

function effectiveUnitId(sale: DailyPassSaleRecord, contextUnitId?: string): string {
  return sale.unitId?.trim() || contextUnitId?.trim() || '';
}

function saleUnit(
  store: ApiStore,
  sale: DailyPassSaleRecord,
  contextUnitId?: string,
): GymUnit | undefined {
  const unitId = effectiveUnitId(sale, contextUnitId);
  if (!unitId) return undefined;
  return store.units.find((u) => u.id === unitId);
}

/** Chave estável para casar venda legada com agendamento (sem payment id). */
export function consultationIdentityKey(
  unitId: string,
  occurrenceDate: string,
  holderName: string,
): string {
  return `${unitId.trim()}|${occurrenceDate.trim()}|${normalizeHolderKey(holderName)}`;
}

export function consultationStrictKey(
  unitId: string,
  occurrenceDate: string,
  holderName: string,
  gross: number,
): string {
  return `${consultationIdentityKey(unitId, occurrenceDate, holderName)}|${roundGross(gross)}`;
}

export type HealthConsultationLookupIndexes = {
  byPaymentId: Map<string, HealthConsultationSaleLookupRow>;
  byStrictKey: Map<string, HealthConsultationSaleLookupRow>;
  byIdentityKey: Map<string, HealthConsultationSaleLookupRow[]>;
  /** unitId|YYYY-MM-DD|gross — útil quando o nome no extrato difere do agendamento (ex.: Colaborador). */
  byUnitDateGross: Map<string, HealthConsultationSaleLookupRow[]>;
};

function unitDateGrossKey(unitId: string, occurrenceDate: string, gross: number): string {
  return `${unitId.trim()}|${occurrenceDate.trim()}|${roundGross(gross)}`;
}

export function buildHealthConsultationLookupIndexes(
  lookupRows: HealthConsultationSaleLookupRow[],
): HealthConsultationLookupIndexes {
  const byPaymentId = new Map<string, HealthConsultationSaleLookupRow>();
  const byStrictKey = new Map<string, HealthConsultationSaleLookupRow>();
  const byIdentityKey = new Map<string, HealthConsultationSaleLookupRow[]>();
  const byUnitDateGross = new Map<string, HealthConsultationSaleLookupRow[]>();

  for (const row of lookupRows) {
    const pid = row.paymentId.trim();
    if (pid) byPaymentId.set(pid, row);

    const gross = row.pricePaid > 0 ? row.pricePaid : 0;
    if (gross > 0) {
      const strict = consultationStrictKey(
        row.unitId,
        row.occurrenceDate,
        row.holderName,
        gross,
      );
      if (!byStrictKey.has(strict)) byStrictKey.set(strict, row);

      const udg = unitDateGrossKey(row.unitId, row.occurrenceDate, gross);
      const udgList = byUnitDateGross.get(udg) ?? [];
      udgList.push(row);
      byUnitDateGross.set(udg, udgList);
    }

    const identity = consultationIdentityKey(row.unitId, row.occurrenceDate, row.holderName);
    const list = byIdentityKey.get(identity) ?? [];
    list.push(row);
    byIdentityKey.set(identity, list);
  }

  for (const list of byIdentityKey.values()) {
    list.sort((a, b) => a.appointmentStartAt.localeCompare(b.appointmentStartAt));
  }
  for (const list of byUnitDateGross.values()) {
    list.sort((a, b) => a.appointmentStartAt.localeCompare(b.appointmentStartAt));
  }

  return { byPaymentId, byStrictKey, byIdentityKey, byUnitDateGross };
}

function pickUnusedRow(
  candidates: HealthConsultationSaleLookupRow[],
  usedPaymentIds: Set<string>,
): HealthConsultationSaleLookupRow | null {
  const available = candidates.filter((r) => !usedPaymentIds.has(r.paymentId));
  if (available.length === 0) return null;
  if (available.length === 1) return available[0]!;
  return available[0]!;
}

function priceRowMatchesSaleGross(
  row: HealthConsultationSaleLookupRow,
  saleGross: number,
): boolean {
  if (row.pricePaid <= 0) return true;
  return amountsMatch(row.pricePaid, saleGross);
}

function healthConsultationCheckInPaymentIds(
  store: ApiStore,
  sale: DailyPassSaleRecord,
): string[] {
  const unitId = sale.unitId?.trim();
  const holderKey = normalizeHolderKey(sale.studentName);
  const saleDate = sale.date?.trim();
  const ids = new Set<string>();

  for (const entry of store.checkInLog ?? []) {
    if (entry.type !== 'daily_pass') continue;
    if (entry.receptionNote !== 'health_consultation') continue;
    if (unitId && entry.unitId !== unitId) continue;
    if (normalizeHolderKey(entry.holderName) !== holderKey) continue;
    if (saleDate && brDateKeyFromIso(entry.validatedAt) !== saleDate) continue;

    const code = entry.code.trim().toUpperCase();
    if (code.startsWith('HC-')) {
      const pid = code.slice(3).trim();
      if (pid) ids.add(pid);
      continue;
    }
    const entryId = entry.id?.trim() ?? '';
    if (entryId.startsWith('ci-hc-')) {
      const pid = entryId.slice('ci-hc-'.length).trim();
      if (pid) ids.add(pid);
    }
  }

  return [...ids];
}

export function resolveConnectPaymentIdForSale(
  store: ApiStore,
  sale: DailyPassSaleRecord,
  lookupByPaymentId: Map<string, HealthConsultationSaleLookupRow>,
  contextUnitId?: string,
): string | null {
  const fromSaleId = paymentIdFromHealthSaleId(sale.id);
  if (fromSaleId) return fromSaleId;

  for (const pid of healthConsultationCheckInPaymentIds(store, sale)) {
    return pid;
  }

  const unit = saleUnit(store, sale, contextUnitId);
  if (!unit || verticalForUnit(store, unit) !== 'health') return null;

  const saleDate = sale.date?.trim();
  if (!saleDate) return null;
  const holderKey = normalizeHolderKey(sale.studentName);

  const heuristicMatches = [...lookupByPaymentId.values()].filter(
    (row) =>
      row.unitId === unit.id &&
      row.occurrenceDate === saleDate &&
      normalizeHolderKey(row.holderName) === holderKey &&
      priceRowMatchesSaleGross(row, sale.gross),
  );
  if (heuristicMatches.length === 1) {
    return heuristicMatches[0]!.paymentId;
  }

  return null;
}

export function resolveLookupRowForSale(
  store: ApiStore,
  sale: DailyPassSaleRecord,
  indexes: HealthConsultationLookupIndexes,
  contextUnitId?: string,
  usedPaymentIds?: Set<string>,
): HealthConsultationSaleLookupRow | null {
  const unitId = effectiveUnitId(sale, contextUnitId);
  const saleDate = sale.date?.trim();
  if (!unitId || !saleDate) return null;
  const used = usedPaymentIds ?? new Set<string>();

  const paymentId = resolveConnectPaymentIdForSale(
    store,
    sale,
    indexes.byPaymentId,
    contextUnitId,
  );
  if (paymentId) {
    const byPid = indexes.byPaymentId.get(paymentId);
    if (byPid && !used.has(byPid.paymentId)) return byPid;
  }

  const strict = consultationStrictKey(unitId, saleDate, sale.studentName, sale.gross);
  const strictRow = indexes.byStrictKey.get(strict);
  if (strictRow && !used.has(strictRow.paymentId)) return strictRow;

  const identity = consultationIdentityKey(unitId, saleDate, sale.studentName);
  const identityCandidates = indexes.byIdentityKey.get(identity) ?? [];
  const identityPick = pickUnusedRow(identityCandidates, used);
  if (identityPick) return identityPick;

  const udg = unitDateGrossKey(unitId, saleDate, sale.gross);
  const udgPick = pickUnusedRow(indexes.byUnitDateGross.get(udg) ?? [], used);
  if (udgPick) return udgPick;

  return null;
}

export function shouldEnrichHealthSale(
  store: ApiStore,
  sale: DailyPassSaleRecord,
  row: HealthConsultationSaleLookupRow,
  paymentId: string | null,
  contextUnitId?: string,
): boolean {
  if (isHealthConsultationSale(store, sale, paymentId)) return true;
  const unit = saleUnit(store, sale, contextUnitId);
  return unit != null && verticalForUnit(store, unit) === 'health' && row.unitId === unit.id;
}

export function isHealthConsultationSale(
  store: ApiStore,
  sale: DailyPassSaleRecord,
  paymentId: string | null,
): boolean {
  if (paymentId) return true;
  if (paymentIdFromHealthSaleId(sale.id)) return true;
  return healthConsultationCheckInPaymentIds(store, sale).length > 0;
}

function saleHasHealthDetails(sale: DailyPassSaleRecord): boolean {
  const hasSchedule = Boolean(sale.appointmentStartAt?.trim());
  const hasPeople = Boolean(sale.professionalName?.trim() || sale.specialty?.trim());
  return hasSchedule && hasPeople;
}

function copyHealthSaleMetadata(
  target: DailyPassSaleRecord,
  source: DailyPassSaleRecord,
): boolean {
  let changed = false;
  if (!target.appointmentStartAt?.trim() && source.appointmentStartAt?.trim()) {
    target.appointmentStartAt = source.appointmentStartAt;
    changed = true;
  }
  if (!target.appointmentEndAt?.trim() && source.appointmentEndAt?.trim()) {
    target.appointmentEndAt = source.appointmentEndAt;
    changed = true;
  }
  if (!target.professionalName?.trim() && source.professionalName?.trim()) {
    target.professionalName = source.professionalName;
    changed = true;
  }
  if (!target.specialty?.trim() && source.specialty?.trim()) {
    target.specialty = source.specialty;
    changed = true;
  }
  return changed;
}

/** Mesmo `sale.id` pode existir no repasse aberto e no histórico (cópias distintas). */
function propagateHealthSaleMetadata(store: ApiStore): void {
  const seen = new Map<string, DailyPassSaleRecord>();
  forEachSaleList(store, (sales) => {
    for (const sale of sales) {
      const prev = seen.get(sale.id);
      if (!prev) {
        seen.set(sale.id, sale);
        continue;
      }
      copyHealthSaleMetadata(prev, sale);
      copyHealthSaleMetadata(sale, prev);
    }
  });
}

function enrichSaleFromLookup(
  sale: DailyPassSaleRecord,
  row: HealthConsultationSaleLookupRow,
): boolean {
  let changed = false;
  if (!sale.appointmentStartAt?.trim() && row.appointmentStartAt) {
    sale.appointmentStartAt = row.appointmentStartAt;
    changed = true;
  }
  if (!sale.appointmentEndAt?.trim() && row.appointmentEndAt) {
    sale.appointmentEndAt = row.appointmentEndAt;
    changed = true;
  }
  if (!sale.professionalName?.trim() && row.professionalName.trim()) {
    sale.professionalName = row.professionalName.trim();
    changed = true;
  }
  if (!sale.specialty?.trim() && row.specialty.trim()) {
    sale.specialty = row.specialty.trim();
    changed = true;
  }
  return changed;
}

function forEachSaleList(
  store: ApiStore,
  fn: (sales: DailyPassSaleRecord[], unitId: string, payoutKey: 'open' | 'history') => void,
): void {
  for (const [unitId, payout] of Object.entries(store.payoutsByUnit ?? {})) {
    if (payout?.recentDailySales?.length) {
      fn(payout.recentDailySales, unitId, 'open');
    }
  }
  for (const [unitId, history] of Object.entries(store.payoutHistoryByUnit ?? {})) {
    for (const month of history ?? []) {
      if (month.recentDailySales?.length) {
        fn(month.recentDailySales, unitId, 'history');
      }
    }
  }
}

function saleExistsForPayment(store: ApiStore, paymentId: string): boolean {
  const targetId = `${HEALTH_SALE_ID_PREFIX}${paymentId}`;
  let found = false;
  forEachSaleList(store, (sales) => {
    if (sales.some((s) => s.id === targetId)) found = true;
  });
  return found;
}

function saleExistsForConsultationRow(
  store: ApiStore,
  row: HealthConsultationSaleLookupRow,
): boolean {
  if (saleExistsForPayment(store, row.paymentId)) return true;
  const holderKey = normalizeHolderKey(row.holderName);
  let found = false;
  forEachSaleList(store, (sales) => {
    for (const sale of sales) {
      if (sale.unitId !== row.unitId) continue;
      if (sale.date !== row.occurrenceDate) continue;
      if (normalizeHolderKey(sale.studentName) !== holderKey) continue;
      if (row.pricePaid > 0 && !amountsMatch(sale.gross, row.pricePaid)) continue;
      found = true;
    }
  });
  return found;
}

function resolvePriceForMissingSale(store: ApiStore, row: HealthConsultationSaleLookupRow): number {
  if (row.pricePaid > 0) return row.pricePaid;
  const unit = store.units.find((u) => u.id === row.unitId);
  return unit?.dailyPassPrice ?? 0;
}

function syncPayoutHistorySalesFromMaster(
  store: ApiStore,
  unitId: string,
  masterSales: DailyPassSaleRecord[],
): void {
  const byId = new Map(masterSales.map((s) => [s.id, s]));
  const history = store.payoutHistoryByUnit[unitId];
  if (!history?.length) return;
  for (let i = 0; i < history.length; i++) {
    const month = history[i];
    if (!month?.recentDailySales?.length) continue;
    history[i] = {
      ...month,
      recentDailySales: month.recentDailySales.map((sale) => byId.get(sale.id) ?? sale),
    };
  }
}

function syncOpenPayoutHistorySales(store: ApiStore, unitId: string): void {
  const payout = store.payoutsByUnit[unitId];
  if (!payout) return;
  syncPayoutHistorySalesFromMaster(store, unitId, payout.recentDailySales);
}

/**
 * Enriquece `recentDailySales` com horário, profissional e especialidade (idempotente).
 * Não altera totais de repasse — só metadados de exibição no extrato saúde.
 */
export function backfillHealthConsultationSaleDetails(
  store: ApiStore,
  lookupRows: HealthConsultationSaleLookupRow[],
  options: HealthConsultationSaleBackfillOptions = {},
): HealthConsultationSaleBackfillResult {
  const indexes = buildHealthConsultationLookupIndexes(lookupRows);

  const result: HealthConsultationSaleBackfillResult = {
    enriched: 0,
    created: 0,
    skippedFitness: 0,
  };

  const touchedOpenUnits = new Set<string>();
  const usedLookupPaymentIds = new Set<string>();

  forEachSaleList(store, (sales, listUnitId) => {
    for (const sale of sales) {
      if (saleHasHealthDetails(sale)) continue;

      const paymentId = resolveConnectPaymentIdForSale(
        store,
        sale,
        indexes.byPaymentId,
        listUnitId,
      );
      const row = resolveLookupRowForSale(
        store,
        sale,
        indexes,
        listUnitId,
        usedLookupPaymentIds,
      );
      if (!row) {
        const unit = saleUnit(store, sale, listUnitId);
        if (unit && verticalForUnit(store, unit) === 'fitness') {
          result.skippedFitness += 1;
        }
        continue;
      }

      if (!shouldEnrichHealthSale(store, sale, row, paymentId, listUnitId)) continue;

      if (!sale.unitId?.trim()) {
        sale.unitId = listUnitId;
      }

      if (enrichSaleFromLookup(sale, row)) {
        usedLookupPaymentIds.add(row.paymentId);
        result.enriched += 1;
        touchedOpenUnits.add(listUnitId);
      }
    }
  });

  for (const unitId of touchedOpenUnits) {
    syncOpenPayoutHistorySales(store, unitId);
  }

  if (options.createMissingSales) {
    for (const row of indexes.byPaymentId.values()) {
      const unit = store.units.find((u) => u.id === row.unitId);
      if (!unit || verticalForUnit(store, unit) !== 'health') continue;
      if (saleExistsForConsultationRow(store, row)) continue;
      if (!store.payoutsByUnit[row.unitId]) continue;

      const pricePaid = resolvePriceForMissingSale(store, row);
      if (pricePaid <= 0) continue;

      registerHealthConsultationSale(store, {
        unitId: row.unitId,
        holderName: row.holderName,
        pricePaid,
        occurrenceDate: row.occurrenceDate,
        appointmentStartAt: row.appointmentStartAt,
        appointmentEndAt: row.appointmentEndAt,
        professionalName: row.professionalName,
        specialty: row.specialty,
        connectOneTimePaymentId: row.paymentId,
      });
      result.created += 1;
      touchedOpenUnits.add(row.unitId);
    }
    for (const unitId of touchedOpenUnits) {
      syncOpenPayoutHistorySales(store, unitId);
    }
  }

  propagateHealthSaleMetadata(store);

  return result;
}