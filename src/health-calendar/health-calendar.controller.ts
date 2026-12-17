import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpException,
  Logger,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { PartnerJwtAuthGuard } from '../partner-auth/partner-jwt-auth.guard';
import { partnerPortalBaseUrl } from '../partner-auth/partner-portal-invite-url';
import { loadStore } from '../partner/store';
import { networkMovlyVertical } from '../partner/movly-vertical';
import { GoogleCalendarOAuthService } from './google-calendar-oauth.service';
import { GoogleCalendarSyncService } from './google-calendar-sync.service';
import { GoogleCalendarWatchService } from './google-calendar-watch.service';
import { IcalSubscriptionService } from './ical-subscription.service';
import { HealthAppointmentService } from './health-appointment.service';
import { HealthAttendanceService } from './health-attendance.service';
import { HealthAvailabilityService } from './health-availability.service';
import { HealthPatientSearchService } from './health-patient-search.service';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProfessionalCalendarConnection } from './professional-calendar-connection.entity';
import { normalizeGoogleReminderMinutes } from './google-calendar-api.client';

type PartnerRequest = Request & {
  user: { platformUserId: string; userId: string; unitIds: string[] };
};

function assertUnitAccess(unitId: string, unitIds: string[]) {
  if (!unitIds.includes(unitId)) {
    throw new ForbiddenException('Sem acesso a este atendimento.');
  }
}

@ApiTags('Saúde · Agenda e calendários')
@Controller('partner/health/calendar')
export class HealthCalendarController {
  private readonly logger = new Logger(HealthCalendarController.name);

  constructor(
    private readonly config: ConfigService,
    private readonly googleOAuth: GoogleCalendarOAuthService,
    private readonly googleSync: GoogleCalendarSyncService,
    private readonly googleWatch: GoogleCalendarWatchService,
    private readonly ical: IcalSubscriptionService,
    private readonly availability: HealthAvailabilityService,
    private readonly patientSearch: HealthPatientSearchService,
    private readonly appointments: HealthAppointmentService,
    private readonly attendance: HealthAttendanceService,
    @InjectRepository(ProfessionalCalendarConnection)
    private readonly connections: Repository<ProfessionalCalendarConnection>,
  ) {}

  @Get('connections')
  @UseGuards(PartnerJwtAuthGuard)
  listConnections(@Req() req: PartnerRequest) {
    const userId = req.user.platformUserId;
    return this.connections
      .find({
        where: { userId },
        order: { createdAt: 'ASC' },
      })
      .then(async (rows) => {
        const primaryGoogleId = rows.find(
          (r) => r.provider === 'google' && r.status !== 'revoked',
        )?.id;
        return rows.map((r) => ({
          id: r.id,
          provider: r.provider,
          status: r.status,
          lastSyncedAt: r.lastSyncedAt?.toISOString() ?? null,
          lastError: r.lastError,
          showEventTitles: r.showEventTitles,
          googleRemindersEnabled: r.googleRemindersEnabled ?? false,
          googleReminderMinutes: r.googleReminderMinutes ?? 10,
          googleCalendarId: r.googleCalendarId,
          googleAccountEmail: r.googleAccountEmail,
          isPrimaryGoogle:
            r.provider === 'google' && r.status !== 'revoked' && primaryGoogleId === r.id,
        }));
      });
  }

  @Post('connections/google/start')
  @UseGuards(PartnerJwtAuthGuard)
  startGoogle(@Req() req: PartnerRequest) {
    return this.googleOAuth.startOAuth(req.user.platformUserId);
  }

