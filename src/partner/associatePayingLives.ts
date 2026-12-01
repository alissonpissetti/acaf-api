import type { ApiStore } from './types';
import { normalizeHolderKey } from './checkIn';
import { brDateKeyFromIso, brDateKeyToday } from './gymLocalTime';

function currentMonthPrefixBr(): string {
  return brDateKeyToday().slice(0, 7);
}

/** Tipos de check-in que representam plano Movly (inclui legado do store). */
function isConnectPlanCheckInType(type: string | undefined): boolean {
  const t = String(type ?? '');
  return t === 'connect_member' || t === 'connect_visitor';
}

/** Data civil (Brasília) do evento de check-in. */
function checkInBrDateKey(validatedAt: string): string {
  const raw = String(validatedAt ?? '').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  return brDateKeyFromIso(raw);
}

/** Data do check-in no fuso Brasil, alinhada ao mês civil de vidas pagantes. */
function checkInValidatedInMonth(validatedAt: string, monthPrefix: string): boolean {
  const d = checkInBrDateKey(validatedAt);
  if (!d) return false;
  return d.slice(0, 7) === monthPrefix;
}

function checkInOnOrBeforeBrDate(validatedAt: string, monthPrefix: string, throughYmd: string): boolean {
  const d = checkInBrDateKey(validatedAt);
  if (!d || !d.startsWith(monthPrefix)) return false;
  return d <= throughYmd;
}

function unitAllowed(unitIds: Set<string> | undefined, unitId: string): boolean {
  return !unitIds || unitIds.has(unitId);
}

/**
 * Titulares únicos com check-in de plano no mês (confirmado no log ou pendente na recepção).
 * Esta é a definição de vida pagante: sem check-in no mês, não há mensalidade da empresa naquele período.
 */
function collectCheckInHolderKeysThroughDate(
  store: ApiStore,
  monthPrefix: string,
  throughYmd: string,
  keys: Set<string>,
  unitIds?: Set<string>,
): void {
  for (const entry of store.checkInLog ?? []) {
    if (!isConnectPlanCheckInType(entry.type)) continue;
    if (!unitAllowed(unitIds, entry.unitId)) continue;
    if (!checkInOnOrBeforeBrDate(entry.validatedAt, monthPrefix, throughYmd)) continue;
    const key = normalizeHolderKey(entry.holderName);
    if (key) keys.add(key);
  }
  for (const pending of store.pendingCheckIns ?? []) {
    if (pending.status !== 'pending') continue;
    if (!isConnectPlanCheckInType(pending.type)) continue;
    if (!unitAllowed(unitIds, pending.unitId)) continue;
    if (!checkInOnOrBeforeBrDate(pending.requestedAt, monthPrefix, throughYmd)) continue;
    const key = normalizeHolderKey(pending.holderName);
    if (key) keys.add(key);
  }
}

function collectCheckInHolderKeysThisMonth(
  store: ApiStore,
  monthPrefix: string,
  keys: Set<string>,
  unitIds?: Set<string>,
): void {
  for (const entry of store.checkInLog ?? []) {
    if (!isConnectPlanCheckInType(entry.type)) continue;
    if (!unitAllowed(unitIds, entry.unitId)) continue;
    if (!checkInValidatedInMonth(entry.validatedAt, monthPrefix)) continue;
    const key = normalizeHolderKey(entry.holderName);
    if (key) keys.add(key);
  }
  for (const pending of store.pendingCheckIns ?? []) {
    if (pending.status !== 'pending') continue;
    if (!isConnectPlanCheckInType(pending.type)) continue;
    if (!unitAllowed(unitIds, pending.unitId)) continue;
    if (!checkInValidatedInMonth(pending.requestedAt, monthPrefix)) continue;
    const key = normalizeHolderKey(pending.holderName);
    if (key) keys.add(key);
  }
}

function payingLifeHolderKeys(
  store: ApiStore,
  unitIds?: Set<string>,
  monthPrefix = currentMonthPrefixBr(),
): Set<string> {
  const keys = new Set<string>();
  collectCheckInHolderKeysThisMonth(store, monthPrefix, keys, unitIds);
  return keys;
}

export function currentAssociatePayingLivesMonthPrefix(): string {
  return currentMonthPrefixBr();
}

