import type {
  ApiStore,
  CheckInLogEntry,
  ConnectPlanId,
  GymStudent,
  PrimaryGymChangeRecord,
} from './types';
import { normalizeHolderKey } from './checkIn';
import { currentMonthPrefix } from './student-stats';
import { getDomain } from './store';
import type { UnitScope } from './aggregatePayout';
import { isConnectSyntheticEmail } from '../asaas/connect-checkout-identity';

export type PartnerClientRelationship = 'primary' | 'daily_pass' | 'visitor' | 'mixed';

export type PartnerClientSummary = {
  holderKey: string;
  name: string;
  email?: string;
  cpf?: string;
  companyName?: string;
  connectPlanId?: ConnectPlanId;
  isPrimaryMember: boolean;
  primaryUnitId?: string;
  primaryUnitName?: string;
  primaryChosenAt?: string;
  connectSince?: string;
  totalCheckIns: number;
  checkInsThisMonth: number;
  dailyPassesTotal: number;
  dailyPassesThisMonth: number;
  lastVisit?: string;
  relationship: PartnerClientRelationship;
  dailyPassPricePaid?: number;
  corporateBenefitPerMonth?: number;
  employeeChargePerMonth?: number;
  planReferencePricePerMonth?: number;
};

export type PartnerClientCheckIn = {
  id: string;
  unitId: string;
  unitName: string;
  type: CheckInLogEntry['type'];
  validatedAt: string;
  code: string;
};

export type PartnerClientPrimaryHistory = {
  currentPrimaryUnitId?: string;
  currentPrimaryUnitName?: string;
  primaryChosenAt?: string;
  connectSince?: string;
  connectPlanId?: ConnectPlanId;
  connectPlanName?: string;
  primaryCheckInsSinceFirst?: number;
  changes: PrimaryGymChangeRecord[];
};

export type PartnerClientDetail = PartnerClientSummary & {
  checkIns: PartnerClientCheckIn[];
  primaryHistory: PartnerClientPrimaryHistory;
  studentRecords: GymStudent[];
};

type ClientAccumulator = {
  holderKey: string;
  name: string;
  email?: string;
  cpf?: string;
  companyName?: string;
  connectPlanId?: ConnectPlanId;
  isPrimaryMember: boolean;
  primaryUnitId?: string;
  primaryUnitName?: string;
  primaryChosenAt?: string;
  connectSince?: string;
  totalCheckIns: number;
  checkInsThisMonth: number;
  dailyPassesTotal: number;
  dailyPassesThisMonth: number;
  lastVisit?: string;
  hadConnectCheckIn: boolean;
  hadDailyCheckIn: boolean;
  studentIds: Set<string>;
  dailyPassPricePaid?: number;
  corporateBenefitPerMonth?: number;
  employeeChargePerMonth?: number;
  planReferencePricePerMonth?: number;
};

function connectPlanLabel(planId?: ConnectPlanId): string | undefined {
  if (!planId) return undefined;
  const domain = getDomain() as { connectPlans?: Array<{ id: string; name?: string }> };
  const plan = domain.connectPlans?.find((p) => p.id === planId);
  return plan?.name ?? planId;
}

function scopedUnitIds(unitIds: string[], unitScope: UnitScope, activeUnitId: string): Set<string> {
  if (unitScope === 'single' && activeUnitId) return new Set([activeUnitId]);
  return new Set(unitIds);
}

function unitName(store: ApiStore, unitId: string): string {
  const unit = store.units.find((u) => u.id === unitId);
  if (!unit) return unitId;
  return unit.unitName?.trim() || unit.neighborhood || unitId;
}

/** Rótulo para UI: nome da rede + unidade (ex.: "Academia X — Unidade Bairro Alto"). */
export function unitDisplayLabel(store: ApiStore, unitId: string): string {
  const unitLabel = unitName(store, unitId);
  const unit = store.units.find((u) => u.id === unitId);
  const network = unit?.networkId
    ? store.networks.find((n) => n.id === unit.networkId)
    : undefined;
  const networkLabel = network?.name?.trim();
  if (networkLabel) return `${networkLabel} — ${unitLabel}`;
  return unitLabel;
}

