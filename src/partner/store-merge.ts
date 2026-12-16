import type {
  CheckInLogEntry,
  ConnectOneTimeCheckoutRecord,
  PayoutReleaseEntry,
  WithdrawalRequestRecord,
} from './types';
import type { PendingCheckInRequest } from './pendingCheckIn';
import type { ApiStore } from './types';

function mergeConnectOneTimeCheckouts(
  left: Record<string, ConnectOneTimeCheckoutRecord> | undefined,
  right: Record<string, ConnectOneTimeCheckoutRecord> | undefined,
): Record<string, ConnectOneTimeCheckoutRecord> {
  const out: Record<string, ConnectOneTimeCheckoutRecord> = { ...(left ?? {}) };
  for (const [id, row] of Object.entries(right ?? {})) {
    if (!id || !row) continue;
    const prev = out[id];
    if (!prev || (row.createdAt ?? 0) >= (prev.createdAt ?? 0)) {
      out[id] = row;
    }
  }
  return out;
}

function mergeById<T extends { id: string }>(
  left: T[],
  right: T[],
  tieBreak: (a: T, b: T) => T,
): T[] {
  const map = new Map<string, T>();
  for (const item of left) {
    if (item.id) map.set(item.id, item);
  }
  for (const item of right) {
    if (!item.id) continue;
    const prev = map.get(item.id);
    map.set(item.id, prev ? tieBreak(prev, item) : item);
  }
  return [...map.values()];
}

function mergeCheckInLogs(left: CheckInLogEntry[], right: CheckInLogEntry[]): CheckInLogEntry[] {
  return mergeById(left, right, (a, b) =>
    String(a.validatedAt ?? '').localeCompare(String(b.validatedAt ?? '')) >= 0 ? a : b,
  );
}

function mergePendingCheckIns(
  left: PendingCheckInRequest[],
  right: PendingCheckInRequest[],
): PendingCheckInRequest[] {
  return mergeById(left, right, (a, b) =>
    String(a.requestedAt ?? '').localeCompare(String(b.requestedAt ?? '')) >= 0 ? a : b,
  );
}

function newerByUpdatedAt<T extends { updatedAt?: string }>(a: T, b: T): T {
  return String(a.updatedAt ?? '').localeCompare(String(b.updatedAt ?? '')) > 0 ? a : b;
}

function mergePayoutReleases(
  left: PayoutReleaseEntry[] | undefined,
  right: PayoutReleaseEntry[] | undefined,
): PayoutReleaseEntry[] {
  return mergeById(left ?? [], right ?? [], newerByUpdatedAt);
}

function mergeWithdrawalRequests(
  left: WithdrawalRequestRecord[] | undefined,
  right: WithdrawalRequestRecord[] | undefined,
): WithdrawalRequestRecord[] {
  return mergeById(left ?? [], right ?? [], newerByUpdatedAt);
}

/**
 * Une `checkInLog` e `pendingCheckIns` do snapshot em disco com o em memória,
 * para não perder entradas quando há corridas de boot ou instâncias concorrentes.
 */
export function mergeStoreOperationalData(base: ApiStore, incoming: ApiStore): ApiStore {
  return {
    ...incoming,
    checkInLog: mergeCheckInLogs(base.checkInLog ?? [], incoming.checkInLog ?? []),
    pendingCheckIns: mergePendingCheckIns(base.pendingCheckIns ?? [], incoming.pendingCheckIns ?? []),
    connectOneTimeCheckouts: mergeConnectOneTimeCheckouts(
      base.connectOneTimeCheckouts,
      incoming.connectOneTimeCheckouts,
    ),
    payoutReleases: mergePayoutReleases(base.payoutReleases, incoming.payoutReleases),
    withdrawalRequests: mergeWithdrawalRequests(base.withdrawalRequests, incoming.withdrawalRequests),
  };
}