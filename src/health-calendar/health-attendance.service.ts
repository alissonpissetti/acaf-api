import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThanOrEqual, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { ConnectOneTimeCheckoutService } from '../partner/connect-one-time-checkout.service';
import {
  CONSULTATION_CHECK_IN_CLOSES_AFTER_MS,
  brazilDateKey,
  brazilHm,
  consultationCheckInBlockedMessage,
  consultationCheckInPhase,
  consultationCheckInWindow,
} from '../partner/consultationCheckInWindow';
import { PayoutReleaseService } from '../partner/payout-release.service';
import { resolveTypedConsultationCode } from '../partner/consultationTypedCode';
import { loadStore } from '../partner/store';
import type { IssuedCheckInCode } from '../partner/types';
import { HealthAppointment } from './health-appointment.entity';
import { HealthAppointmentService } from './health-appointment.service';

/**
 * Reservas pagas criadas a partir deste instante seguem a regra de check-in por QR com estorno
 * automático quando o horário passa sem confirmação. Reservas anteriores (já existentes no banco)
 * não são estornadas automaticamente. Sobrescreva com HEALTH_NO_SHOW_REFUND_SINCE (ISO).
 */
export const DEFAULT_NO_SHOW_REFUND_SINCE = '2026-12-16T18:30:00.000Z';

/** Não reprocessa atendimentos que terminaram há mais de 30 dias. */
export const NO_SHOW_REFUND_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;

export const NO_SHOW_REFUND_DESCRIPTION =
  'Estorno Movly Saúde: consulta não realizada (sem check-in no horário)';

export type AttendanceConfirmResult = {
  ok: true;
  alreadyConfirmed: boolean;
  appointmentId: string;
  status: 'checked_in';
  holderName: string;
  message: string;
};

export type NoShowRunResult = {
  checked: number;
  refunded: number;
  failed: { appointmentId: string; message: string }[];
};

/** O QR (código CONS-…) pertence a este agendamento? */
export function consultationCodeMatchesAppointment(
  issued: Pick<
    IssuedCheckInCode,
    'code' | 'unitId' | 'occurrenceDate' | 'validWindowStart' | 'appointmentId'
  >,
  appt: Pick<HealthAppointment, 'id' | 'unitId' | 'startAt'>,
): boolean {
  if (!issued.code.toUpperCase().startsWith('CONS-')) return false;
  if (issued.unitId !== appt.unitId) return false;
  if (issued.appointmentId) return issued.appointmentId === appt.id;
  // Código antigo, emitido antes de guardar o id do agendamento: casa por data e horário.
  const start = new Date(appt.startAt);
  return (
    issued.occurrenceDate === brazilDateKey(start) &&
    (issued.validWindowStart ?? '').slice(0, 5) === brazilHm(start)
  );
}

@Injectable()
export class HealthAttendanceService {
  private readonly log = new Logger(HealthAttendanceService.name);

  constructor(
    @InjectRepository(HealthAppointment)
    private readonly appointments: Repository<HealthAppointment>,
    private readonly appointmentService: HealthAppointmentService,
    private readonly oneTimeCheckout: ConnectOneTimeCheckoutService,
    private readonly payoutReleases: PayoutReleaseService,
    private readonly config: ConfigService,
  ) {}

  noShowRefundSince(): Date {
    const raw = this.config.get<string>('HEALTH_NO_SHOW_REFUND_SINCE', '')?.trim();
    const parsed = raw ? new Date(raw) : null;
    return parsed && !Number.isNaN(parsed.getTime())
      ? parsed
      : new Date(DEFAULT_NO_SHOW_REFUND_SINCE);
  }

  /** Agenda do portal: profissional lê o QR do paciente no atendimento atual. */
  async confirmByProfessional(
    allowedUnitIds: string[],
    appointmentId: string,
    rawCode: string,
    now: Date = new Date(),
  ): Promise<AttendanceConfirmResult> {
    const row = await this.appointments.findOne({ where: { id: appointmentId.trim() } });
    if (!row) throw new NotFoundException('Agendamento não encontrado.');
    if (!allowedUnitIds.includes(row.unitId)) {
      throw new ForbiddenException('Sem acesso a este atendimento.');
    }
    const typed = rawCode.trim().toUpperCase();
    if (!typed) throw new BadRequestException('Leia ou digite o QR code do paciente.');
    // Aceita o QR (código CONS-… completo) ou o código curto mostrado abaixo do QR no app.
    const resolved = resolveTypedConsultationCode(typed, loadStore().issuedCodes, row.unitId);
    if (resolved.kind === 'ambiguous') {
      throw new BadRequestException(
        'Este código curto corresponde a mais de uma consulta. Leia o QR do paciente ou peça o código completo.',
      );
    }
    const code = resolved.kind === 'full' || resolved.kind === 'short' ? resolved.code : typed;
    const issued = loadStore().issuedCodes.find((c) => c.code.toUpperCase() === code);
    if (!issued || !consultationCodeMatchesAppointment(issued, row)) {
      throw new BadRequestException(
        'Este QR ou código não é da consulta deste horário. Peça ao paciente o QR ou o código da consulta no app.',
      );
    }
    return this.confirm(row, now);
  }