function mergeStudentFields(acc: ClientAccumulator, student: GymStudent): void {
  const studentEmail = student.email?.trim();
  if (!acc.email && studentEmail && !isConnectSyntheticEmail(studentEmail)) {
    acc.email = studentEmail;
  }
  if (!acc.cpf && student.cpf?.trim()) acc.cpf = student.cpf.trim();
  if (!acc.companyName && student.companyName?.trim()) acc.companyName = student.companyName.trim();
  if (!acc.connectPlanId && student.connectPlanId) acc.connectPlanId = student.connectPlanId;
  if (student.dailyPassPricePaid != null) acc.dailyPassPricePaid = student.dailyPassPricePaid;
  if (student.corporateBenefitPerMonth != null) {
    acc.corporateBenefitPerMonth = student.corporateBenefitPerMonth;
  }
  if (student.employeeChargePerMonth != null) {
    acc.employeeChargePerMonth = student.employeeChargePerMonth;
  }
  if (student.planReferencePricePerMonth != null) {
    acc.planReferencePricePerMonth = student.planReferencePricePerMonth;
  }
  if (student.name.trim().length >= acc.name.trim().length) acc.name = student.name.trim();
}

function resolveCompanyForHolder(store: ApiStore, holderKey: string): string | undefined {
  for (const member of store.connectMembers ?? []) {
    if (member.holderKey === holderKey && member.companyName?.trim()) {
      return member.companyName.trim();
    }
  }
  for (const student of store.students) {
    if (normalizeHolderKey(student.name) === holderKey && student.companyName?.trim()) {
      return student.companyName.trim();
    }
  }
  return undefined;
}

/** Vincula empresa do cadastro global (qualquer unidade) ao cliente da unidade. */
function enrichClientFromGlobalStore(store: ApiStore, acc: ClientAccumulator): void {
  for (const student of store.students) {
    if (normalizeHolderKey(student.name) !== acc.holderKey) continue;
    mergeStudentFields(acc, student);
  }
  if (!acc.companyName?.trim()) {
    const company = resolveCompanyForHolder(store, acc.holderKey);
    if (company) acc.companyName = company;
  }
}

function relationshipFor(acc: ClientAccumulator): PartnerClientRelationship {
  if (acc.isPrimaryMember) {
    if (acc.hadDailyCheckIn && !acc.hadConnectCheckIn) return 'mixed';
    return 'primary';
  }
  if (acc.hadDailyCheckIn) return 'daily_pass';
  if (acc.hadConnectCheckIn) return 'visitor';
  return 'visitor';
}

function ensureClient(
  map: Map<string, ClientAccumulator>,
  holderName: string,
): ClientAccumulator {
  const holderKey = normalizeHolderKey(holderName);
  const existing = map.get(holderKey);
  if (existing) {
    if (holderName.trim().length > existing.name.trim().length) existing.name = holderName.trim();
    return existing;
  }
  const next: ClientAccumulator = {
    holderKey,
    name: holderName.trim(),
    isPrimaryMember: false,
    totalCheckIns: 0,
    checkInsThisMonth: 0,
    dailyPassesTotal: 0,
    dailyPassesThisMonth: 0,
    hadConnectCheckIn: false,
    hadDailyCheckIn: false,
    studentIds: new Set(),
  };
  map.set(holderKey, next);
  return next;
}

function recordCheckIn(
  acc: ClientAccumulator,
  entry: CheckInLogEntry,
  monthPrefix: string,
): void {
  acc.totalCheckIns += 1;
  if (entry.validatedAt.startsWith(monthPrefix)) acc.checkInsThisMonth += 1;
  if (entry.type === 'daily_pass') {
    acc.hadDailyCheckIn = true;
    acc.dailyPassesTotal += 1;
    if (entry.validatedAt.startsWith(monthPrefix)) acc.dailyPassesThisMonth += 1;
  } else {
    acc.hadConnectCheckIn = true;
  }
  if (!acc.lastVisit || entry.validatedAt > acc.lastVisit) acc.lastVisit = entry.validatedAt;
}

