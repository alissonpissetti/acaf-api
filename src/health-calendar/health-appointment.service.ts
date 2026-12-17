import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, MoreThan, QueryFailedError, Repository } from 'typeorm';
import { HealthPartnerAccessService } from '../health-partner/health-partner-access.service';
import { deleteGoogleEvent } from './google-calendar-api.client';
import { GoogleCalendarOAuthService } from './google-calendar-oauth.service';
import { GoogleCalendarSyncService } from './google-calendar-sync.service';
import { HealthAppointment, type HealthAppointmentCreatedByRole } from './health-appointment.entity';
import { UsersService } from '../users/users.service';
import { isValidCpf, normalizeCpf, normalizeMobilePhone } from '../users/person.utils';
import { HealthAvailabilityService } from './health-availability.service';
import { HealthCalendarUnitResolver } from './health-calendar-unit.util';
import { HealthProfessional } from '../health-partner/health-professional.entity';
import { loadStore } from '../partner/store';

@Injectable()
export class HealthAppointmentService {
  constructor(
    @InjectRepository(HealthAppointment)
    private readonly appointments: Repository<HealthAppointment>,
    private readonly availability: HealthAvailabilityService,
    private readonly unitResolver: HealthCalendarUnitResolver,
    private readonly healthAccess: HealthPartnerAccessService,
    private readonly googleOAuth: GoogleCalendarOAuthService,
    private readonly googleSync: GoogleCalendarSyncService,
    private readonly users: UsersService,
    @InjectRepository(HealthProfessional)
    private readonly professionals: Repository<HealthProfessional>,
  ) {}

  async createAppointment(
    actorUserId: string,
    unitId: string,
    body: {
      startAt: string;
      endAt: string;
      patientName: string;
      patientPhone?: string;
      patientUserId?: string;
      patientEmail?: string;
      patientCpf?: string;
      specialty?: string;
      notes?: string;
    },
  ) {
    await this.assertCanManageUnit(actorUserId, unitId);
    const ctx = this.unitResolver.assertHealthUnit(unitId);
    if (!ctx) throw new NotFoundException('Atendimento não encontrado.');

    const professionalUserId = await this.unitResolver.resolveProfessionalUserIdForUnit(unitId);
    if (!professionalUserId) {
      throw new BadRequestException('Profissional não vinculado a este atendimento.');
    }

    const startAt = new Date(body.startAt);
    const endAt = new Date(body.endAt);
    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || endAt <= startAt) {
      throw new BadRequestException('Horário inválido.');
    }

    const patient = await this.resolvePatientIdentity(body);

    await this.cancelAppointmentsContainedInInterval(actorUserId, unitId, startAt, endAt);

    if (await this.availability.hasConflict(professionalUserId, unitId, startAt, endAt)) {
      throw new BadRequestException('Horário indisponível (conflito com agenda ou calendário externo).');
    }

    const role = await this.resolveCreatedByRole(actorUserId, unitId, professionalUserId);

    let row: HealthAppointment;
    try {
      row = await this.appointments.save(
        this.appointments.create({
          unitId,
          networkId: ctx.network.id,
          professionalUserId,
          startAt,
          endAt,
          specialty: body.specialty?.trim() || '',
          patientName: patient.patientName,
          patientPhone: patient.patientPhone,
          patientUserId: patient.patientUserId,
          patientEmail: patient.patientEmail,
          patientCpf: patient.patientCpf,
          notes: body.notes?.trim() || null,
          status: 'confirmed',
          createdByUserId: actorUserId,
          createdByRole: role,
          googleEventId: null,
          googleCalendarId: null,
        }),
      );
    } catch (err) {
      this.rethrowAppointmentSaveError(err);
    }

