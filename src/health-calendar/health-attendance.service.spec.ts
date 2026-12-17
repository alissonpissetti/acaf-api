import { BadRequestException } from '@nestjs/common';
import type { HealthAppointment } from './health-appointment.entity';

const issuedCodes: Record<string, unknown>[] = [];
jest.mock('../partner/store', () => ({
  loadStore: () => ({ issuedCodes }),
}));

import {
  HealthAttendanceService,
  NO_SHOW_REFUND_DESCRIPTION,
  consultationCodeMatchesAppointment,
} from './health-attendance.service';

type Op = { _type?: string; type?: string; _value?: unknown; value?: unknown; child?: Op };
function opType(o: Op) {
  return o._type ?? o.type;
}
function opValue(o: Op) {
  return o._value ?? o.value;
}
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, cond]) => {
    const v = row[k];
    if (cond && typeof cond === 'object' && !(cond instanceof Date) && opType(cond as Op)) {
      const o = cond as Op;
      const t = opType(o);
      const val = opValue(o);
      if (t === 'lessThanOrEqual') return (v as Date).getTime() <= (val as Date).getTime();
      if (t === 'moreThanOrEqual') return (v as Date).getTime() >= (val as Date).getTime();
      if (t === 'not') {
        const inner = val as Op;
        if (inner && opType(inner) === 'isNull') return v != null;
        return v !== val;
      }
      if (t === 'isNull') return v == null;
      throw new Error('op não suportado no mock: ' + t);
    }
    return v === cond;
  });
}

class MemRepo {
  rows: HealthAppointment[] = [];
  async findOne({ where }: { where: Record<string, unknown> }) {
    const r = this.rows.find((x) => matches(x as never, where));
    return r ? ({ ...r } as HealthAppointment) : null;
  }
  async find({ where }: { where: Record<string, unknown> }) {
    return this.rows.filter((x) => matches(x as never, where)).map((r) => ({ ...r }) as HealthAppointment);
  }
  async update(where: Record<string, unknown>, patch: Partial<HealthAppointment>) {
    let affected = 0;
    for (const r of this.rows) {
      if (matches(r as never, where)) {
        Object.assign(r, patch);
        affected += 1;
      }
    }
    return { affected };
  }
}

function appt(over: Partial<HealthAppointment> = {}): HealthAppointment {
  return {
    id: 'appt-1',
    unitId: 'u1',
    networkId: 'n1',
    professionalUserId: 'pro-1',
    startAt: new Date('2026-12-17T18:00:00Z'), // 15:00 BRT
    endAt: new Date('2026-12-17T19:00:00Z'),
    specialty: 'Fisioterapia',
    patientName: 'Paciente Teste DEV-5',
    patientPhone: null,
    patientUserId: 'patient-1',
    patientEmail: null,
    patientCpf: null,
    notes: null,
    status: 'confirmed',
    createdByUserId: 'patient-1',
    createdByRole: 'patient_app',
    googleEventId: null,
    googleCalendarId: null,
    connectOneTimePaymentId: 'pay-1',
    createdAt: new Date('2026-12-17T10:00:00Z'),
    updatedAt: new Date('2026-12-17T10:00:00Z'),
    ...over,
  } as HealthAppointment;
}

function setup(opts: { refund?: () => Promise<{ ok: true } | { ok: false; message: string }> } = {}) {
  const repo = new MemRepo();
  const refundHealthBookingPayment = jest.fn(opts.refund ?? (async () => ({ ok: true as const })));
  const markReversed = jest.fn();
  const markAttendanceConfirmed = jest.fn();
  const cancelAppointment = jest.fn(async (_actor: string, id: string) => {
    const r = repo.rows.find((x) => x.id === id)!;
    r.status = 'cancelled';
    return { ok: true };
  });
  const config = { get: (_k: string, d?: string) => d };
  const svc = new HealthAttendanceService(
    repo as never,
    { cancelAppointment } as never,
    { refundHealthBookingPayment } as never,
    { markReversed, markAttendanceConfirmed } as never,
    config as never,
  );
  return { repo, svc, refundHealthBookingPayment, markReversed, markAttendanceConfirmed, cancelAppointment };
}

const CODE = 'CONS-XYZ-U1';
beforeEach(() => {
  issuedCodes.length = 0;
  issuedCodes.push({
    code: CODE,
    type: 'daily_pass',
    unitId: 'u1',
    holderName: 'Paciente Teste DEV-5',
    validUntil: '2026-12-17T19:00:00.000Z',
    validWindowStart: '15:00',
    validWindowEnd: '16:00',
    occurrenceDate: '2026-12-17',
    appointmentId: 'appt-1',
  });
});