function toSummary(acc: ClientAccumulator): PartnerClientSummary {
  return {
    holderKey: acc.holderKey,
    name: acc.name,
    email: acc.email,
    cpf: acc.cpf,
    companyName: acc.companyName,
    connectPlanId: acc.connectPlanId,
    isPrimaryMember: acc.isPrimaryMember,
    primaryUnitId: acc.primaryUnitId,
    primaryUnitName: acc.primaryUnitName,
    primaryChosenAt: acc.primaryChosenAt,
    connectSince: acc.connectSince,
    totalCheckIns: acc.totalCheckIns,
    checkInsThisMonth: acc.checkInsThisMonth,
    dailyPassesTotal: acc.dailyPassesTotal,
    dailyPassesThisMonth: acc.dailyPassesThisMonth,
    lastVisit: acc.lastVisit,
    relationship: relationshipFor(acc),
    dailyPassPricePaid: acc.dailyPassPricePaid,
    corporateBenefitPerMonth: acc.corporateBenefitPerMonth,
    employeeChargePerMonth: acc.employeeChargePerMonth,
    planReferencePricePerMonth: acc.planReferencePricePerMonth,
  };
}

export function listPartnerClients(
  store: ApiStore,
  unitIds: string[],
  unitScope: UnitScope = 'all',
): PartnerClientSummary[] {
  const scopeUnits = scopedUnitIds(unitIds, unitScope, store.activeUnitId);
  const monthPrefix = currentMonthPrefix();
  const map = new Map<string, ClientAccumulator>();

  for (const entry of store.checkInLog) {
    if (!scopeUnits.has(entry.unitId)) continue;
    const acc = ensureClient(map, entry.holderName);
    recordCheckIn(acc, entry, monthPrefix);
  }

  for (const member of store.connectMembers ?? []) {
    if (!member.primaryUnitId || !scopeUnits.has(member.primaryUnitId)) continue;
    const acc = ensureClient(map, member.holderName);
    acc.isPrimaryMember = member.active;
    acc.primaryUnitId = member.primaryUnitId;
    acc.primaryUnitName = member.primaryUnitName ?? unitName(store, member.primaryUnitId);
    acc.primaryChosenAt = member.primaryChosenAt ?? undefined;
    acc.connectSince = member.since;
    acc.connectPlanId = member.connectPlanId;
    if (member.companyName?.trim()) acc.companyName = member.companyName.trim();
    if (member.holderName.trim().length >= acc.name.trim().length) acc.name = member.holderName.trim();
    const holderEmail = member.holderEmail?.trim();
    if (holderEmail && !isConnectSyntheticEmail(holderEmail)) {
      acc.email = holderEmail;
    }
    if (member.holderCpf?.trim() && !acc.cpf) acc.cpf = member.holderCpf.trim();
    if (member.corporateSubsidyPerMonth != null) {
      acc.corporateBenefitPerMonth = member.corporateSubsidyPerMonth;
    } else if (member.corporateBenefitPerMonth != null) {
      acc.corporateBenefitPerMonth = member.corporateBenefitPerMonth;
    }
    if (member.employeeChargePerMonth != null) {
      acc.employeeChargePerMonth = member.employeeChargePerMonth;
    }
    if (member.planReferencePricePerMonth != null) {
      acc.planReferencePricePerMonth = member.planReferencePricePerMonth;
    }
  }

  for (const student of store.students) {
    if (!scopeUnits.has(student.unitId)) continue;
    const acc = ensureClient(map, student.name);
    mergeStudentFields(acc, student);
    acc.studentIds.add(student.id);
  }

  for (const acc of map.values()) {
    enrichClientFromGlobalStore(store, acc);
  }

  const summaries = [...map.values()].map(toSummary);
  return dedupePartnerClientSummaries(store, summaries).sort((a, b) =>
    a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }),
  );
}

function memberUserIdForHolder(store: ApiStore, holderKey: string): string | undefined {
  return store.connectMembers?.find((m) => m.holderKey === holderKey)?.userId?.trim() || undefined;
}