    const googleCalendarSynced = await this.pushToGoogle(
      professionalUserId,
      actorUserId,
      row,
    );
    return { ...this.toDto(row), googleCalendarSynced };
  }

  /** Agendamento pelo app (paciente logado). */
  async createPatientAppointment(
    patientUserId: string,
    input: {
      unitId: string;
      professionalUserId: string;
      startAt: string;
      endAt: string;
      specialty?: string;
      notes?: string;
      connectOneTimePaymentId?: string;
    },
  ) {
    const ctx = this.unitResolver.assertHealthUnit(input.unitId);
    if (!ctx) throw new NotFoundException('Atendimento não encontrado.');

    const startAt = new Date(input.startAt);
    const endAt = new Date(input.endAt);
    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || endAt <= startAt) {
      throw new BadRequestException('Horário inválido.');
    }

    const patient = await this.resolvePatientIdentity({
      patientName: 'Paciente',
      patientUserId,
    });

    await this.cancelAppointmentsContainedInInterval(
      patientUserId,
      input.unitId,
      startAt,
      endAt,
    );

    if (
      await this.availability.hasConflict(
        input.professionalUserId,
        input.unitId,
        startAt,
        endAt,
      )
    ) {
      throw new BadRequestException(
        'Horário indisponível. Escolha outro horário ou atualize a lista.',
      );
    }

    let row: HealthAppointment;
    try {
      row = await this.appointments.save(
        this.appointments.create({
          unitId: input.unitId,
          networkId: ctx.network.id,
          professionalUserId: input.professionalUserId,
          startAt,
          endAt,
          specialty: input.specialty?.trim() || '',
          patientName: patient.patientName,
          patientPhone: patient.patientPhone,
          patientUserId: patient.patientUserId,
          patientEmail: patient.patientEmail,
          patientCpf: patient.patientCpf,
          notes: input.notes?.trim() || null,
          status: 'confirmed',
          createdByUserId: patientUserId,
          createdByRole: 'patient_app',
          googleEventId: null,
          googleCalendarId: null,
          connectOneTimePaymentId: input.connectOneTimePaymentId?.trim() || null,
        }),
      );
    } catch (err) {
      this.rethrowAppointmentSaveError(err);
    }

    const googleCalendarSynced = await this.pushToGoogle(
      input.professionalUserId,
      patientUserId,
      row,
    );
    return { ...this.toDto(row), googleCalendarSynced };
  }

  async findPatientAppointment(patientUserId: string, appointmentId: string) {
    const row = await this.appointments.findOne({ where: { id: appointmentId.trim() } });
    if (!row || row.patientUserId !== patientUserId.trim()) return null;
    return row;
  }

  ensurePatientCancelAllowed(row: HealthAppointment, minCancelHoursBefore = 8) {
    if (row.status === 'cancelled') return;
    const minHours = Math.max(1, minCancelHoursBefore);
    const startMs = new Date(row.startAt).getTime();
    const deadlineMs = startMs - minHours * 60 * 60 * 1000;
    if (Date.now() > deadlineMs) {
      throw new BadRequestException(
        `Cancelamento só é permitido até ${minHours} horas antes do horário da consulta.`,
      );
    }
  }

  async applyPatientCancellation(row: HealthAppointment, patientUserId: string) {
    if (row.status === 'cancelled') return;
    row.status = 'cancelled';
    await this.appointments.save(row);
    void this.googleSync.restoreGoogleSlotAfterCancelledAppointment(
      [row.professionalUserId, row.createdByUserId, patientUserId],
      row,
    );
  }

  async updateAppointment(
    actorUserId: string,
    appointmentId: string,
    body: {
      startAt?: string;
      endAt?: string;
      patientName?: string;
      patientPhone?: string;
      specialty?: string;
      notes?: string;
    },
  ) {
    const row = await this.appointments.findOne({ where: { id: appointmentId } });
    if (!row) throw new NotFoundException('Agendamento não encontrado.');
    if (row.status === 'cancelled') {
      throw new BadRequestException('Não é possível alterar consulta cancelada.');
    }
    await this.assertCanManageUnit(actorUserId, row.unitId);

    const startAt = body.startAt ? new Date(body.startAt) : row.startAt;
    const endAt = body.endAt ? new Date(body.endAt) : row.endAt;
    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || endAt <= startAt) {
      throw new BadRequestException('Horário inválido.');
    }

    const patientName = body.patientName?.trim() ?? row.patientName;
    if (!patientName || patientName.length < 2) {
      throw new BadRequestException('Informe o nome do paciente.');
    }

    const changedTime =
      startAt.getTime() !== row.startAt.getTime() || endAt.getTime() !== row.endAt.getTime();
    if (
      changedTime &&
      (await this.availability.hasConflict(
        row.professionalUserId,
        row.unitId,
        startAt,
        endAt,
        row.id,
      ))
    ) {
      throw new BadRequestException('Horário indisponível (conflito com agenda ou calendário externo).');
    }

    const formerStartAt = new Date(row.startAt);
    const formerEndAt = new Date(row.endAt);

    row.startAt = startAt;
    row.endAt = endAt;
    row.patientName = patientName;
    if (body.patientPhone !== undefined) {
      row.patientPhone = body.patientPhone.trim() || null;
    }
    if (body.specialty !== undefined) row.specialty = body.specialty.trim();
    if (body.notes !== undefined) row.notes = body.notes.trim() || null;

    await this.appointments.save(row);

    const googleCalendarSynced = await this.pushToGoogle(
      row.professionalUserId,
      actorUserId,
      row,
      changedTime ? { formerStartAt, formerEndAt } : undefined,
    );

    return { ...this.toDto(row), googleCalendarSynced };
  }

  async cancelPatientAppointment(
    patientUserId: string,
    appointmentId: string,
    options?: { minCancelHoursBefore?: number },
  ) {
    const row = await this.appointments.findOne({ where: { id: appointmentId } });
    if (!row) throw new NotFoundException('Agendamento não encontrado.');
    if (row.patientUserId !== patientUserId) {
      throw new BadRequestException('Você não pode cancelar esta consulta.');
    }
    if (row.status === 'cancelled') return { ok: true };
    this.ensurePatientCancelAllowed(row, options?.minCancelHoursBefore ?? 8);
    await this.applyPatientCancellation(row, patientUserId);
    return { ok: true };
  }

  async cancelAppointment(actorUserId: string, appointmentId: string) {
    const row = await this.appointments.findOne({ where: { id: appointmentId } });
    if (!row) throw new NotFoundException('Agendamento não encontrado.');
    await this.assertCanManageUnit(actorUserId, row.unitId);
    if (row.status === 'cancelled') return { ok: true };

    row.status = 'cancelled';
    await this.appointments.save(row);

    if (row.googleEventId && row.googleCalendarId) {
      const conn = await this.googleSync.findGoogleConnectionForUsers([
        row.professionalUserId,
        row.createdByUserId,
        actorUserId,
      ]);
      if (conn?.refreshTokenEnc) {
        try {
          const token = await this.googleOAuth.getAccessToken(conn);
          await deleteGoogleEvent(token, row.googleCalendarId, row.googleEventId);
        } catch {
          /* ignore */
        }
      }
    }
    void this.googleSync.restoreGoogleSlotAfterCancelledAppointment(
      [row.professionalUserId, row.createdByUserId, actorUserId],
      row,
    );
    return { ok: true };
  }

  async listAppointmentsForUnit(unitId: string, from: string, to: string) {
    const fromDate = new Date(`${from}T00:00:00.000Z`);
    const toDate = new Date(`${to}T23:59:59.999Z`);
    const rows = await this.appointments
      .createQueryBuilder('a')
      .where('a.unit_id = :unitId', { unitId })
      .andWhere('a.start_at < :to', { to: toDate })
      .andWhere('a.end_at > :from', { from: fromDate })
      .orderBy('a.start_at', 'ASC')
      .getMany();
    return rows.map((r) => this.toDto(r));
  }

  private async pushToGoogle(
    professionalUserId: string,
    actorUserId: string,
    row: HealthAppointment,
    move?: { formerStartAt: Date; formerEndAt: Date },
  ): Promise<boolean> {
    const conn = await this.googleSync.findGoogleConnectionForUsers([
      professionalUserId,
      actorUserId,
    ]);
    if (!conn?.refreshTokenEnc) return false;

    const token = await this.googleOAuth.getAccessToken(conn);
    return this.googleSync.upsertAppointmentOnGoogle(conn, token, row, false, move);
  }

  /** Consultas antigas em faixa menor (ex. 9:10–9:40 dentro de 9–10) são canceladas ao reagendar na faixa maior. */
  private async cancelAppointmentsContainedInInterval(
    actorUserId: string,
    unitId: string,
    startAt: Date,
    endAt: Date,
  ): Promise<void> {
    const startMs = startAt.getTime();
    const endMs = endAt.getTime();
    const rows = await this.appointments.find({
      where: {
        unitId,
        status: In(['confirmed', 'checked_in']),
        startAt: LessThan(endAt),
        endAt: MoreThan(startAt),
      },
    });
    for (const row of rows) {
      const a0 = row.startAt.getTime();
      const a1 = row.endAt.getTime();
      const contained = a0 >= startMs && a1 <= endMs && (a0 > startMs || a1 < endMs);
      if (!contained) continue;
      // Consulta paga pelo paciente nunca é cancelada aqui sem estorno; fica como conflito.
      if (row.connectOneTimePaymentId?.trim()) continue;
      row.status = 'cancelled';
      await this.appointments.save(row);
      if (row.googleEventId && row.googleCalendarId) {
        const conn = await this.googleSync.findGoogleConnectionForUsers([
          row.professionalUserId,
          row.createdByUserId,
          actorUserId,
        ]);
        if (conn?.refreshTokenEnc) {
          try {
            const token = await this.googleOAuth.getAccessToken(conn);
            await deleteGoogleEvent(token, row.googleCalendarId, row.googleEventId);
          } catch {
            /* ignore */
          }
        }
      }
    }
  }

  private async assertCanManageUnit(userId: string, unitId: string) {
    const access = await this.healthAccess.resolveAccess(userId);
    if (!access.unitIds.includes(unitId)) {
      throw new ForbiddenException('Sem acesso a este atendimento.');
    }
  }

  private rethrowAppointmentSaveError(err: unknown): never {
    if (err instanceof QueryFailedError) {
      const driverMsg = String((err as QueryFailedError & { driverError?: { sqlMessage?: string } }).driverError?.sqlMessage ?? err.message);
      if (/patient_user_id|patient_email|patient_cpf|Unknown column/i.test(driverMsg)) {
        throw new BadRequestException(
          'Banco desatualizado: execute scripts/sql/health-appointments-patient-contact.sql na API e tente de novo.',
        );
      }
    }
    throw err;
  }

  private async resolvePatientIdentity(body: {
    patientName: string;
    patientPhone?: string;
    patientUserId?: string;
    patientEmail?: string;
    patientCpf?: string;
  }): Promise<{
    patientName: string;
    patientPhone: string | null;
    patientUserId: string | null;
    patientEmail: string | null;
    patientCpf: string | null;
  }> {
    const nameDraft = body.patientName?.trim() ?? '';
    if (body.patientUserId?.trim()) {
      const user = await this.users.findById(body.patientUserId.trim());
      if (!user || !user.active) {
        throw new BadRequestException('Paciente (usuário Movly) não encontrado.');
      }
      const phoneRaw = body.patientPhone?.trim();
      const phoneNorm = phoneRaw ? normalizeMobilePhone(phoneRaw) : user.mobilePhone;
      return {
        patientName: user.name.trim(),
        patientPhone: phoneNorm || null,
        patientUserId: user.id,
        patientEmail: user.email.trim().toLowerCase(),
        patientCpf: user.cpf,
      };
    }

    if (!nameDraft || nameDraft.length < 2) {
      throw new BadRequestException('Informe o nome do paciente.');
    }

    const email = body.patientEmail?.trim().toLowerCase() || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('E-mail do paciente inválido.');
    }

    let cpfNorm = body.patientCpf?.trim() ? normalizeCpf(body.patientCpf) : '';
    if (cpfNorm.length > 0 && cpfNorm.length < 11) cpfNorm = '';
    if (cpfNorm.length === 11 && !isValidCpf(cpfNorm)) {
      throw new BadRequestException('CPF do paciente inválido.');
    }

    const phoneRaw = body.patientPhone?.trim();
    let phoneNorm = phoneRaw ? normalizeMobilePhone(phoneRaw) : '';
    if (phoneNorm.length > 0 && phoneNorm.length !== 11) phoneNorm = '';
    if (phoneNorm.length === 11 && phoneNorm[2] !== '9') {
      throw new BadRequestException('Telefone do paciente inválido.');
    }

    return {
      patientName: nameDraft,
      patientPhone: phoneNorm || null,
      patientUserId: null,
      patientEmail: email,
      patientCpf: cpfNorm || null,
    };
  }

  private async resolveCreatedByRole(
    actorUserId: string,
    unitId: string,
    professionalUserId: string,
  ): Promise<HealthAppointmentCreatedByRole> {
    if (actorUserId === professionalUserId) return 'professional';
    const access = await this.healthAccess.resolveAccess(actorUserId);
    if (access.health.roles.isClinicManager) return 'clinic_manager';
    if (access.health.roles.isClinicStaff) return 'clinic_staff';
    return 'professional';
  }

  /** Consultas do paciente no app Movly (aba Minha conta). */
  async listForPatientApp(patientUserId: string, limit = 40) {
    const trimmed = patientUserId.trim();
    if (!trimmed) return { appointments: [] as const, history: [] as const };

    const take = Math.min(Math.max(limit, 1), 80);
    const rows = await this.appointments.find({
      where: { patientUserId: trimmed },
      order: { startAt: 'DESC' },
      take,
    });

    const store = loadStore();
    const pros = await this.professionals.find();
    const proByUserId = new Map(pros.filter((p) => p.userId).map((p) => [p.userId!, p]));

    const mapped = rows.map((row) => {
      const unit = store.units.find((u) => u.id === row.unitId);
      const network = store.networks.find((n) => n.id === row.networkId);
      const pro = proByUserId.get(row.professionalUserId);
      return {
        id: row.id,
        unitId: row.unitId,
        unitName: unit?.unitName?.trim() || row.unitId,
        networkName: network?.name ?? null,
        professionalName: pro?.displayName?.trim() || null,
        startAt: row.startAt.toISOString(),
        endAt: row.endAt.toISOString(),
        specialty: row.specialty,
        status: row.status,
      };
    });

    const now = Date.now();
    const upcoming = mapped
      .filter((a) => {
        if (a.status !== 'confirmed' && a.status !== 'checked_in') return false;
        return new Date(a.startAt).getTime() >= now;
      })
      .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());

    const history = mapped
      .filter((a) => {
        if (a.status === 'cancelled') return true;
        if (a.status === 'checked_in') return true;
        return new Date(a.endAt).getTime() < now;
      })
      .sort((a, b) => new Date(b.startAt).getTime() - new Date(a.startAt).getTime());

    return { appointments: upcoming, history };
  }

  private toDto(row: HealthAppointment) {
    return {
      id: row.id,
      unitId: row.unitId,
      networkId: row.networkId,
      startAt: row.startAt.toISOString(),
      endAt: row.endAt.toISOString(),
      patientName: row.patientName,
      patientPhone: row.patientPhone,
      specialty: row.specialty,
      notes: row.notes,
      status: row.status,
      createdByRole: row.createdByRole,
    };
  }
}