import {
  allocateWithdrawal,
  applyAsaasPaymentToReleases,
  computeWithdrawalBalance,
  markReleaseReversedForPayment,
  releaseDecisionFromAsaas,
  releasesDueForAsaasRefresh,
  upsertReleaseForSale,
} from './payoutReleases';
import type { ApiStore, DailyPassSaleRecord, MonthlyPayout } from './types';

function payout(sales: DailyPassSaleRecord[] = []): MonthlyPayout {
  const gross = sales.reduce((a, s) => a + s.gross, 0);
  const net = sales.reduce((a, s) => a + s.net, 0);
  return {
    monthLabel: 'dezembro de 2026',
    dailyPassGross: gross,
    dailyPassNet: net,
    connectRepasseTotal: 0,
    totalNet: net,
    status: 'open',
    connectLines: [],
    recentDailySales: sales,
  };
}

function baseStore(): ApiStore {
  return {
    networkId: 'n1',
    networkName: 'Rede',
    networks: [],
    activeUnitId: 'u1',
    units: [],
    students: [],
    payoutsByUnit: { u1: payout(), u2: payout() },
    payoutHistoryByUnit: { u1: [payout()], u2: [payout()] },
    issuedCodes: [],
    checkInLog: [],
    pendingCheckIns: [],
    connectOneTimeCheckouts: {},
    payoutReleases: [],
    withdrawalRequests: [],
  } as unknown as ApiStore;
}

function sale(id: string, gross: number, unitId = 'u1'): DailyPassSaleRecord {
  return {
    id,
    date: '2026-12-15',
    studentName: 'Paciente',
    gross,
    feePercent: 35,
    net: Math.round(gross * 65) / 100,
    unitId,
  };
}

function addSale(store: ApiStore, s: DailyPassSaleRecord, paymentId?: string) {
  const p = store.payoutsByUnit[s.unitId!]!;
  p.recentDailySales.unshift(s);
  p.dailyPassGross += s.gross;
  p.dailyPassNet += s.net;
  p.totalNet = p.dailyPassNet;
  return upsertReleaseForSale(store, {
    sale: s,
    unitId: s.unitId!,
    kind: 'health_consultation',
    connectOneTimePaymentId: paymentId,
  });
}

const now = new Date('2026-12-16T15:00:00Z');

