import {
  anonymizeUserInStoreDraft,
  anonymizedEmailForUser,
  anonymizedHolderLabel,
  buildAnonymizedUserPatch,
  connectSubscriptionIdsForUser,
  DELETED_USER_NAME,
} from './member-account-deletion';
import { createEmptyStore } from '../partner/store-normalize';
import type { ApiStore, ConnectMemberRecord } from '../partner/types';

const USER_ID = '0f1e2d3c-4b5a-6978-8877-665544332211';
const OTHER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function member(partial: Partial<ConnectMemberRecord>): ConnectMemberRecord {
  return {
    holderKey: 'maria silva',
    holderName: 'Maria Silva',
    connectPlanId: 'connect-start',
    active: true,
    since: '2026-01-01T00:00:00.000Z',
    primaryUnitId: 'unit-1',
    primaryUnitName: 'Academia 1',
    primaryChosenAt: null,
    primaryFirstCheckInAt: null,
    primaryCheckInsSinceFirst: 3,
    ...partial,
  } as ConnectMemberRecord;
}

function buildStore(): ApiStore {
  const store = createEmptyStore();
  store.connectMembers = [
    member({
      userId: USER_ID,
      holderCpf: '12345678901',
      holderEmail: 'maria@example.com',
      holderPhone: '11999998888',
      cardLastFour: '4242',
      asaasCustomerId: 'cus_1',
      asaasSubscriptionId: 'sub_123',
      savedPaymentMethods: [
        {
          id: 'card-1',
          brand: 'visa',
          lastFour: '4242',
          holderName: 'MARIA SILVA',
          expiryMonth: '12',
          expiryYear: '2030',
          isDefault: true,
          addedAt: '2026-01-01',
          asaasToken: 'tok_secret',
          addedByUserId: USER_ID,
        },
      ],
      financePartnerShare: {
        grossValue: 100,
        netValue: 95,
        gatewayFee: 5,
        estimatedCreditDate: null,
        asaasPaymentId: 'pay_1',
        holderKey: 'maria silva',
      },
    }),
    // Homônimo de outro usuário: NUNCA pode ser afetado.
    member({ holderKey: 'joao souza', holderName: 'João Souza', userId: OTHER_ID, holderCpf: '98765432100' }),
  ];
  store.students = [
    { id: 's1', userId: USER_ID, unitId: 'unit-1', name: 'Maria Silva', email: 'maria@example.com', cpf: '12345678901', channel: 'connect_primary', checkInsThisMonth: 2, lastVisit: '2026-12-01', dailyPassesThisMonth: 0 },
    { id: 's2', userId: USER_ID, unitId: 'unit-2', name: 'Maria Silva', email: 'maria@example.com', cpf: '12345678901', channel: 'daily_pass', checkInsThisMonth: 1, lastVisit: '2026-12-02', dailyPassesThisMonth: 1 },
    { id: 's3', unitId: 'unit-2', name: 'Maria Silva', email: 'outra@example.com', channel: 'daily_pass', checkInsThisMonth: 1, lastVisit: '2026-12-02', dailyPassesThisMonth: 1 },
  ];
  store.checkInLog = [
    { id: 'c1', unitId: 'unit-1', code: 'ABC', type: 'connect_member', holderName: 'Maria Silva', validatedAt: '2026-12-01T10:00:00Z' },
  ];
  store.connectOneTimeCheckouts = {
    pay_1: { userId: USER_ID, amount: 30, method: 'pix', status: 'consumed', createdAt: 1 },
  };
  store.payoutsByUnit = { 'unit-1': { month: '2026-12' } as never };
  store.payoutHistoryByUnit = { 'unit-1': [{ month: '2026-11' } as never] };
  store.payoutReleases = [{ id: 'r1', holderName: 'Maria Silva' } as never];
  store.primaryGymChanges = [
    { id: 'g1', holderKey: 'maria silva', fromUnitId: null, fromUnitName: null, toUnitId: 'unit-1', toUnitName: 'A1', changedAt: '2026-01-01' },
  ];
  return store;
}

