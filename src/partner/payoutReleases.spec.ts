import {
  allocateWithdrawal,
  applyAsaasPaymentToReleases,
  availableByUnit,
  classifyRelease,
  computeWithdrawalBalance,
  markReleaseReversedForPayment,
  releaseDecisionFromAsaas,
  releasesDueForAsaasRefresh,
  statementPayoutsFromStore,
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
    let bal = computeWithdrawalBalance(store, ['u1'], now);
    expect(bal.available).toBe(0);
    // Ainda sem previsão de recebimento: fora do saldo e do "a liberar".
    expect(bal.pendingNet).toBe(0);
    expect(bal.withoutForecastCount).toBe(1);
    expect(bal.entries).toEqual([]);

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
    bal = computeWithdrawalBalance(store, ['u1'], now);
    expect(bal.available).toBe(0);
    expect(bal.pendingNet).toBe(71.5);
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
    // Compensado, mas a data de liberação (creditDate) ainda não chegou.
    bal = computeWithdrawalBalance(store, ['u1'], now);
    expect(bal.available).toBe(0);
    expect(bal.pendingNet).toBe(71.5);
    expect(bal.entries[0]!.status).toBe('pending_credit');
    expect(bal.entries[0]!.availableAt).toBeUndefined();
    // Na data de liberação entra no saldo.
    bal = computeWithdrawalBalance(
      store,
      ['u1'],
      new Date('2027-01-15T12:00:00Z'),
    );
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
    const bal = computeWithdrawalBalance(store, ['u1'], now);
    expect(bal.available).toBe(0);
    expect(bal.unlinkedCount).toBe(1);
    expect(bal.withoutForecastCount).toBe(1);
    expect(bal.withoutForecastNet).toBe(71.5);
    expect(bal.entries).toEqual([]);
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
        creditDate: '2026-12-16',
      },
      now,
    );
    expect(computeWithdrawalBalance(store, ['u1'], now).available).toBe(65);
    markReleaseReversedForPayment(store, 'pay3', now);
    expect(computeWithdrawalBalance(store, ['u1'], now).available).toBe(0);
    expect(store.payoutsByUnit.u1!.dailyPassGross).toBe(0);
    // evento atrasado não volta a liberar nem desconta duas vezes
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'a3',
        status: 'RECEIVED',
        externalReference: 'connect-one-time:pay3',
        creditDate: '2026-12-16',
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
    expect(computeWithdrawalBalance(store, ['u1'], now).available).toBe(0);
    expect(store.payoutsByUnit.u1!.dailyPassGross).toBe(0);
  });

  it('withdrawals reserve balance per unit', () => {
    const store = baseStore();
    addSale(store, sale('sale-hc-a', 200, 'u1'), 'a');
    addSale(store, sale('sale-hc-b', 100, 'u2'), 'b');
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'x1',
        status: 'RECEIVED',
        externalReference: 'connect-one-time:a',
        creditDate: '2026-12-16',
      },
      now,
    );
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'x2',
        status: 'RECEIVED',
        externalReference: 'connect-one-time:b',
        creditDate: '2026-12-16',
      },
      now,
    );
    expect(computeWithdrawalBalance(store, ['u1', 'u2'], now).available).toBe(
      195,
    );
    const alloc = allocateWithdrawal(store, ['u1', 'u2'], 150, now);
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
    expect(computeWithdrawalBalance(store, ['u1', 'u2'], now).available).toBe(
      45,
    );
    expect(computeWithdrawalBalance(store, ['u2'], now).available).toBe(45);
    expect(allocateWithdrawal(store, ['u1', 'u2'], 50, now)).toBeNull();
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

  it('RECEIVED without creditDate never releases (no release date)', () => {
    expect(
      releaseDecisionFromAsaas({ id: 'p', status: 'RECEIVED' }, now),
    ).toEqual({ status: 'pending_credit' });
    expect(
      releaseDecisionFromAsaas(
        { id: 'p', status: 'RECEIVED_IN_CASH', paymentDate: '2026-12-10' },
        now,
      ),
    ).toEqual({ status: 'pending_credit' });

    const store = baseStore();
    addSale(store, sale('sale-hc-d', 100), 'd');
    applyAsaasPaymentToReleases(
      store,
      { id: 'd1', status: 'RECEIVED', externalReference: 'connect-one-time:d' },
      now,
    );
    let bal = computeWithdrawalBalance(store, ['u1'], now);
    expect(bal.available).toBe(0);
    expect(bal.pendingCount).toBe(0);
    expect(bal.withoutForecastCount).toBe(1);
    expect(bal.entries).toEqual([]);
    expect(allocateWithdrawal(store, ['u1'], 10, now)).toBeNull();

    // Com previsão de recebimento passa a aparecer como a compensar (ainda fora do saldo).
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'd1',
        status: 'RECEIVED',
        externalReference: 'connect-one-time:d',
        estimatedCreditDate: '2026-12-18',
      },
      now,
    );
    bal = computeWithdrawalBalance(store, ['u1'], now);
    expect(bal.available).toBe(0);
    expect(bal.pendingNet).toBe(65);
    expect(bal.nextEstimatedCreditDate).toBe('2026-12-18');
  });

  it('legacy available entries without creditDate are not withdrawable and are re-checked', () => {
    const store = baseStore();
    const entry = addSale(store, sale('sale-hc-e', 100), 'e');
    entry.status = 'available';
    entry.availableAt = '2026-12-10';
    entry.asaasPaymentId = 'e1';
    entry.creditDate = undefined;
    entry.estimatedCreditDate = undefined;
    expect(classifyRelease(entry, '2026-12-16')).toBe('no_forecast');
    expect(computeWithdrawalBalance(store, ['u1'], now).available).toBe(0);
    expect(availableByUnit(store, ['u1'], now).get('u1')).toBe(0);
    expect(
      releasesDueForAsaasRefresh(store, now, 30 * 60 * 1000).map((e) => e.id),
    ).toEqual(['sale-hc-e']);
    // Quando o Asaas informa creditDate, libera normalmente.
    applyAsaasPaymentToReleases(
      store,
      { id: 'e1', status: 'RECEIVED', creditDate: '2026-12-15' },
      now,
    );
    expect(entry.availableAt).toBe('2026-12-15');
    expect(computeWithdrawalBalance(store, ['u1'], now).available).toBe(65);
  });

  it('statement hides sales without release date or forecast and adjusts open month totals', () => {
    const store = baseStore();
    addSale(store, sale('sale-legacy', 100)); // sem cobrança vinculada
    addSale(store, sale('sale-hc-f', 110), 'f'); // aguardando pagamento, sem previsão
    addSale(store, sale('sale-hc-g', 200), 'g'); // compensada
    addSale(store, sale('sale-hc-h', 50), 'h'); // confirmada com previsão
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'g1',
        status: 'RECEIVED',
        externalReference: 'connect-one-time:g',
        creditDate: '2026-12-16',
      },
      now,
    );
    applyAsaasPaymentToReleases(
      store,
      {
        id: 'h1',
        status: 'CONFIRMED',
        externalReference: 'connect-one-time:h',
        estimatedCreditDate: '2027-01-10',
      },
      now,
    );
    const before = JSON.stringify(store.payoutsByUnit);
    const { payoutsByUnit, payoutHistoryByUnit } = statementPayoutsFromStore(
      store,
      now,
    );
    const p = payoutsByUnit.u1!;
    expect(p.recentDailySales.map((s) => s.id).sort()).toEqual([
      'sale-hc-g',
      'sale-hc-h',
    ]);
    expect(p.dailyPassGross).toBe(250);
    expect(p.dailyPassNet).toBe(162.5);
    expect(p.totalNet).toBe(162.5);
    const g = p.recentDailySales.find((s) => s.id === 'sale-hc-g')!;
    expect(g.settlementStatus).toBe('available');
    expect(g.availableAt).toBe('2026-12-16');
    const h = p.recentDailySales.find((s) => s.id === 'sale-hc-h')!;
    expect(h.settlementStatus).toBe('pending_credit');
    expect(h.estimatedCreditDate).toBe('2027-01-10');
    // store não é alterado
    expect(JSON.stringify(store.payoutsByUnit)).toBe(before);
    // meses já pagos ficam como estão
    const paid = { ...payout([sale('old', 80)]), status: 'paid' as const };
    store.payoutHistoryByUnit.u1 = [paid];
    expect(
      statementPayoutsFromStore(store, now).payoutHistoryByUnit.u1![0],
    ).toBe(paid);
    expect(payoutHistoryByUnit.u2).toBeDefined();

    const bal = computeWithdrawalBalance(store, ['u1'], now);
    expect(bal.available).toBe(130);
    expect(bal.pendingNet).toBe(32.5);
    expect(bal.withoutForecastCount).toBe(2);
    expect(bal.entries.map((e) => e.id).sort()).toEqual([
      'sale-hc-g',
      'sale-hc-h',
    ]);
  });
});