  /**
   * Recepção (/check-ins/validate): se o código CONS-… for de um agendamento, confirma o
   * atendimento com as mesmas regras. Devolve null quando o código não é de consulta agendada.
   */
  async confirmByCodeAtUnit(
    unitId: string,
    rawCode: string,
    now: Date = new Date(),
  ): Promise<AttendanceConfirmResult | null> {
    const typed = rawCode.trim().toUpperCase();
    // Código curto mostrado abaixo do QR no app: resolve para o código CONS-… emitido nesta unidade.
    const resolved = typed.startsWith('CONS-')
      ? null
      : resolveTypedConsultationCode(typed, loadStore().issuedCodes, unitId);
    if (resolved?.kind === 'ambiguous') {
      throw new BadRequestException(
        'Este código curto corresponde a mais de uma consulta. Leia o QR do paciente ou peça o código completo.',
      );
    }
    const code = resolved?.kind === 'short' || resolved?.kind === 'full' ? resolved.code : typed;
    if (!code.startsWith('CONS-')) return null;
    const issued = loadStore().issuedCodes.find((c) => c.code.toUpperCase() === code);
    if (!issued || issued.unitId !== unitId) return null;
    let row: HealthAppointment | null = null;
    if (issued.appointmentId) {
      row = await this.appointments.findOne({ where: { id: issued.appointmentId } });
    } else if (issued.occurrenceDate) {
      const dayStart = new Date(issued.occurrenceDate + 'T00:00:00-03:00');
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
      const candidates = await this.appointments.find({
        where: {
          unitId,
          startAt: MoreThanOrEqual(dayStart),
          connectOneTimePaymentId: Not(IsNull()),
        },
      });
      row =
        candidates.find(
          (a) => a.startAt < dayEnd && consultationCodeMatchesAppointment(issued, a),
        ) ?? null;
    }
    if (!row || row.unitId !== unitId) return null;
    return this.confirm(row, now);
  }

  /** Regras comuns da confirmação (status, janela, gravação condicional, saldo). */
  async confirm(row: HealthAppointment, now: Date = new Date()): Promise<AttendanceConfirmResult> {
    const done = (alreadyConfirmed: boolean): AttendanceConfirmResult => ({
      ok: true,
      alreadyConfirmed,
      appointmentId: row.id,
      status: 'checked_in',
      holderName: row.patientName,
      message: alreadyConfirmed
        ? 'Atendimento já estava confirmado · ' + row.patientName
        : 'Atendimento confirmado · ' + row.patientName,
    });
    if (row.status === 'checked_in') return done(true);
    if (row.status === 'cancelled') {
      throw new BadRequestException('Consulta cancelada. Não é possível confirmar o atendimento.');
    }
    if (row.status === 'no_show') {
      throw new BadRequestException(
        'O horário desta consulta já passou sem confirmação e o pagamento foi estornado ao paciente.',
      );
    }
    const phase = consultationCheckInPhase(row.startAt, row.endAt, now);
    if (phase !== 'open') {
      throw new BadRequestException(
        consultationCheckInBlockedMessage(phase, consultationCheckInWindow(row.startAt, row.endAt)),
      );
    }
    // Gravação condicional: não sobrescreve estorno/cancelamento feito em paralelo.
    const res = await this.appointments.update(
      { id: row.id, status: 'confirmed' },
      { status: 'checked_in' },
    );
    if (!res.affected) {
      const fresh = await this.appointments.findOne({ where: { id: row.id } });
      if (fresh?.status === 'checked_in') return done(true);
      throw new BadRequestException('Não foi possível confirmar: a consulta mudou de situação.');
    }
    row.status = 'checked_in';
    const paymentId = row.connectOneTimePaymentId?.trim();
    if (paymentId) this.payoutReleases.markAttendanceConfirmed(paymentId);
    return done(false);
  }