export function previousAssociatePayingLivesMonthPrefix(monthPrefix = currentMonthPrefixBr()): string {
  const [y, m] = monthPrefix.split('-').map((part) => Number(part));
  if (!y || !m) return monthPrefix;
  const d = new Date(Date.UTC(y, m - 1, 1));
  d.setUTCMonth(d.getUTCMonth() - 1);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Titulares únicos com check-in de plano no mês civil (confirmado ou pendente). */
export function countCheckInPayingHoldersThisMonth(
  store: ApiStore,
  unitIds?: Set<string>,
  monthPrefix = currentMonthPrefixBr(),
): number {
  return payingLifeHolderKeys(store, unitIds, monthPrefix).size;
}

/** Quantidade de check-ins de plano confirmados no log no mês (pode ser > titulares únicos). */
export function countCheckInEventsThisMonth(
  store: ApiStore,
  unitIds?: Set<string>,
  monthPrefix = currentMonthPrefixBr(),
): number {
  let count = 0;
  for (const entry of store.checkInLog ?? []) {
    if (!isConnectPlanCheckInType(entry.type)) continue;
    if (!unitAllowed(unitIds, entry.unitId)) continue;
    if (!checkInValidatedInMonth(entry.validatedAt, monthPrefix)) continue;
    count += 1;
  }
  return count;
}

/**
 * Vidas pagantes no escopo de unidades (portal da associação).
 * Somente check-ins de plano nas unidades informadas.
 */
export function countAssociatePayingLivesForUnits(store: ApiStore, unitIds: Set<string>): number {
  if (!unitIds.size) return 0;
  return payingLifeHolderKeys(store, unitIds).size;
}

export type PlanCheckInLogSummary = {
  validatedAt: string;
  type: string;
  holderName: string;
  unitId: string;
};

export type PayingLivesDiagnostics = {
  /** Titulares únicos com check-in de plano no mês — igual ao KPI de vidas pagantes. */
  count: number;
  monthPrefix: string;
  checkInHoldersThisMonth: number;
  checkInEventsThisMonth: number;
  pendingHoldersThisMonth: number;
  connectMembersTotal: number;
  /** Entradas totais no log (qualquer tipo) — útil para suporte. */
  checkInLogTotal: number;
  /** Último check-in de plano no log (independente do mês). */
  lastPlanCheckIn: PlanCheckInLogSummary | null;
  /** Pico gravado nos snapshots do mês civil anterior (só informativo). */
  previousMonthPrefix?: string;
  previousMonthPeakPayingLives?: number;
  /** Check-ins de plano no mês anterior (titulares únicos). */
  previousMonthCheckInHolders?: number;
};

function countPendingHoldersThisMonth(
  store: ApiStore,
  unitIds?: Set<string>,
  monthPrefix = currentMonthPrefixBr(),
): number {
  const keys = new Set<string>();
  for (const pending of store.pendingCheckIns ?? []) {
    if (pending.status !== 'pending') continue;
    if (!isConnectPlanCheckInType(pending.type)) continue;
    if (!unitAllowed(unitIds, pending.unitId)) continue;
    if (!checkInValidatedInMonth(pending.requestedAt, monthPrefix)) continue;
    const key = normalizeHolderKey(pending.holderName);
    if (key) keys.add(key);
  }
  return keys.size;
}

function lastPlanCheckInInLog(store: ApiStore): PlanCheckInLogSummary | null {
  let best: PlanCheckInLogSummary | null = null;
  for (const entry of store.checkInLog ?? []) {
    if (!isConnectPlanCheckInType(entry.type)) continue;
    const row: PlanCheckInLogSummary = {
      validatedAt: entry.validatedAt,
      type: String(entry.type ?? ''),
      holderName: entry.holderName,
      unitId: entry.unitId,
    };
    if (!best || String(entry.validatedAt).localeCompare(best.validatedAt) > 0) {
      best = row;
    }
  }
  return best;
}

export function diagnoseAssociatePayingLives(store: ApiStore): PayingLivesDiagnostics {
  const monthPrefix = currentMonthPrefixBr();
  const holders = countCheckInPayingHoldersThisMonth(store);
  return {
    count: holders,
    monthPrefix,
    checkInHoldersThisMonth: holders,
    checkInEventsThisMonth: countCheckInEventsThisMonth(store),
    pendingHoldersThisMonth: countPendingHoldersThisMonth(store),
    connectMembersTotal: store.connectMembers?.length ?? 0,
    checkInLogTotal: store.checkInLog?.length ?? 0,
    lastPlanCheckIn: lastPlanCheckInInLog(store),
  };
}

/**
 * Titulares únicos com ≥1 check-in de plano no mês civil (Brasília), confirmado ou pendente.
 * O KPI oficial (snapshots / dashboard) aplica piso mensal: no mesmo mês civil o número
 * não retrocede; só recomeça quando o mês muda.
 */
export function countAssociatePayingLives(store: ApiStore, monthPrefix?: string): number {
  return payingLifeHolderKeys(store, undefined, monthPrefix ?? currentMonthPrefixBr()).size;
}

/**
 * Titulares distintos com check-in de plano no mês civil até `throughYmd` (inclusive), horário de Brasília.
 */
export function countAssociatePayingLivesThroughDate(
  store: ApiStore,
  monthPrefix: string,
  throughYmd: string,
  unitIds?: Set<string>,
): number {
  const keys = new Set<string>();
  collectCheckInHolderKeysThroughDate(store, monthPrefix, throughYmd, keys, unitIds);
  return keys.size;
}

export type PayingLivesMonthlyBucket = {
  monthKey: string;
  /** Titulares com 1º check-in de plano ever neste mês (laranja no gráfico). */
  newHolders: number;
  /** Titulares que já tinham check-in de plano antes deste mês (azul). */
  returningHolders: number;
  /** Soma titulares únicos no mês (novos + recorrentes). */
  totalHolders: number;
};

function forEachPlanCheckInBrDate(
  store: ApiStore,
  visit: (holderKey: string, brDate: string) => void,
): void {
  for (const entry of store.checkInLog ?? []) {
    if (!isConnectPlanCheckInType(entry.type)) continue;
    const key = normalizeHolderKey(entry.holderName);
    const d = checkInBrDateKey(entry.validatedAt);
    if (key && d) visit(key, d);
  }
  for (const pending of store.pendingCheckIns ?? []) {
    if (pending.status !== 'pending') continue;
    if (!isConnectPlanCheckInType(pending.type)) continue;
    const key = normalizeHolderKey(pending.holderName);
    const d = checkInBrDateKey(pending.requestedAt);
    if (key && d) visit(key, d);
  }
}

function firstPlanCheckInBrDateByHolder(store: ApiStore): Map<string, string> {
  const first = new Map<string, string>();
  forEachPlanCheckInBrDate(store, (key, d) => {
    const prev = first.get(key);
    if (!prev || d < prev) first.set(key, d);
  });
  return first;
}

function holderKeysWithPlanCheckInInMonth(store: ApiStore, monthKey: string): Set<string> {
  const keys = new Set<string>();
  forEachPlanCheckInBrDate(store, (key, d) => {
    if (d.slice(0, 7) === monthKey) keys.add(key);
  });
  return keys;
}

/**
 * Histórico mês a mês: titulares únicos com check-in de plano, divididos entre
 * 1º check-in na plataforma (novo) e quem já usou em meses anteriores (recorrente).
 */
export function buildPayingLivesMonthlyHistory(store: ApiStore): PayingLivesMonthlyBucket[] {
  const firstByHolder = firstPlanCheckInBrDateByHolder(store);
  const monthKeys = new Set<string>();

  forEachPlanCheckInBrDate(store, (_key, d) => {
    monthKeys.add(d.slice(0, 7));
  });
  for (const row of store.associateRepasseSnapshots ?? []) {
    const mk = String(row?.date ?? '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(mk)) monthKeys.add(mk);
  }
  monthKeys.add(currentMonthPrefixBr());

  return [...monthKeys]
    .sort()
    .map((monthKey) => {
      const inMonth = holderKeysWithPlanCheckInInMonth(store, monthKey);
      let newHolders = 0;
      let returningHolders = 0;
      for (const key of inMonth) {
        const first = firstByHolder.get(key);
        if (!first) continue;
        const firstMonth = first.slice(0, 7);
        if (firstMonth === monthKey) newHolders += 1;
        else if (firstMonth < monthKey) returningHolders += 1;
      }
      return {
        monthKey,
        newHolders,
        returningHolders,
        totalHolders: newHolders + returningHolders,
      };
    });
}

/** Primeira data (Brasília) com check-in de plano no mês, ou null. */
export function earliestPlanCheckInBrDateInMonth(store: ApiStore, monthPrefix: string): string | null {
  let min: string | null = null;
  const consider = (validatedAt: string, type: string | undefined) => {
    if (!isConnectPlanCheckInType(type)) return;
    const d = checkInBrDateKey(validatedAt);
    if (!d.startsWith(monthPrefix)) return;
    if (!min || d < min) min = d;
  };
  for (const entry of store.checkInLog ?? []) {
    consider(entry.validatedAt, entry.type);
  }
  for (const pending of store.pendingCheckIns ?? []) {
    if (pending.status !== 'pending') continue;
    consider(pending.requestedAt, pending.type);
  }
  return min;
}