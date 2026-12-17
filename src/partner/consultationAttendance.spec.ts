import {
  applyAsaasPaymentToReleases,
  computeWithdrawalBalance,
  markReleaseAttendanceConfirmedForPayment,
  markReleaseReversedForPayment,
  upsertReleaseForSale,
} from './payoutReleases';
import { validateCheckInCode } from './checkIn';
import {
  brazilDateTime,
  consultationCheckInPhase,
  consultationCheckInWindow,
} from './consultationCheckInWindow';
import type { ApiStore, DailyPassSaleRecord, MonthlyPayout } from './types';

function payout(): MonthlyPayout {
  return {
    monthLabel: 'dezembro de 2026',
    dailyPassGross: 0,
    dailyPassNet: 0,
    connectRepasseTotal: 0,
    totalNet: 0,
    status: 'open',
    connectLines: [],
    recentDailySales: [],
  } as unknown as MonthlyPayout;
}

function baseStore(): ApiStore {
  return {
    networkId: 'n1',
    networkName: 'Rede',
    networks: [],
    activeUnitId: 'u1',
    units: [{ id: 'u1', unitName: 'Clínica Teste', networkId: 'n1' }],
    students: [],
    payoutsByUnit: { u1: payout() },
    payoutHistoryByUnit: { u1: [payout()] },
    issuedCodes: [],
    checkInLog: [],
    pendingCheckIns: [],
    connectOneTimeCheckouts: {},
    payoutReleases: [],
    withdrawalRequests: [],
  } as unknown as ApiStore;
}

function addConsultation(store: ApiStore, id: string, gross: number, paymentId: string, requireAttendance: boolean) {
  const s: DailyPassSaleRecord = {
    id,
    date: '2026-12-16',
    studentName: 'Paciente Teste',
    gross,
    feePercent: 25,
    net: Math.round(gross * 75) / 100,
    unitId: 'u1',
  };
  const p = store.payoutsByUnit.u1!;
  p.recentDailySales.unshift(s);
  p.dailyPassGross += s.gross;
  p.dailyPassNet += s.net;
  p.totalNet = p.dailyPassNet;
  return upsertReleaseForSale(store, {
    sale: s,
    unitId: 'u1',
    kind: 'health_consultation',
    connectOneTimePaymentId: paymentId,
    requireAttendance,
  });
}

function compensate(store: ApiStore, paymentId: string, asaasId: string, now: Date) {
  const entry = store.payoutReleases!.find((e) => e.connectOneTimePaymentId === paymentId)!;
  entry.asaasPaymentId = asaasId;
  applyAsaasPaymentToReleases(
    store,
    { id: asaasId, status: 'RECEIVED', creditDate: '2026-12-16', estimatedCreditDate: '2026-12-16' } as never,
    now,
  );
}

const now = new Date('2026-12-16T20:00:00Z');

describe('janela de check-in da consulta (QR)', () => {
  const start = new Date('2026-12-16T18:00:00Z'); // 15:00 BRT
  const end = new Date('2026-12-16T19:00:00Z'); // 16:00 BRT

  it('abre 1 h antes do início e fecha 1 h após o fim (bordas inclusivas)', () => {
    const w = consultationCheckInWindow(start, end);
    expect(w.opensAt.toISOString()).toBe('2026-12-16T17:00:00.000Z');
    expect(w.closesAt.toISOString()).toBe('2026-12-16T20:00:00.000Z');
    expect(consultationCheckInPhase(start, end, new Date('2026-12-16T16:59:59Z'))).toBe('before');
    expect(consultationCheckInPhase(start, end, new Date('2026-12-16T17:00:00Z'))).toBe('open');
    expect(consultationCheckInPhase(start, end, new Date('2026-12-16T18:30:00Z'))).toBe('open');
    expect(consultationCheckInPhase(start, end, new Date('2026-12-16T20:00:00Z'))).toBe('open');
    expect(consultationCheckInPhase(start, end, new Date('2026-12-16T20:00:01Z'))).toBe('closed');
  });

  it('converte data/hora de Brasília', () => {
    expect(brazilDateTime('2026-12-16', '15:00')?.toISOString()).toBe('2026-12-16T18:00:00.000Z');
    expect(brazilDateTime('2026-12-16', '9:05:00')?.toISOString()).toBe('2026-12-16T12:05:00.000Z');
    expect(brazilDateTime('16/12/2026', '15:00')).toBeNull();
  });

  it('recepção: código CONS- vale só dentro da janela, inclusive depois do fim do horário', () => {
    const store = baseStore();
    store.issuedCodes.push({
      code: 'CONS-ABC-U1',
      type: 'daily_pass',
      unitId: 'u1',
      holderName: 'Paciente Teste',
      validUntil: '2026-12-16T19:00:00.000Z',
      validWindowStart: '15:00',
      validWindowEnd: '16:00',
      occurrenceDate: '2026-12-16',
      appointmentId: 'appt-1',
    });
    const at = (iso: string) => {
      jest.useFakeTimers().setSystemTime(new Date(iso));
      try {
        return validateCheckInCode(store, 'u1', 'cons-abc-u1');
      } finally {
        jest.useRealTimers();
      }
    };
    expect(at('2026-12-16T16:30:00Z').ok).toBe(false);
    const early = at('2026-12-16T16:30:00Z');
    expect(early.ok === false && early.message).toMatch(/ainda não liberado/);
    expect(at('2026-12-16T17:10:00Z').ok).toBe(true);
    expect(at('2026-12-16T19:30:00Z').ok).toBe(true); // após o fim, antes de fechar a janela
    const late = at('2026-12-16T20:05:00Z');
    expect(late.ok).toBe(false);
    expect(late.ok === false && late.message).toMatch(/encerrado/);
  });
});