  /**
   * Cancelamento pelo profissional/clínica: consulta paga é estornada ao paciente antes de cancelar.
   * Atendimento já confirmado (QR) não pode ser cancelado.
   */
  async cancelByProfessional(
    actorUserId: string,
    allowedUnitIds: string[],
    appointmentId: string,
  ): Promise<{ ok: true; refund?: { ok: true; skipped?: boolean; alreadyDone?: boolean } }> {
    const row = await this.appointments.findOne({ where: { id: appointmentId.trim() } });
    if (!row) throw new NotFoundException('Agendamento não encontrado.');
    if (!allowedUnitIds.includes(row.unitId)) {
      throw new ForbiddenException('Sem acesso a este atendimento.');
    }
    const paymentId = row.connectOneTimePaymentId?.trim();
    if (!paymentId || !row.patientUserId) {
      await this.appointmentService.cancelAppointment(actorUserId, row.id);
      return { ok: true, refund: { ok: true, skipped: true } };
    }
    if (row.status === 'cancelled' || row.status === 'no_show') {
      return { ok: true, refund: { ok: true, alreadyDone: true } };
    }
    if (row.status === 'checked_in') {
      throw new BadRequestException(
        'Atendimento já confirmado pelo QR. Consulta realizada não pode ser cancelada.',
      );
    }
    const refund = await this.oneTimeCheckout.refundHealthBookingPayment(
      row.patientUserId,
      paymentId,
      { description: 'Estorno Movly Saúde: consulta cancelada pelo profissional' },
    );
    if (!refund.ok) {
      throw new BadRequestException(
        refund.message || 'Não foi possível estornar o pagamento. A consulta não foi cancelada.',
      );
    }
    this.payoutReleases.markReversed(paymentId);
    await this.appointmentService.cancelAppointment(actorUserId, row.id);
    return { ok: true, refund: { ok: true } };
  }

  /** Consultas pagas cuja janela de check-in fechou sem confirmação (candidatas a estorno). */
  async findNoShowCandidates(now: Date = new Date()): Promise<HealthAppointment[]> {
    const closedEndBefore = new Date(now.getTime() - CONSULTATION_CHECK_IN_CLOSES_AFTER_MS);
    const since = this.noShowRefundSince();
    const rows = await this.appointments.find({
      where: {
        status: 'confirmed',
        connectOneTimePaymentId: Not(IsNull()),
        endAt: LessThanOrEqual(closedEndBefore),
        createdAt: MoreThanOrEqual(since),
      },
      order: { endAt: 'ASC' },
      take: 200,
    });
    const minEnd = now.getTime() - NO_SHOW_REFUND_LOOKBACK_MS;
    return rows.filter(
      (r) =>
        r.endAt.getTime() >= minEnd &&
        Boolean(r.patientUserId) &&
        consultationCheckInPhase(r.startAt, r.endAt, now) === 'closed',
    );
  }

  /** Job: horário passou sem check-in → serviço não executado → estorno ao cliente. */
  async refundNoShows(now: Date = new Date()): Promise<NoShowRunResult> {
    const candidates = await this.findNoShowCandidates(now);
    const out: NoShowRunResult = { checked: candidates.length, refunded: 0, failed: [] };
    for (const row of candidates) {
      const r = await this.refundNoShow(row, now);
      if (r.ok) out.refunded += r.refunded ? 1 : 0;
      else out.failed.push({ appointmentId: row.id, message: r.message });
    }
    return out;
  }

  async refundNoShow(
    row: HealthAppointment,
    now: Date = new Date(),
  ): Promise<{ ok: true; refunded: boolean } | { ok: false; message: string }> {
    const paymentId = row.connectOneTimePaymentId?.trim();
    if (!paymentId || !row.patientUserId) return { ok: true, refunded: false };
    if (consultationCheckInPhase(row.startAt, row.endAt, now) !== 'closed') {
      return { ok: true, refunded: false };
    }
    // Reserva o registro (confirmed → no_show) antes de estornar: um check-in simultâneo
    // ou outra instância do job não consegue processar o mesmo atendimento.
    const claim = await this.appointments.update(
      { id: row.id, status: 'confirmed' },
      { status: 'no_show' },
    );
    if (!claim.affected) return { ok: true, refunded: false };
    const refund = await this.oneTimeCheckout.refundHealthBookingPayment(
      row.patientUserId,
      paymentId,
      { description: NO_SHOW_REFUND_DESCRIPTION },
    );
    if (!refund.ok) {
      // Devolve para nova tentativa no próximo ciclo (a janela já fechou, não há check-in possível).
      await this.appointments.update({ id: row.id, status: 'no_show' }, { status: 'confirmed' });
      this.log.warn('Estorno de consulta não realizada falhou (' + row.id + '): ' + refund.message);
      return { ok: false, message: refund.message };
    }
    this.payoutReleases.markReversed(paymentId);
    row.status = 'no_show';
    this.log.log(
      'Consulta ' + row.id + ' sem check-in até ' +
        consultationCheckInWindow(row.startAt, row.endAt).closesAt.toISOString() +
        ': pagamento ' + paymentId + ' estornado.',
    );
    return { ok: true, refunded: true };
  }
}