describe('HealthAttendanceService · confirmação pelo QR', () => {
  it('confirma dentro da janela e libera a venda para o saldo', async () => {
    const { repo, svc, markAttendanceConfirmed } = setup();
    repo.rows.push(appt());
    const r = await svc.confirmByProfessional(['u1'], 'appt-1', 'cons-xyz-u1', new Date('2026-12-17T17:15:00Z'));
    expect(r.alreadyConfirmed).toBe(false);
    expect(repo.rows[0]!.status).toBe('checked_in');
    expect(markAttendanceConfirmed).toHaveBeenCalledWith('pay-1');
    const again = await svc.confirmByProfessional(['u1'], 'appt-1', CODE, new Date('2026-12-17T18:30:00Z'));
    expect(again.alreadyConfirmed).toBe(true);
    expect(markAttendanceConfirmed).toHaveBeenCalledTimes(1);
  });

  it('bloqueia antes de abrir e depois de fechar a janela', async () => {
    const { repo, svc } = setup();
    repo.rows.push(appt());
    await expect(
      svc.confirmByProfessional(['u1'], 'appt-1', CODE, new Date('2026-12-17T16:59:00Z')),
    ).rejects.toThrow(/ainda não liberado/);
    await expect(
      svc.confirmByProfessional(['u1'], 'appt-1', CODE, new Date('2026-12-17T20:01:00Z')),
    ).rejects.toThrow(/encerrado/);
    expect(repo.rows[0]!.status).toBe('confirmed');
  });

  it('recusa QR de outra consulta, outra unidade e sem acesso', async () => {
    const { repo, svc } = setup();
    repo.rows.push(appt(), appt({ id: 'appt-2' }));
    const at = new Date('2026-12-17T18:10:00Z');
    await expect(svc.confirmByProfessional(['u1'], 'appt-2', CODE, at)).rejects.toThrow(/não é da consulta/);
    await expect(svc.confirmByProfessional(['u1'], 'appt-1', 'CONS-OUTRO', at)).rejects.toThrow(/não é da consulta/);
    await expect(svc.confirmByProfessional(['u9'], 'appt-1', CODE, at)).rejects.toThrow(/Sem acesso/);
  });

  it('não confirma consulta cancelada ou já estornada', async () => {
    const { repo, svc } = setup();
    repo.rows.push(appt({ status: 'no_show' }));
    await expect(
      svc.confirmByProfessional(['u1'], 'appt-1', CODE, new Date('2026-12-17T18:10:00Z')),
    ).rejects.toThrow(/estornado/);
    repo.rows[0]!.status = 'cancelled';
    await expect(
      svc.confirmByProfessional(['u1'], 'appt-1', CODE, new Date('2026-12-17T18:10:00Z')),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('recepção: código CONS- de agendamento confirma o atendimento; outros códigos seguem o fluxo normal', async () => {
    const { repo, svc } = setup();
    repo.rows.push(appt());
    expect(await svc.confirmByCodeAtUnit('u1', 'PASS-123-U1')).toBeNull();
    expect(await svc.confirmByCodeAtUnit('u2', CODE)).toBeNull();
    const r = await svc.confirmByCodeAtUnit('u1', CODE, new Date('2026-12-17T18:05:00Z'));
    expect(r?.status).toBe('checked_in');
  });

  it('código antigo sem id do agendamento casa por data e horário', () => {
    expect(
      consultationCodeMatchesAppointment(
        { code: CODE, unitId: 'u1', occurrenceDate: '2026-12-17', validWindowStart: '15:00' },
        appt(),
      ),
    ).toBe(true);
    expect(
      consultationCodeMatchesAppointment(
        { code: CODE, unitId: 'u1', occurrenceDate: '2026-12-17', validWindowStart: '16:00' },
        appt(),
      ),
    ).toBe(false);
  });
});

describe('HealthAttendanceService · estorno quando o horário passa sem confirmação', () => {
  const afterWindow = new Date('2026-12-17T20:10:00Z');

  it('estorna uma única vez e tira a venda do saldo', async () => {
    const { repo, svc, refundHealthBookingPayment, markReversed } = setup();
    repo.rows.push(appt());
    const r1 = await svc.refundNoShows(afterWindow);
    expect(r1).toEqual({ checked: 1, refunded: 1, failed: [] });
    expect(refundHealthBookingPayment).toHaveBeenCalledWith('patient-1', 'pay-1', {
      description: NO_SHOW_REFUND_DESCRIPTION,
    });
    expect(markReversed).toHaveBeenCalledWith('pay-1');
    expect(repo.rows[0]!.status).toBe('no_show');
    const r2 = await svc.refundNoShows(new Date('2026-12-17T21:00:00Z'));
    expect(r2.checked).toBe(0);
    expect(refundHealthBookingPayment).toHaveBeenCalledTimes(1);
    // Check-in tardio não reverte o estorno.
    await expect(svc.confirm(repo.rows[0]!, afterWindow)).rejects.toThrow(/estornado/);
  });

  it('não estorna atendimento confirmado nem dentro da janela', async () => {
    const { repo, svc, refundHealthBookingPayment } = setup();
    repo.rows.push(appt({ status: 'checked_in' }), appt({ id: 'appt-2', connectOneTimePaymentId: 'pay-2' }));
    expect((await svc.refundNoShows(new Date('2026-12-17T19:30:00Z'))).checked).toBe(0);
    const r = await svc.refundNoShows(afterWindow);
    expect(r.refunded).toBe(1);
    expect(refundHealthBookingPayment).toHaveBeenCalledTimes(1);
    expect(repo.rows[0]!.status).toBe('checked_in');
  });

  it('ignora consultas sem pagamento e reservas anteriores à regra', async () => {
    const { repo, svc, refundHealthBookingPayment } = setup();
    repo.rows.push(
      appt({ connectOneTimePaymentId: null }),
      appt({ id: 'old', createdAt: new Date('2026-12-16T17:33:00Z') }),
    );
    expect((await svc.refundNoShows(afterWindow)).checked).toBe(0);
    expect(refundHealthBookingPayment).not.toHaveBeenCalled();
  });

  it('falha no Asaas devolve para nova tentativa, sem marcar estorno', async () => {
    let fail = true;
    const { repo, svc, markReversed } = setup({
      refund: async () => (fail ? { ok: false as const, message: 'gateway fora' } : { ok: true as const }),
    });
    repo.rows.push(appt());
    const r1 = await svc.refundNoShows(afterWindow);
    expect(r1.failed).toEqual([{ appointmentId: 'appt-1', message: 'gateway fora' }]);
    expect(repo.rows[0]!.status).toBe('confirmed');
    expect(markReversed).not.toHaveBeenCalled();
    fail = false;
    expect((await svc.refundNoShows(afterWindow)).refunded).toBe(1);
    expect(repo.rows[0]!.status).toBe('no_show');
  });

  it('duas execuções simultâneas estornam só uma vez', async () => {
    const { repo, svc, refundHealthBookingPayment } = setup();
    repo.rows.push(appt());
    const [a, b] = await Promise.all([svc.refundNoShows(afterWindow), svc.refundNoShows(afterWindow)]);
    expect(a.refunded + b.refunded).toBe(1);
    expect(refundHealthBookingPayment).toHaveBeenCalledTimes(1);
  });
});

describe('HealthAttendanceService · cancelamento pelo profissional', () => {
  it('consulta paga: estorna antes de cancelar', async () => {
    const { repo, svc, refundHealthBookingPayment, markReversed, cancelAppointment } = setup();
    repo.rows.push(appt());
    const r = await svc.cancelByProfessional('pro-1', ['u1'], 'appt-1');
    expect(r.refund).toEqual({ ok: true });
    expect(refundHealthBookingPayment).toHaveBeenCalledTimes(1);
    expect(markReversed).toHaveBeenCalledWith('pay-1');
    expect(cancelAppointment).toHaveBeenCalled();
    const again = await svc.cancelByProfessional('pro-1', ['u1'], 'appt-1');
    expect(again.refund?.alreadyDone).toBe(true);
    expect(refundHealthBookingPayment).toHaveBeenCalledTimes(1);
  });

  it('estorno recusado mantém a consulta', async () => {
    const { repo, svc, cancelAppointment } = setup({
      refund: async () => ({ ok: false as const, message: 'sem saldo no gateway' }),
    });
    repo.rows.push(appt());
    await expect(svc.cancelByProfessional('pro-1', ['u1'], 'appt-1')).rejects.toThrow(/sem saldo/);
    expect(cancelAppointment).not.toHaveBeenCalled();
    expect(repo.rows[0]!.status).toBe('confirmed');
  });

  it('atendimento confirmado não pode ser cancelado; consulta sem pagamento cancela sem estorno', async () => {
    const { repo, svc, refundHealthBookingPayment } = setup();
    repo.rows.push(appt({ status: 'checked_in' }), appt({ id: 'free', connectOneTimePaymentId: null }));
    await expect(svc.cancelByProfessional('pro-1', ['u1'], 'appt-1')).rejects.toThrow(/já confirmado/);
    const r = await svc.cancelByProfessional('pro-1', ['u1'], 'free');
    expect(r.refund?.skipped).toBe(true);
    expect(refundHealthBookingPayment).not.toHaveBeenCalled();
  });
});


describe('HealthAttendanceService · código curto digitado (mostrado abaixo do QR no app)', () => {
  const U = 'g_acaf_grp_studio_u1';
  const LONG_1 = 'CONS-MXOTCS30-' + U.toUpperCase();
  const LONG_2 = 'CONS-MXOTHPD0-' + U.toUpperCase();
  const inWindow = new Date('2026-12-17T18:10:00Z');

  function seed() {
    issuedCodes.length = 0;
    const base = {
      type: 'daily_pass',
      unitId: 'u1',
      holderName: 'Paciente Teste DEV-5',
      validUntil: '2026-12-17T19:00:00.000Z',
      validWindowStart: '15:00',
      validWindowEnd: '16:00',
      occurrenceDate: '2026-12-17',
    };
    issuedCodes.push({ ...base, code: LONG_1, appointmentId: 'appt-1' });
    issuedCodes.push({ ...base, code: LONG_2, appointmentId: 'appt-2', validWindowStart: '16:00' });
  }

  it('profissional: código curto da consulta confirma dentro da janela (com hífen/minúsculas)', async () => {
    seed();
    const { repo, svc } = setup();
    repo.rows.push(appt({ unitId: 'u1' }));
    const r = await svc.confirmByProfessional(['u1'], 'appt-1', 'mxot-cs30', inWindow);
    expect(r.status).toBe('checked_in');
    expect(repo.rows[0]!.status).toBe('checked_in');
  });

  it('profissional: código curto de outra consulta é recusado', async () => {
    seed();
    const { repo, svc } = setup();
    repo.rows.push(appt(), appt({ id: 'appt-2' }));
    await expect(svc.confirmByProfessional(['u1'], 'appt-1', 'MXOTHPD0', inWindow)).rejects.toThrow(
      /não é da consulta/,
    );
    await expect(svc.confirmByProfessional(['u1'], 'appt-1', 'ZZZZZZZZ', inWindow)).rejects.toThrow(
      /não é da consulta/,
    );
    expect(repo.rows.every((r) => r.status === 'confirmed')).toBe(true);
  });

  it('profissional: código curto respeita a janela (antes e depois)', async () => {
    seed();
    const { repo, svc } = setup();
    repo.rows.push(appt());
    await expect(
      svc.confirmByProfessional(['u1'], 'appt-1', 'MXOTCS30', new Date('2026-12-17T16:59:00Z')),
    ).rejects.toThrow(/ainda não liberado/);
    await expect(
      svc.confirmByProfessional(['u1'], 'appt-1', 'MXOTCS30', new Date('2026-12-17T20:01:00Z')),
    ).rejects.toThrow(/encerrado/);
    expect(repo.rows[0]!.status).toBe('confirmed');
  });

  it('profissional: código curto repetido em outra unidade não atrapalha; repetido na mesma unidade é ambíguo', async () => {
    seed();
    issuedCodes.push({ code: 'CONS-MXOTCS30-OUTRA', unitId: 'u2', appointmentId: 'appt-9' });
    const { repo, svc } = setup();
    repo.rows.push(appt());
    issuedCodes.push({ code: 'CONS-MXOTCS30-U1B', unitId: 'u1', appointmentId: 'appt-3' });
    await expect(svc.confirmByProfessional(['u1'], 'appt-1', 'MXOTCS30', inWindow)).rejects.toThrow(/mais de uma/);
    issuedCodes.pop();
    const r = await svc.confirmByProfessional(['u1'], 'appt-1', 'MXOTCS30', inWindow);
    expect(r.status).toBe('checked_in');
  });

  it('recepção: código curto confirma a consulta certa; desconhecido segue o fluxo normal', async () => {
    seed();
    const { repo, svc } = setup();
    repo.rows.push(appt(), appt({ id: 'appt-2' }));
    expect(await svc.confirmByCodeAtUnit('u1', 'ZZZZZZZZ', inWindow)).toBeNull();
    expect(await svc.confirmByCodeAtUnit('u2', 'MXOTCS30', inWindow)).toBeNull();
    const r = await svc.confirmByCodeAtUnit('u1', 'MXOT CS30', inWindow);
    expect(r?.appointmentId).toBe('appt-1');
    expect(repo.rows.find((x) => x.id === 'appt-2')!.status).toBe('confirmed');
  });

  it('recepção: código curto fora da janela é recusado', async () => {
    seed();
    const { repo, svc } = setup();
    repo.rows.push(appt());
    await expect(
      svc.confirmByCodeAtUnit('u1', 'MXOTCS30', new Date('2026-12-17T20:01:00Z')),
    ).rejects.toThrow(/encerrado/);
    expect(repo.rows[0]!.status).toBe('confirmed');
  });
});