function dedupePartnerClientSummaries(
  store: ApiStore,
  summaries: PartnerClientSummary[],
): PartnerClientSummary[] {
  const orphans: PartnerClientSummary[] = [];
  const byUser = new Map<string, PartnerClientSummary[]>();

  for (const summary of summaries) {
    const userId = memberUserIdForHolder(store, summary.holderKey);
    if (!userId) {
      orphans.push(summary);
      continue;
    }
    const group = byUser.get(userId) ?? [];
    group.push(summary);
    byUser.set(userId, group);
  }

  const picked: PartnerClientSummary[] = [...orphans];
  for (const group of byUser.values()) {
    if (group.length === 1) {
      picked.push(group[0]);
      continue;
    }
    group.sort((a, b) => {
      if (a.isPrimaryMember !== b.isPrimaryMember) return a.isPrimaryMember ? -1 : 1;
      if (a.totalCheckIns !== b.totalCheckIns) return b.totalCheckIns - a.totalCheckIns;
      const aSynthetic = isConnectSyntheticEmail(a.email);
      const bSynthetic = isConnectSyntheticEmail(b.email);
      if (aSynthetic !== bSynthetic) return aSynthetic ? 1 : -1;
      return b.name.length - a.name.length;
    });
    const canonical = group[0];
    for (let i = 1; i < group.length; i++) {
      const other = group[i];
      canonical.totalCheckIns += other.totalCheckIns;
      canonical.checkInsThisMonth += other.checkInsThisMonth;
      canonical.dailyPassesTotal += other.dailyPassesTotal;
      canonical.dailyPassesThisMonth += other.dailyPassesThisMonth;
      if (!canonical.email && other.email && !isConnectSyntheticEmail(other.email)) {
        canonical.email = other.email;
      }
      if (!canonical.cpf && other.cpf) canonical.cpf = other.cpf;
      if (!canonical.lastVisit || (other.lastVisit && other.lastVisit > canonical.lastVisit)) {
        canonical.lastVisit = other.lastVisit;
      }
    }
    picked.push(canonical);
  }

  return picked;
}

export function getPartnerClientDetail(
  store: ApiStore,
  unitIds: string[],
  holderKey: string,
  unitScope: UnitScope = 'all',
): PartnerClientDetail | null {
  const key = normalizeHolderKey(holderKey);
  const scopeUnits = scopedUnitIds(unitIds, unitScope, store.activeUnitId);
  const summaries = listPartnerClients(store, unitIds, unitScope);
  const summary = summaries.find((c) => c.holderKey === key);
  if (!summary) return null;

  const member = store.connectMembers?.find((m) => m.holderKey === key);
  const changes = (store.primaryGymChanges ?? [])
    .filter((c) => c.holderKey === key)
    .sort((a, b) => b.changedAt.localeCompare(a.changedAt));

  const checkIns: PartnerClientCheckIn[] = store.checkInLog
    .filter((e) => scopeUnits.has(e.unitId) && normalizeHolderKey(e.holderName) === key)
    .sort((a, b) => b.validatedAt.localeCompare(a.validatedAt))
    .map((e) => ({
      id: e.id,
      unitId: e.unitId,
      unitName: unitDisplayLabel(store, e.unitId),
      type: e.type,
      validatedAt: e.validatedAt,
      code: e.code,
    }));

  const studentRecords = store.students.filter(
    (s) => scopeUnits.has(s.unitId) && normalizeHolderKey(s.name) === key,
  );

  const planName = connectPlanLabel(member?.connectPlanId ?? summary.connectPlanId);

  const primaryHistory: PartnerClientPrimaryHistory = {
    currentPrimaryUnitId: member?.primaryUnitId ?? undefined,
    currentPrimaryUnitName:
      member?.primaryUnitName ??
      (member?.primaryUnitId ? unitName(store, member.primaryUnitId) : undefined),
    primaryChosenAt: member?.primaryChosenAt ?? undefined,
    connectSince: member?.since ?? undefined,
    connectPlanId: member?.connectPlanId ?? summary.connectPlanId,
    connectPlanName: planName,
    primaryCheckInsSinceFirst: member?.primaryCheckInsSinceFirst,
    changes: changes.filter(
      (c) => scopeUnits.has(c.toUnitId) || (c.fromUnitId != null && scopeUnits.has(c.fromUnitId)),
    ),
  };

  return {
    ...summary,
    checkIns,
    primaryHistory,
    studentRecords,
  };
}