describe('member account deletion · helpers', () => {
  it('monta patch anonimizado mantendo o id fora do patch', () => {
    const now = new Date('2026-12-17T03:00:00Z');
    const patch = buildAnonymizedUserPatch(USER_ID, now);
    expect(patch).toEqual({
      deletedAt: now,
      active: false,
      name: DELETED_USER_NAME,
      email: 'deleted+' + USER_ID + '@anon.invalid',
      cpf: null,
      mobilePhone: null,
      passwordHash: null,
      avatarUrl: null,
      avatarStoragePath: null,
      avatarColor: null,
    });
    expect(patch).not.toHaveProperty('id');
    expect(anonymizedEmailForUser(USER_ID)).toBe('deleted+' + USER_ID + '@anon.invalid');
    expect(anonymizedHolderLabel(USER_ID)).toBe('Usuário excluído #0f1e2d3c');
  });

  it('localiza assinaturas apenas por userId', () => {
    const store = buildStore();
    store.connectMembers!.push(member({ holderKey: 'maria silva 2', holderName: 'Maria Silva', asaasSubscriptionId: 'sub_homonimo' }));
    expect(connectSubscriptionIdsForUser(store, USER_ID)).toEqual(['sub_123']);
  });
});

describe('anonymizeUserInStoreDraft', () => {
  it('anonimiza o titular e preserva registros financeiros e de check-in', () => {
    const store = buildStore();
    const before = structuredClone(store);
    const result = anonymizeUserInStoreDraft(store, USER_ID);

    expect(result.changed).toBe(true);
    const m = store.connectMembers!.find((x) => x.userId === USER_ID)!;
    expect(m.holderName).toBe('Usuário excluído #0f1e2d3c');
    expect(m.holderKey).toBe('usuário excluído #0f1e2d3c');
    expect(m.holderCpf).toBeUndefined();
    expect(m.holderEmail).toBeUndefined();
    expect(m.holderPhone).toBeUndefined();
    expect(m.cardLastFour).toBeUndefined();
    expect(m.savedPaymentMethods).toEqual([]);
    expect(JSON.stringify(store)).not.toContain('tok_secret');
    expect(m.active).toBe(false);
    expect(m.asaasSubscriptionId).toBe('sub_123');
    expect(m.financePartnerShare?.holderKey).toBe(m.holderKey);
    expect(result.holderKeyChanges).toEqual([{ from: 'maria silva', to: m.holderKey }]);
    expect(store.primaryGymChanges![0].holderKey).toBe(m.holderKey);

    // Preservados integralmente.
    expect(store.checkInLog).toEqual(before.checkInLog);
    expect(store.connectOneTimeCheckouts).toEqual(before.connectOneTimeCheckouts);
    expect(store.payoutsByUnit).toEqual(before.payoutsByUnit);
    expect(store.payoutHistoryByUnit).toEqual(before.payoutHistoryByUnit);
    expect(store.payoutReleases).toEqual(before.payoutReleases);
  });

  it('não altera homônimos nem alunos sem userId', () => {
    const store = buildStore();
    anonymizeUserInStoreDraft(store, USER_ID);
    const other = store.connectMembers!.find((x) => x.userId === OTHER_ID)!;
    expect(other.holderName).toBe('João Souza');
    expect(other.holderCpf).toBe('98765432100');
    expect(other.active).toBe(true);

    expect(store.students.find((s) => s.id === 's1')).toBeUndefined();
    const daily = store.students.find((s) => s.id === 's2')!;
    expect(daily.name).toBe('Usuário excluído #0f1e2d3c');
    expect(daily.email).toBe('');
    expect(daily.cpf).toBeUndefined();
    const homonym = store.students.find((s) => s.id === 's3')!;
    expect(homonym.name).toBe('Maria Silva');
    expect(homonym.email).toBe('outra@example.com');
  });

  it('mantém a holderKey se outro titular compartilha a mesma chave', () => {
    const store = buildStore();
    store.connectMembers!.push(member({ holderKey: 'maria silva', userId: OTHER_ID }));
    const result = anonymizeUserInStoreDraft(store, USER_ID);
    expect(result.holderKeyChanges).toEqual([]);
    const m = store.connectMembers!.find((x) => x.userId === USER_ID)!;
    expect(m.holderKey).toBe('maria silva');
    expect(m.holderName).toBe('Usuário excluído #0f1e2d3c');
  });

  it('é no-op para usuário sem registros', () => {
    const store = buildStore();
    const before = structuredClone(store);
    const result = anonymizeUserInStoreDraft(store, 'ffffffff-0000-0000-0000-000000000000');
    expect(result.changed).toBe(false);
    expect(store).toEqual(before);
  });
});
