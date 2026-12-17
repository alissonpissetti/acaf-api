import { normalizeHolderKey } from '../partner/checkIn';
import type { ApiStore, ConnectMemberRecord } from '../partner/types';

/** Nome gravado em `acaf_users.name` após a exclusão da conta pelo titular. */
export const DELETED_USER_NAME = 'Usuário excluído';

/** Prazo de guarda (anos) dos registros financeiros/operacionais anonimizados. */
export const DELETED_ACCOUNT_RETENTION_YEARS = 5;

/** E-mail técnico único (mantém a constraint UNIQUE de `acaf_users.email`). */
export function anonymizedEmailForUser(userId: string): string {
  return 'deleted+' + userId + '@anon.invalid';
}

/** Rótulo exibido em portais (parceiro, financeiro, suporte) no lugar do nome do titular. */
export function anonymizedHolderLabel(userId: string): string {
  return DELETED_USER_NAME + ' #' + userId.slice(0, 8);
}

export function isDeletedAccount(user: { deletedAt?: Date | string | null } | null | undefined): boolean {
  return Boolean(user?.deletedAt);
}

/** Patch aplicado em `acaf_users` (o `id` é mantido para integridade referencial). */
export function buildAnonymizedUserPatch(userId: string, now: Date) {
  return {
    deletedAt: now,
    active: false,
    name: DELETED_USER_NAME,
    email: anonymizedEmailForUser(userId),
    cpf: null,
    mobilePhone: null,
    passwordHash: null,
    avatarUrl: null,
    avatarStoragePath: null,
    avatarColor: null,
  };
}

/** Assinaturas Asaas vinculadas ao usuário (busca só por `userId`, nunca por nome). */
export function connectSubscriptionIdsForUser(store: ApiStore, userId: string): string[] {
  const ids = new Set<string>();
  for (const member of store.connectMembers ?? []) {
    if (member.userId !== userId) continue;
    const id = member.asaasSubscriptionId?.trim();
    if (id) ids.add(id);
  }
  return [...ids];
}

export type StoreAnonymizationResult = {
  changed: boolean;
  /** holderKey antigo → novo (para alinhar `connect_holder_key` em transações e recebíveis). */
  holderKeyChanges: Array<{ from: string; to: string }>;
};

/**
 * Anonimiza o titular no store do parceiro (acaf_partner_store) localizando-o só por `userId`
 * (nunca por nome, para não atingir homônimos).
 *
 * Preserva integralmente: checkInLog, connectOneTimeCheckouts, payoutsByUnit,
 * payoutHistoryByUnit e payoutReleases (registros fiscais/contábeis e de repasse).
 */
export function anonymizeUserInStoreDraft(store: ApiStore, userId: string): StoreAnonymizationResult {
  const label = anonymizedHolderLabel(userId);
  const newKey = normalizeHolderKey(label);
  const holderKeyChanges: Array<{ from: string; to: string }> = [];
  let changed = false;

  const members: ConnectMemberRecord[] = store.connectMembers ?? [];
  for (const member of members) {
    if (member.userId !== userId) continue;
    const oldKey = member.holderKey;
    member.holderName = label;
    if (oldKey !== newKey) {
      // Só renomeia a chave se nenhum outro titular a usa (evita afetar homônimos).
      const shared = members.some((m) => m !== member && m.holderKey === oldKey);
      if (!shared) {
        member.holderKey = newKey;
        holderKeyChanges.push({ from: oldKey, to: newKey });
      }
    }
    delete member.holderCpf;
    delete member.holderEmail;
    delete member.holderPhone;
    delete member.cardLastFour;
    member.savedPaymentMethods = [];
    // Assinatura recorrente é cancelada na exclusão: titular deixa de contar como ativo.
    member.active = false;
    if (member.financePartnerShare && member.financePartnerShare.holderKey === oldKey) {
      member.financePartnerShare = { ...member.financePartnerShare, holderKey: member.holderKey };
    }
    changed = true;
  }

  for (const change of holderKeyChanges) {
    for (const entry of store.primaryGymChanges ?? []) {
      if (entry.holderKey === change.from) {
        entry.holderKey = change.to;
      }
    }
  }

  // Alunos vinculados explicitamente ao userId (lista operacional do portal do parceiro).
  const studentsBefore = store.students.length;
  store.students = store.students.filter(
    (student) => !(student.userId === userId && student.channel === 'connect_primary'),
  );
  if (store.students.length !== studentsBefore) changed = true;
  for (const student of store.students) {
    if (student.userId !== userId) continue;
    student.name = label;
    student.email = '';
    delete student.cpf;
    changed = true;
  }

  // Cartões cadastrados por este usuário em registros de outros titulares.
  for (const member of members) {
    const cards = member.savedPaymentMethods ?? [];
    const kept = cards.filter((card) => card.addedByUserId !== userId);
    if (kept.length !== cards.length) {
      member.savedPaymentMethods = kept;
      changed = true;
    }
  }

  return { changed, holderKeyChanges };
}