  @Get('connections/google/callback')
  async googleCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Query('error') oauthError: string | undefined,
    @Res() res: Response,
  ) {
    const portal = this.healthPartnerPortalUrl();
    if (oauthError?.trim()) {
      res.redirect(`${portal}/comercial/agenda?calendar=google_denied`);
      return;
    }
    try {
      await this.googleOAuth.handleCallback(code, state);
      res.redirect(`${portal}/comercial/agenda?calendar=google_connected`);
    } catch (e) {
      const msg = e instanceof HttpException ? String(e.message) : 'Falha ao conectar Google Agenda.';
      this.logger.warn(`OAuth callback: ${msg}`);
      const q = new URLSearchParams({ calendar: 'google_error', reason: msg.slice(0, 180) });
      res.redirect(`${portal}/comercial/agenda?${q}`);
    }
  }

  @Post('connections/ical')
  @UseGuards(PartnerJwtAuthGuard)
  addIcal(@Req() req: PartnerRequest, @Body() body: { icalUrl: string }) {
    return this.ical.addIcalUrl(req.user.platformUserId, body.icalUrl ?? '').then((row) => ({
      id: row.id,
      provider: row.provider,
      status: row.status,
    }));
  }

  /** Lembretes dos eventos criados pelo Movly no Google Agenda (consultas e horários). */
  @Patch('connections/:connectionId/google-reminders')
  @UseGuards(PartnerJwtAuthGuard)
  async updateGoogleReminders(
    @Req() req: PartnerRequest,
    @Param('connectionId') connectionId: string,
    @Body() body: { enabled?: boolean; minutesBefore?: number },
  ) {
    const row = await this.connections.findOne({
      where: { id: connectionId, userId: req.user.platformUserId, provider: 'google' },
    });
    if (!row || row.status === 'revoked') throw new NotFoundException('Conexão não encontrada.');
    if (typeof body.enabled === 'boolean') row.googleRemindersEnabled = body.enabled;
    if (body.minutesBefore !== undefined) {
      row.googleReminderMinutes = normalizeGoogleReminderMinutes(body.minutesBefore);
    }
    await this.connections.save(row);
    // Reaplica nos eventos já existentes (consultas e horários) sem bloquear a resposta.
    void this.googleSync.syncGoogleConnectionForce(row.id, true).catch((e) => {
      this.logger.warn(
        `Reaplicar lembretes Google ${row.id}: ${e instanceof Error ? e.message : String(e)}`,
      );
    });
    return {
      googleRemindersEnabled: row.googleRemindersEnabled,
      googleReminderMinutes: row.googleReminderMinutes,
    };
  }

  @Post('connections/:connectionId/sync')
  @UseGuards(PartnerJwtAuthGuard)
  async syncConnection(
    @Req() req: PartnerRequest,
    @Param('connectionId') connectionId: string,
    @Query('pushSlots') pushSlots?: string,
  ) {
    const row = await this.connections.findOne({
      where: { id: connectionId, userId: req.user.platformUserId },
    });
    if (!row) throw new NotFoundException('Conexão não encontrada.');
    if (row.provider === 'google') {
      const bulkSlots = pushSlots === '1' || pushSlots === 'true';
      await this.googleSync.syncGoogleConnectionForce(row.id, bulkSlots);
      await this.googleWatch.registerWatchForConnection(row.id);
    } else if (row.provider === 'ical_url') await this.ical.syncIcalConnection(row.id);
    const fresh = await this.connections.findOne({ where: { id: connectionId } });
    return { ok: fresh?.status === 'active', lastError: fresh?.lastError ?? null };
  }

  @Delete('connections/:connectionId')
  @UseGuards(PartnerJwtAuthGuard)
  async deleteConnection(@Req() req: PartnerRequest, @Param('connectionId') connectionId: string) {
    const row = await this.connections.findOne({
      where: { id: connectionId, userId: req.user.platformUserId },
    });
    if (!row) return { ok: true };
    if (row.provider === 'google') {
      await this.googleOAuth.revokeConnection(connectionId, req.user.platformUserId);
      await this.googleSync.purgeBlocksForConnection(connectionId);
    } else {
      await this.googleSync.purgeBlocksForConnection(row.id);
      row.status = 'revoked';
      row.icalUrlEnc = null;
      await this.connections.save(row);
    }
    return { ok: true };
  }

  @Post('units/:unitId/slots/:slotTemplateId/google-sync')
  @UseGuards(PartnerJwtAuthGuard)
  @ApiBearerAuth()
  async syncSlotOnGoogle(
    @Req() req: PartnerRequest,
    @Param('unitId') unitId: string,
    @Param('slotTemplateId') slotTemplateId: string,
    @Query('date') date: string,
  ) {
    assertUnitAccess(unitId, req.user.unitIds);
    const occurrenceDate = date?.trim();
    if (!occurrenceDate || !/^\d{4}-\d{2}-\d{2}$/.test(occurrenceDate)) {
      throw new HttpException('Query date (YYYY-MM-DD) é obrigatória.', 400);
    }
    const slotId = slotTemplateId?.trim();
    if (!slotId) throw new HttpException('slotTemplateId inválido.', 400);
    return this.googleSync.syncAvailabilitySlotOnGoogle(
      req.user.platformUserId,
      unitId,
      occurrenceDate,
      { slotTemplateId: slotId },
    );
  }

  @Get('units/:unitId/calendar-events')
  @UseGuards(PartnerJwtAuthGuard)
  async calendarEvents(
    @Req() req: PartnerRequest,
    @Param('unitId') unitId: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('syncDay') syncDay?: string,
  ) {
    assertUnitAccess(unitId, req.user.unitIds);
    const enterDay = syncDay?.trim();
    const syncEnterDay =
      enterDay && /^\d{4}-\d{2}-\d{2}$/.test(enterDay) ? enterDay : undefined;
    return this.availability.listCalendarEvents(unitId, from, to, {
      syncEnterDay,
      viewerUserId: req.user.platformUserId,
    });
  }

  @Get('units/:unitId/patient-search')
  @UseGuards(PartnerJwtAuthGuard)
  async searchPatients(
    @Req() req: PartnerRequest,
    @Param('unitId') unitId: string,
    @Query('q') q: string,
  ) {
    assertUnitAccess(unitId, req.user.unitIds);
    const items = await this.patientSearch.searchPatients(unitId, q ?? '');
    return { items };
  }

  @Get('units/:unitId/availability')
  @UseGuards(PartnerJwtAuthGuard)
  async availabilitySlots(
    @Req() req: PartnerRequest,
    @Param('unitId') unitId: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('excludeAppointmentId') excludeAppointmentId?: string,
  ) {
    assertUnitAccess(unitId, req.user.unitIds);
    const exclude =
      excludeAppointmentId && excludeAppointmentId.trim().length > 0
        ? excludeAppointmentId.trim()
        : undefined;
    return { slots: await this.availability.listFreeSlots(unitId, from, to, exclude) };
  }

  @Post('units/:unitId/appointments')
  @UseGuards(PartnerJwtAuthGuard)
  createAppointment(
    @Req() req: PartnerRequest,
    @Param('unitId') unitId: string,
    @Body()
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
    assertUnitAccess(unitId, req.user.unitIds);
    return this.appointments.createAppointment(req.user.platformUserId, unitId, body);
  }

  @Patch('appointments/:appointmentId')
  @UseGuards(PartnerJwtAuthGuard)
  updateAppointment(
    @Req() req: PartnerRequest,
    @Param('appointmentId') appointmentId: string,
    @Body()
    body: {
      startAt?: string;
      endAt?: string;
      patientName?: string;
      patientPhone?: string;
      specialty?: string;
      notes?: string;
    },
  ) {
    return this.appointments.updateAppointment(req.user.platformUserId, appointmentId, body);
  }

  @Delete('appointments/:appointmentId')
  @UseGuards(PartnerJwtAuthGuard)
  cancelAppointment(@Req() req: PartnerRequest, @Param('appointmentId') appointmentId: string) {
    // Consulta paga: estorna ao paciente antes de cancelar (serviço não será executado).
    return this.attendance.cancelByProfessional(
      req.user.platformUserId,
      req.user.unitIds,
      appointmentId,
    );
  }

  /** Atendimento atual: leitura do QR do paciente dentro da janela de check-in. */
  @Post('appointments/:appointmentId/check-in')
  @UseGuards(PartnerJwtAuthGuard)
  checkInAppointment(
    @Req() req: PartnerRequest,
    @Param('appointmentId') appointmentId: string,
    @Body() body: { code?: string },
  ) {
    return this.attendance.confirmByProfessional(
      req.user.unitIds,
      appointmentId,
      body?.code ?? '',
    );
  }

  private healthPartnerPortalUrl(): string {
    const explicit = this.config.get<string>('HEALTH_PARTNER_PORTAL_URL', '').trim();
    if (explicit) return explicit.replace(/\/$/, '');
    const store = loadStore();
    const healthNet = store.networks.find((n) => networkMovlyVertical(n) === 'health');
    if (healthNet) return partnerPortalBaseUrl(this.config, healthNet).replace(/\/$/, '');
    return 'http://localhost:5217';
  }
}