describe('saldo de saque da consulta x atendimento', () => {
  it('consulta compensada não entra no saldo antes do check-in', () => {
    const store = baseStore();
    addConsultation(store, 'sale-hc-p1', 110, 'p1', true);
    compensate(store, 'p1', 'pay_1', now);
    const bal = computeWithdrawalBalance(store, ['u1'], now);
    expect(bal.available).toBe(0);
    expect(bal.pendingCount).toBe(1);
    expect(bal.entries.map((e) => e.id)).toEqual(['sale-hc-p1']);
  });

  it('check-in confirmado libera o valor compensado (idempotente)', () => {
    const store = baseStore();
    addConsultation(store, 'sale-hc-p1', 110, 'p1', true);
    compensate(store, 'p1', 'pay_1', now);
    expect(markReleaseAttendanceConfirmedForPayment(store, 'p1', now)).toBe(true);
    expect(markReleaseAttendanceConfirmedForPayment(store, 'p1', now)).toBe(false);
    expect(computeWithdrawalBalance(store, ['u1'], now).available).toBe(82.5);
  });

  it('check-in sem compensação continua fora do saldo', () => {
    const store = baseStore();
    addConsultation(store, 'sale-hc-p1', 110, 'p1', true);
    markReleaseAttendanceConfirmedForPayment(store, 'p1', now);
    expect(computeWithdrawalBalance(store, ['u1'], now).available).toBe(0);
  });

  it('estorno (sem check-in) tira a venda do saldo e do total do mês; não volta com check-in tardio', () => {
    const store = baseStore();
    addConsultation(store, 'sale-hc-p1', 110, 'p1', true);
    addConsultation(store, 'sale-hc-p2', 200, 'p2', true);
    compensate(store, 'p1', 'pay_1', now);
    compensate(store, 'p2', 'pay_2', now);
    markReleaseAttendanceConfirmedForPayment(store, 'p2', now);
    expect(markReleaseReversedForPayment(store, 'p1', now)).toBe(true);
    expect(markReleaseReversedForPayment(store, 'p1', now)).toBe(false);
    expect(markReleaseAttendanceConfirmedForPayment(store, 'p1', now)).toBe(false);
    const bal = computeWithdrawalBalance(store, ['u1'], now);
    expect(bal.available).toBe(150);
    expect(bal.reversedNet).toBe(82.5);
    expect(store.payoutsByUnit.u1!.dailyPassGross).toBe(200);
    // Webhook atrasado do Asaas não reabre a venda estornada.
    compensate(store, 'p1', 'pay_1', now);
    expect(computeWithdrawalBalance(store, ['u1'], now).available).toBe(150);
  });

  it('vendas legadas (sem exigência de atendimento) mantêm a regra anterior', () => {
    const store = baseStore();
    addConsultation(store, 'sale-hc-old', 110, 'old', false);
    compensate(store, 'old', 'pay_old', now);
    expect(computeWithdrawalBalance(store, ['u1'], now).available).toBe(82.5);
  });
});

