import { normalizeHolderKey } from './checkIn';
import { recomputeConnectPayouts } from './connectPayout';
import { loadStore, updateStore } from './store';
import type { ApiStore } from './types';
import { normalizeCpf } from '../users/person.utils';

export function purgeHolderFromStoreDraft(store: ApiStore, holderKey: string): boolean {
  if (!holderKey) return false;

  let changed = false;
  const matchesHolderName = (name: string) => normalizeHolderKey(name) === holderKey;

  const membersBefore = (store.connectMembers ?? []).length;
  store.connectMembers = (store.connectMembers ?? []).filter((member) => member.holderKey !== holderKey);
  if ((store.connectMembers ?? []).length !== membersBefore) changed = true;

  const studentsBefore = store.students.length;
  store.students = store.students.filter((student) => !matchesHolderName(student.name));
  if (store.students.length !== studentsBefore) changed = true;

  const checkInsBefore = store.checkInLog.length;
  store.checkInLog = store.checkInLog.filter((entry) => !matchesHolderName(entry.holderName));
  if (store.checkInLog.length !== checkInsBefore) changed = true;

  const pendingBefore = store.pendingCheckIns.length;
  store.pendingCheckIns = store.pendingCheckIns.filter((entry) => !matchesHolderName(entry.holderName));
  if (store.pendingCheckIns.length !== pendingBefore) changed = true;

  const codesBefore = store.issuedCodes.length;
  store.issuedCodes = store.issuedCodes.filter((entry) => !matchesHolderName(entry.holderName));
  if (store.issuedCodes.length !== codesBefore) changed = true;

  const reservationsBefore = (store.modalityReservations ?? []).length;
  store.modalityReservations = (store.modalityReservations ?? []).filter(
    (entry) => !matchesHolderName(entry.holderName),
  );
  if ((store.modalityReservations ?? []).length !== reservationsBefore) changed = true;

  const changesBefore = (store.primaryGymChanges ?? []).length;
  store.primaryGymChanges = (store.primaryGymChanges ?? []).filter(
    (entry) => entry.holderKey !== holderKey,
  );
  if ((store.primaryGymChanges ?? []).length !== changesBefore) changed = true;

  if (changed) {
    recomputeConnectPayouts(store);
  }

  return changed;
}

export function purgeHolderFromPartnerStore(holderName: string): boolean {
  const holderKey = normalizeHolderKey(holderName);
  if (!holderKey) return false;

  let changed = false;
  updateStore((store) => {
    changed = purgeHolderFromStoreDraft(store, holderKey);
  });
  return changed;
}

/** Remove rastros Movly app (connect, check-ins, diárias) para todas as chaves do titular. */
export function purgeConnectDataForUserIdentity(input: {
  name?: string | null;
  email?: string | null;
  cpf?: string | null;
}): boolean {
  const keys = new Set<string>();
  const nameKey = normalizeHolderKey(input.name?.trim() ?? '');
  if (nameKey) keys.add(nameKey);

  const email = input.email?.trim().toLowerCase() ?? '';
  const cpf = input.cpf ? normalizeCpf(input.cpf) : '';

  const store = loadStore();
  for (const member of store.connectMembers ?? []) {
    if (email && member.holderEmail?.trim().toLowerCase() === email) {
      keys.add(member.holderKey);
    }
    if (cpf && member.holderCpf && normalizeCpf(member.holderCpf) === cpf) {
      keys.add(member.holderKey);
    }
  }

  if (!keys.size) return false;

  let changed = false;
  updateStore((draft) => {
    for (const key of keys) {
      if (purgeHolderFromStoreDraft(draft, key)) changed = true;
    }
  });
  return changed;
}