describe('payoutReleases', () => {
  it('maps Asaas statuses to release decisions', () => {
    expect(
      releaseDecisionFromAsaas({ id: 'p', status: 'PENDING' }, now).status,
    ).toBe('pending_payment');
    expect(
      releaseDecisionFromAsaas({ id: 'p', status: 'CONFIRMED' }, now).status,
    ).toBe('pending_credit');
    expect(
      releaseDecisionFromAsaas(
        { id: 'p', status: 'RECEIVED', creditDate: '2026-12-20' },
        now,
      ),
    ).toEqual({
      status: 'available',
      availableAt: '2026-12-20',
    });
    expect(
      releaseDecisionFromAsaas({ id: 'p', status: 'REFUNDED' }, now).status,
    ).toBe('reversed');
  });

  it('only releases to withdrawal after Asaas credit (RECEIVED)', () => {
    const store = baseStore();
    addSale(store, sale('sale-hc-pay1', 110), 'pay1');
    let bal = computeWithdrawalBalance(store, ['u1']);
    expect(bal.available).toBe(0);
    expect(bal.pendingNet).toBe(71.5);

    applyAsaasPaymentToReleases(
      store,
      {
        id: 'asaas_1',
        status: 'CONFIRMED',
        externalReference: 'connect-one-time:pay1',
        estimatedCreditDate: '2027-01-15',
      },
      now,
    );
    bal = computeWithdrawalBalance(store, ['u1']);
    expect(bal.available).toBe(0);
    expect(bal.nextEstimatedCreditDate).toBe('2027-01-15');
    expect(store.payoutsByUnit.u1!.recentDailySales[0]!.settlementStatus).toBe(
      'pending_credit',
    );

    applyAsaasPaymentToReleases(
      store,
      {
        id: 'asaas_1',
        status: 'RECEIVED',
        externalReference: 'connect-one-time:pay1',
        creditDate: '2027-01-15',
      },
      now,
    );
    bal = computeWithdrawalBalance(store, ['u1']);
    expect(bal.available).toBe(71.5);
    expect(bal.releasedGross).toBe(110);
    expect(bal.releasedPlatformFee).toBe(38.5);
    expect(store.payoutsByUnit.u1!.recentDailySales[0]!.availableAt).toBe(
      '2027-01-15',
    );
  });

  it('uses the Asaas snapshot already stored on the checkout when the sale is registered later', () => {
    const store = baseStore();
    store.connectOneTimeCheckouts = {
      pay2: {
        userId: 'x',
        amount: 110,
        method: 'pix',
        status: 'paid',
        createdAt: 1,
        asaasPaymentId: 'a2',
        asaasStatus: 'RECEIVED',
        creditDate: '2026-12-16',
      },
    };
    const entry = addSale(store, sale('sale-hc-pay2', 110), 'pay2');
    expect(entry.status).toBe('available');
    expect(entry.asaasPaymentId).toBe('a2');
  });

  it('sales without Asaas link never become withdrawable', () => {
    const store = baseStore();
    addSale(store, sale('sale-123', 110));
    const bal = computeWithdrawalBalance(store, ['u1']);
    expect(bal.available).toBe(0);
    expect(bal.unlinkedCount).toBe(1);
  });

  it('refund removes from balance and from the open month totals, and is final', () => {
    const store = baseStore();
    addSale(store, sale('sale-hc-pay3', 100), 'pay3');
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'a3',
        status: 'RECEIVED',
        externalReference: 'connect-one-time:pay3',
      },
      now,
    );
    expect(computeWithdrawalBalance(store, ['u1']).available).toBe(65);
    markReleaseReversedForPayment(store, 'pay3', now);
    expect(computeWithdrawalBalance(store, ['u1']).available).toBe(0);
    expect(store.payoutsByUnit.u1!.dailyPassGross).toBe(0);
    // evento atrasado não volta a liberar nem desconta duas vezes
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'a3',
        status: 'RECEIVED',
        externalReference: 'connect-one-time:pay3',
      },
      now,
    );
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'a3',
        status: 'REFUNDED',
        externalReference: 'connect-one-time:pay3',
      },
      now,
    );
    expect(computeWithdrawalBalance(store, ['u1']).available).toBe(0);
    expect(store.payoutsByUnit.u1!.dailyPassGross).toBe(0);
  });

  it('withdrawals reserve balance per unit', () => {
    const store = baseStore();
    addSale(store, sale('sale-hc-a', 200, 'u1'), 'a');
    addSale(store, sale('sale-hc-b', 100, 'u2'), 'b');
    applyAsaasPaymentToReleases(
      store,
      { id: 'x1', status: 'RECEIVED', externalReference: 'connect-one-time:a' },
      now,
    );
    applyAsaasPaymentToReleases(
      store,
      { id: 'x2', status: 'RECEIVED', externalReference: 'connect-one-time:b' },
      now,
    );
    expect(computeWithdrawalBalance(store, ['u1', 'u2']).available).toBe(195);
    const alloc = allocateWithdrawal(store, ['u1', 'u2'], 150);
    expect(alloc).toEqual([
      { unitId: 'u1', amount: 130 },
      { unitId: 'u2', amount: 20 },
    ]);
    store.withdrawalRequests!.push({
      id: 'w1',
      createdAt: '',
      updatedAt: '',
      amount: 150,
      allocations: alloc!,
      payoutMethodId: 'pix',
      status: 'registered',
    });
    expect(computeWithdrawalBalance(store, ['u1', 'u2']).available).toBe(45);
    expect(computeWithdrawalBalance(store, ['u2']).available).toBe(45);
    expect(allocateWithdrawal(store, ['u1', 'u2'], 50)).toBeNull();
  });

  it('job picks pending entries due on the estimated credit date', () => {
    const store = baseStore();
    addSale(store, sale('sale-hc-c', 100), 'c');
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'c1',
        status: 'CONFIRMED',
        externalReference: 'connect-one-time:c',
        estimatedCreditDate: '2026-12-16',
      },
      now,
    );
    const later = new Date(now.getTime() + 31 * 60 * 1000);
    expect(
      releasesDueForAsaasRefresh(store, later, 30 * 60 * 1000).map((e) => e.id),
    ).toEqual(['sale-hc-c']);
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'c1',
        status: 'CONFIRMED',
        externalReference: 'connect-one-time:c',
        estimatedCreditDate: '2027-02-01',
      },
      later,
    );
    expect(
      releasesDueForAsaasRefresh(
        store,
        new Date(later.getTime() + 60 * 60 * 1000),
        30 * 60 * 1000,
      ),
    ).toEqual([]);
  });
});
