import {
  backfillHealthConsultationSaleDetails,
  paymentIdFromHealthSaleId,
  type HealthConsultationSaleLookupRow,
} from './backfillHealthConsultationSaleDetails';
import { createEmptyStore } from './store-normalize';
import type { ApiStore, DailyPassSaleRecord, MonthlyPayout } from './types';

function basePayout(sales: DailyPassSaleRecord[]): MonthlyPayout {
  return {
    monthLabel: 'dezembro/2025',
    status: 'open',
    dailyPassGross: sales.reduce((a, s) => a + s.gross, 0),
    dailyPassNet: sales.reduce((a, s) => a + s.net, 0),
    connectRepasseTotal: 0,
    totalNet: sales.reduce((a, s) => a + s.net, 0),
    connectLines: [],
    recentDailySales: sales,
  };
}

function healthStore(): ApiStore {
  const store = createEmptyStore();
  store.networkId = 'net_h';
  store.networks = [{ id: 'net_h', name: 'Clínica', movlyVertical: 'health' }];
  store.units = [
    {
      id: 'u1',
      networkId: 'net_h',
      unitName: 'Unidade',
      modalities: [],
      dailyPassPrice: 120,
      dailyPassModalities: [],
      planSpecs: [],
      autoApproveCheckIn: true,
    } as ApiStore['units'][number],
  ];
  const sale: DailyPassSaleRecord = {
    id: 'sale-hc-pay-abc',
    date: '2025-12-10',
    studentName: 'Maria Silva',
    gross: 150,
    feePercent: 10,
    net: 135,
    unitId: 'u1',
  };
  store.payoutsByUnit = { u1: basePayout([sale]) };
  store.payoutHistoryByUnit = { u1: [basePayout([sale])] };
  store.checkInLog = [
    {
      id: 'ci-hc-pay-abc',
      unitId: 'u1',
      code: 'HC-PAY-ABC',
      type: 'daily_pass',
      holderName: 'Maria Silva',
      validatedAt: '2025-12-10T15:00:00.000Z',
      receptionNote: 'health_consultation',
    },
  ];
  return store;
}

const lookupRow: HealthConsultationSaleLookupRow = {
  paymentId: 'pay-abc',
  unitId: 'u1',
  holderName: 'Maria Silva',
  pricePaid: 150,
  occurrenceDate: '2025-12-10',
  appointmentStartAt: '2025-12-10T17:00:00.000Z',
  appointmentEndAt: '2025-12-10T18:00:00.000Z',
  professionalName: 'Dr. João',
  specialty: 'Nutrição',
};

describe('backfillHealthConsultationSaleDetails', () => {
  it('extrai payment id de sale-hc-*', () => {
    expect(paymentIdFromHealthSaleId('sale-hc-pay-abc')).toBe('pay-abc');
    expect(paymentIdFromHealthSaleId('sale-123')).toBeNull();
  });

  it('enriquece venda saúde existente sem alterar totais', () => {
    const store = healthStore();
    const grossBefore = store.payoutsByUnit.u1!.dailyPassGross;

    const result = backfillHealthConsultationSaleDetails(store, [lookupRow]);
    const sale = store.payoutsByUnit.u1!.recentDailySales[0]!;

    expect(result.enriched).toBe(1);
    expect(sale.appointmentStartAt).toBe(lookupRow.appointmentStartAt);
    expect(sale.professionalName).toBe('Dr. João');
    expect(sale.specialty).toBe('Nutrição');
    expect(store.payoutsByUnit.u1!.dailyPassGross).toBe(grossBefore);

    const again = backfillHealthConsultationSaleDetails(store, [lookupRow]);
    expect(again.enriched).toBe(0);
  });

  it('enriquece venda legada sale-* sem unitId no registro (só pela lista do repasse)', () => {
    const store = healthStore();
    const legacySale: DailyPassSaleRecord = {
      id: 'sale-1700000000000',
      date: '2025-12-10',
      studentName: 'Maria Silva',
      gross: 150,
      feePercent: 10,
      net: 135,
    };
    store.payoutsByUnit = { u1: basePayout([legacySale]) };
    store.payoutHistoryByUnit = { u1: [basePayout([legacySale])] };
    store.checkInLog = [];

    const result = backfillHealthConsultationSaleDetails(store, [lookupRow]);
    const sale = store.payoutsByUnit.u1!.recentDailySales[0]!;

    expect(result.enriched).toBe(1);
    expect(sale.appointmentStartAt).toBe(lookupRow.appointmentStartAt);
    expect(sale.professionalName).toBe('Dr. João');
    expect(sale.unitId).toBe('u1');
  });

  it('não enriquece diária fitness sem sale-hc', () => {
    const store = createEmptyStore();
    store.networkId = 'net_f';
    store.networks = [{ id: 'net_f', name: 'Academia', movlyVertical: 'fitness' }];
    store.units = [
      {
        id: 'g1',
        networkId: 'net_f',
        unitName: 'Gym',
        modalities: ['Musculação'],
        dailyPassPrice: 39.9,
        dailyPassModalities: ['Musculação'],
        planSpecs: [],
        autoApproveCheckIn: true,
      } as ApiStore['units'][number],
    ];
    const sale: DailyPassSaleRecord = {
      id: 'sale-999',
      date: '2025-12-10',
      studentName: 'Visitante',
      gross: 39.9,
      feePercent: 10,
      net: 35.91,
      unitId: 'g1',
    };
    store.payoutsByUnit = { g1: basePayout([sale]) };

    const result = backfillHealthConsultationSaleDetails(store, [lookupRow]);
    expect(result.enriched).toBe(0);
    expect(store.payoutsByUnit.g1!.recentDailySales[0]!.appointmentStartAt).toBeUndefined();
  });
});