import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, LessThan, MoreThan, Repository } from 'typeorm';
import { ExternalCalendarBlock } from './external-calendar-block.entity';
import { GoogleCalendarOAuthService } from './google-calendar-oauth.service';
import {
  buildOccurrenceKey,
  expandOccurrences,
  occurrenceKeyForTemplateOnDate,
  type ModalityOccurrence,
} from '../partner/modalitySchedule';
import { loadStore } from '../partner/store';
import type { ModalitySlotOverride } from '../partner/types';
import { UnitScheduleService } from '../partner/unit-schedule.service';
import {
  buildGoogleEventReminders,
  buildMovlyGoogleEvent,
  buildMovlySlotGoogleEvent,
  deleteGoogleEvent,
  findGoogleEventBySlotKey,
  getGoogleEvent,
  googleEventInterval,
  insertGoogleEvent,
  isGoogleEventNotFoundError,
  googleEventTitle,
  isMovlyOwnedGoogleEvent,
  listGoogleEventsInRange,
  listGoogleEventsIncremental,
  movlyAppointmentIdFromEvent,
  movlySlotEventMatches,
  googleEventTimesHm,
  movlySlotKeyFromEvent,
  parseMovlyGoogleSlotKey,
  patchGoogleEvent,
  type ParsedMovlyGoogleSlotKey,
  plainGoogleEventText,
  type GoogleCalendarEvent,
} from './google-calendar-api.client';
import { intervalsOverlap, parseIsoToMs } from './calendar-interval.util';
import {
  isMovlyPublishedAvailabilityBlock,
  isMovlyPublishedAvailabilityGoogleEvent,
} from './external-calendar-block.util';
import { HealthCalendarUnitResolver } from './health-calendar-unit.util';
import {
  GOOGLE_SLOT_PUSH_MAX_WRITES_PER_RUN,
  GOOGLE_SLOT_PUSH_WINDOW_BACK_DAYS,
  GOOGLE_SLOT_PUSH_WINDOW_FORWARD_DAYS,
  GOOGLE_ENTER_DAY_SYNC_MIN_INTERVAL_MS,
  GOOGLE_INCREMENTAL_FALLBACK_PULL_MS,
  GOOGLE_INCREMENTAL_PULL_MIN_INTERVAL_MS,
  GOOGLE_SYNC_WRITE_DELAY_MS,
  GoogleSyncWriteBudget,
  isGoogleInsufficientScopeError,
  isGoogleQuotaExceededError,
} from './calendar.constants';
import { HealthAppointment } from './health-appointment.entity';
import { GoogleCalendarWatchService } from './google-calendar-watch.service';
import { ProfessionalCalendarConnection } from './professional-calendar-connection.entity';

const GOOGLE_SCOPE_RECONNECT_HINT =
  'Sem permissão de leitura da Agenda no Google. Desconecte no portal, remova o app em myaccount.google.com/permissions e conecte de novo aceitando acesso ao calendário.';

type GoogleSyncPullContext = {
  budget: GoogleSyncWriteBudget;
  dayEventsCache: Map<string, GoogleCalendarEvent[]>;
};

@Injectable()
export class GoogleCalendarSyncService {
  private readonly logger = new Logger(GoogleCalendarSyncService.name);
  private readonly syncInflight = new Map<string, Promise<void>>();
  /** Evita vários pull do mesmo dia ao recarregar a tela (connId:YYYY-MM-DD → timestamp). */
  private readonly enterDaySyncAt = new Map<string, number>();
  /** Pull incremental syncToken por conexão (connId → timestamp). */
  private readonly incrementalPullAt = new Map<string, number>();

  constructor(
    @InjectRepository(ProfessionalCalendarConnection)
    private readonly connections: Repository<ProfessionalCalendarConnection>,
    @InjectRepository(ExternalCalendarBlock)
    private readonly blocks: Repository<ExternalCalendarBlock>,
    @InjectRepository(HealthAppointment)
    private readonly appointments: Repository<HealthAppointment>,
    @Inject(forwardRef(() => GoogleCalendarOAuthService))
    private readonly oauth: GoogleCalendarOAuthService,
    @Inject(forwardRef(() => GoogleCalendarWatchService))
    private readonly watch: GoogleCalendarWatchService,
    private readonly unitResolver: HealthCalendarUnitResolver,
    private readonly unitSchedule: UnitScheduleService,
  ) {}

  async syncAllActiveGoogle() {
    await this.syncAllActiveGoogleFallback();
  }

  /** Plano B: só conexões sem webhook Google ativo. */
  async syncAllActiveGoogleFallback() {
    const ids = await this.watch.connectionIdsWithoutHealthyWatch();
    for (const connectionId of ids) {
      try {
        await this.syncGoogleConnection(connectionId, { softFail: true, pullOnly: true });
      } catch (e) {
        this.logger.warn(
          `Sync Google fallback ${connectionId}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }

  async syncGoogleConnection(
    connectionId: string,
    opts?: {
      throwOnError?: boolean;
      softFail?: boolean;
      _retryAfterSyncTokenReset?: boolean;
      /** Envio em massa de slots (só connect / backfill manual). Nunca a cada sync. */
      pushSlots?: boolean;
      /** Somente leitura do Google (sem push de consultas/slots). */
      pullOnly?: boolean;
      /** Pull restrito a um dia (America/Sao_Paulo). */
      dayFilter?: string;
      /** Usa events.list na janela do dia (não consome/atualiza syncToken). */
      dayRangePull?: boolean;
      /** Webhook: ignora debounce do pull incremental. */
      forceIncremental?: boolean;
    },
  ): Promise<void> {
    const inflight = this.syncInflight.get(connectionId);
    if (inflight) return inflight;
    const run = this.syncGoogleConnectionOnce(connectionId, opts).finally(() => {
      this.syncInflight.delete(connectionId);
    });
    this.syncInflight.set(connectionId, run);
    return run;
  }

  private async syncGoogleConnectionOnce(
    connectionId: string,
    opts?: {
      throwOnError?: boolean;
      softFail?: boolean;
      _retryAfterSyncTokenReset?: boolean;
      pushSlots?: boolean;
      pullOnly?: boolean;
      dayFilter?: string;
      dayRangePull?: boolean;
      forceIncremental?: boolean;
    },
  ): Promise<void> {
    const conn = await this.connections.findOne({ where: { id: connectionId } });
    if (!conn || conn.provider !== 'google') return;
    if (conn.status !== 'active' && conn.status !== 'error') return;

    if (opts?.forceIncremental) {
      this.incrementalPullAt.set(connectionId, Date.now());
    }

    const pullOnly = opts?.pullOnly === true || opts?.dayRangePull === true;
    const pullCtx: GoogleSyncPullContext = {
      budget: new GoogleSyncWriteBudget(pullOnly ? 0 : undefined),
      dayEventsCache: new Map(),
    };

    try {
      const accessToken = await this.oauth.getAccessToken(conn);
      const calendarId = conn.googleCalendarId ?? 'primary';
      let pullError: Error | null = null;
      let nextSyncToken: string | null = conn.googleSyncToken;
      let allEvents: GoogleCalendarEvent[] = [];
      const dayFilter = opts?.dayFilter?.trim();

      if (!pullOnly && (await this.isPrimaryGoogleConnection(conn))) {
        await this.pushOutboundAppointments(conn, accessToken, pullCtx.budget);
        if (opts?.pushSlots) {
          await this.pushOutboundAvailabilitySlots(conn, accessToken);
        }
      }

      try {
        if (opts?.dayRangePull && dayFilter && /^\d{4}-\d{2}-\d{2}$/.test(dayFilter)) {
          const timeMin = new Date(`${dayFilter}T00:00:00.000-03:00`).toISOString();
          const timeMax = new Date(`${dayFilter}T23:59:59.999-03:00`).toISOString();
          allEvents = await listGoogleEventsInRange(accessToken, calendarId, timeMin, timeMax);
          nextSyncToken = conn.googleSyncToken;
        } else {
          let syncToken = conn.googleSyncToken;
          const timeMin = syncToken
            ? undefined
            : new Date(Date.now() - 30 * 86400000).toISOString();
          const timeMax = syncToken
            ? undefined
            : new Date(Date.now() + 400 * 86400000).toISOString();
          let pageToken: string | null = null;

          do {
            const result = await listGoogleEventsIncremental(
              accessToken,
              calendarId,
              pageToken ? null : syncToken,
              timeMin,
              pageToken,
              timeMax,
            );
            if (result.syncTokenInvalid && syncToken && !opts?._retryAfterSyncTokenReset) {
              conn.googleSyncToken = null;
              await this.connections.save(conn);
              return this.syncGoogleConnection(connectionId, {
                ...opts,
                _retryAfterSyncTokenReset: true,
              });
            }
            allEvents.push(...result.items);
            if (result.nextSyncToken) {
              nextSyncToken = result.nextSyncToken;
              break;
            }
            pageToken = result.nextPageToken;
          } while (pageToken);
        }

        if (dayFilter && /^\d{4}-\d{2}-\d{2}$/.test(dayFilter)) {
          allEvents = allEvents.filter((ev) => this.googleEventOverlapsDay(ev, dayFilter));
        }

        for (const ev of allEvents) {
          if (ev.status === 'cancelled') continue;
          const movlyId = movlyAppointmentIdFromEvent(ev);
          if (!movlyId) continue;
          const appt = await this.appointments.findOne({ where: { id: movlyId } });
          if (appt && appt.status !== 'cancelled') {
            await this.syncAppointmentFromGoogleEvent(appt, ev, calendarId);
          }
        }

        const cancelledGoogleIds = allEvents
          .filter((ev) => ev.status === 'cancelled' && ev.id?.trim())
          .map((ev) => ev.id!.trim());

        for (const ev of allEvents) {
          const movlyId = movlyAppointmentIdFromEvent(ev);
          if (ev.status === 'cancelled') {
            const cancelledSlotKey = movlySlotKeyFromEvent(ev);
            if (cancelledSlotKey) {
              await this.importGoogleSlotToStore(conn, cancelledSlotKey, ev, {
                accessToken,
                calendarId,
                pullCtx,
              });
            }
            if (movlyId) {
              await this.appointments.update({ id: movlyId }, { status: 'cancelled' });
            }
            continue;
          }

          const interval = googleEventInterval(ev);
          if (!interval) continue;

          if (movlyId) continue;

          const slotKey = movlySlotKeyFromEvent(ev);
          if (slotKey) {
            if (ev.id) {
              await this.blocks.delete({ connectionId: conn.id, externalEventId: ev.id });
            }
            await this.importGoogleSlotToStore(conn, slotKey, ev, {
              accessToken,
              calendarId,
              pullCtx,
            });
            continue;
          }

          if (isMovlyOwnedGoogleEvent(ev) || isMovlyPublishedAvailabilityGoogleEvent(ev)) {
            if (ev.id) {
              await this.blocks.delete({ connectionId: conn.id, externalEventId: ev.id });
            }
            continue;
          }

          if (!ev.id) continue;
          await this.upsertGoogleExternalBlock(conn, calendarId, ev, interval);
        }

        if (cancelledGoogleIds.length > 0) {
          await this.blocks.delete({
            connectionId: conn.id,
            externalEventId: In(cancelledGoogleIds),
          });
        }

        if (!opts?.dayRangePull && !conn.googleSyncToken) {
          const rangeMin = new Date(Date.now() - 30 * 86400000).toISOString();
          const rangeMax = new Date(Date.now() + 400 * 86400000).toISOString();
          const rangeEvents = await listGoogleEventsInRange(
            accessToken,
            calendarId,
            rangeMin,
            rangeMax,
          );
          for (const ev of rangeEvents) {
            if (
              ev.status === 'cancelled' ||
              isMovlyOwnedGoogleEvent(ev) ||
              isMovlyPublishedAvailabilityGoogleEvent(ev)
            ) {
              if (ev.id) {
                await this.blocks.delete({ connectionId: conn.id, externalEventId: ev.id });
              }
              continue;
            }
            const interval = googleEventInterval(ev);
            if (!interval || !ev.id) continue;
            await this.upsertGoogleExternalBlock(conn, calendarId, ev, interval);
          }
        }

        if (nextSyncToken && !opts?.dayRangePull) conn.googleSyncToken = nextSyncToken;

        const horizon = new Date(Date.now() - 7 * 86400000);
        await this.blocks.delete({
          connectionId: conn.id,
          source: 'google',
          endAt: LessThan(horizon),
        });
      } catch (e) {
        pullError = e instanceof Error ? e : new Error(String(e));
        this.logger.warn(`pull Google ${conn.id}: ${pullError.message}`);
      }

      conn.lastSyncedAt = new Date();
      conn.status = 'active';
      if (pullError && isGoogleInsufficientScopeError(pullError.message)) {
        conn.googleSyncToken = null;
        conn.lastError = GOOGLE_SCOPE_RECONNECT_HINT;
        if (!opts?.softFail) conn.status = 'error';
      } else if (pullError) {
        conn.lastError = pullError.message.slice(0, 500);
        if (!opts?.softFail) conn.status = 'error';
      } else if (pullCtx.budget.quotaStop) {
        conn.lastError =
          'Google: limite de requisições; aguarde ~1 minuto e use «Sincronizar» de novo.';
      } else {
        conn.lastError = null;
      }
      await this.connections.save(conn);

      if (pullError && opts?.throwOnError) {
        throw pullError;
      }
    } catch (e) {
      const raw = e instanceof Error ? e.message : 'Falha no sync Google';
      const msg = isGoogleInsufficientScopeError(raw) ? GOOGLE_SCOPE_RECONNECT_HINT : raw;
      if (isGoogleInsufficientScopeError(raw)) {
        conn.googleSyncToken = null;
      }
      conn.lastError = msg.slice(0, 500);
      if (!opts?.softFail) conn.status = 'error';
      await this.connections.save(conn);
      if (opts?.throwOnError) {
        throw new Error(msg);
      }
    }
  }

  async externalBlocksForUser(userId: string, from: Date, to: Date) {
    return this.blocks.find({
      where: {
        professionalUserId: userId,
        startAt: LessThan(to),
        endAt: MoreThan(from),
      },
      order: { startAt: 'ASC' },
    });
  }

  async purgeBlocksForConnection(connectionId: string) {
    await this.blocks.delete({ connectionId });
  }

  async findGoogleConnection(userId: string) {
    return this.findPrimaryGoogleConnection(userId);
  }

  async findPrimaryGoogleConnection(userId: string) {
    return this.connections.findOne({
      where: { userId, provider: 'google', status: In(['active', 'error']) },
      order: { createdAt: 'ASC' },
    });
  }

  async listGoogleConnectionsForUser(userId: string) {
    return this.connections.find({
      where: { userId, provider: 'google', status: In(['active', 'error']) },
      order: { createdAt: 'ASC' },
    });
  }

  async isPrimaryGoogleConnection(conn: ProfessionalCalendarConnection): Promise<boolean> {
    if (conn.provider !== 'google') return false;
    const primary = await this.findPrimaryGoogleConnection(conn.userId);
    return primary?.id === conn.id;
  }

  /** Conexão principal do Google entre as contas (consultas Movly → Agenda). */
  async findGoogleConnectionForUsers(userIds: string[]) {
    const unique = [...new Set(userIds.map((id) => id?.trim()).filter(Boolean))];
    for (const userId of unique) {
      const conn = await this.findPrimaryGoogleConnection(userId);
      if (conn?.refreshTokenEnc) return conn;
    }
    return null;
  }

  /**
   * Pull incremental (syncToken). Com webhook ativo na conexão, `fallback` usa intervalo longo;
   * em modo `auto` não puxa se o watch estiver saudável.
   */
  async syncGoogleIncrementalPullForUser(
    userId: string,
    mode: 'auto' | 'fallback' = 'auto',
  ): Promise<void> {
    const googles = await this.listGoogleConnectionsForUser(userId);
    const watchConfigured = this.watch.isWatchConfigured();
    const now = Date.now();
    for (const google of googles) {
      const watchOk = watchConfigured && this.watch.isConnectionWatchHealthy(google);
      if (watchOk && mode === 'auto') continue;
      const minInterval = watchOk
        ? GOOGLE_INCREMENTAL_FALLBACK_PULL_MS
        : GOOGLE_INCREMENTAL_PULL_MIN_INTERVAL_MS;
      const last = this.incrementalPullAt.get(google.id) ?? 0;
      if (now - last < minInterval) continue;
      this.incrementalPullAt.set(google.id, now);
      if (google.status === 'error') {
        google.status = 'active';
        await this.connections.save(google);
      }
      await this.syncGoogleConnection(google.id, {
        softFail: true,
        pullOnly: true,
      });
    }
  }

  async syncGoogleEnterDayForUser(userId: string, day: string): Promise<void> {
    const trimmed = day.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return;
    const googles = await this.listGoogleConnectionsForUser(userId);
    const now = Date.now();
    for (const google of googles) {
      if (this.watch.isConnectionWatchHealthy(google)) continue;
      const ledgerKey = `${google.id}:${trimmed}`;
      const last = this.enterDaySyncAt.get(ledgerKey) ?? 0;
      if (now - last < GOOGLE_ENTER_DAY_SYNC_MIN_INTERVAL_MS) continue;
      this.enterDaySyncAt.set(ledgerKey, now);
      if (google.status === 'error') {
        google.status = 'active';
        await this.connections.save(google);
      }
      await this.syncGoogleConnection(google.id, {
        softFail: true,
        pullOnly: true,
        dayFilter: trimmed,
        dayRangePull: true,
      });
    }
  }

  /** Sync completo manual (botão «Sincronizar» no portal). */
  async syncGoogleConnectionForce(connectionId: string, pushSlots = false): Promise<void> {
    await this.syncGoogleConnection(connectionId, {
      throwOnError: true,
      pushSlots,
    });
  }

  private googleEventOverlapsDay(ev: GoogleCalendarEvent, day: string): boolean {
    const interval = googleEventInterval(ev);
    if (!interval) return false;
    const dayStart = new Date(`${day}T00:00:00.000-03:00`).getTime();
    const dayEnd = new Date(`${day}T23:59:59.999-03:00`).getTime();
    return interval.start.getTime() < dayEnd && interval.end.getTime() > dayStart;
  }

  private isStale(lastSyncedAt: Date | null, maxAgeMs: number) {
    if (!lastSyncedAt) return true;
    return Date.now() - lastSyncedAt.getTime() > maxAgeMs;
  }

  private async upsertGoogleExternalBlock(
    conn: ProfessionalCalendarConnection,
    calendarId: string,
    ev: GoogleCalendarEvent,
    interval: { start: Date; end: Date },
  ) {
    const title = googleEventTitle(ev);
    const description = plainGoogleEventText(ev.description ?? undefined);
    const location = ev.location?.trim() || null;
    if (
      isMovlyOwnedGoogleEvent(ev) ||
      isMovlyPublishedAvailabilityBlock({ title, description })
    ) {
      if (ev.id) {
        await this.blocks.delete({ connectionId: conn.id, externalEventId: ev.id });
      }
      return;
    }
    let block = await this.blocks.findOne({
      where: { connectionId: conn.id, externalEventId: ev.id! },
    });
    if (!block) {
      block = this.blocks.create({
        connectionId: conn.id,
        professionalUserId: conn.userId,
        externalEventId: ev.id!,
        startAt: interval.start,
        endAt: interval.end,
        title,
        description,
        location,
        source: 'google',
      });
    } else {
      block.startAt = interval.start;
      block.endAt = interval.end;
      block.title = title;
      block.description = description;
      block.location = location;
    }
    await this.blocks.save(block);
  }

  appointmentGooglePayload(row: HealthAppointment, conn?: ProfessionalCalendarConnection) {
    const description = [
      row.specialty?.trim() ? `Especialidade: ${row.specialty.trim()}` : null,
      row.patientPhone?.trim() ? `Tel.: ${row.patientPhone.trim()}` : null,
      row.patientEmail?.trim() ? `E-mail: ${row.patientEmail.trim()}` : null,
      row.patientCpf?.trim() ? `CPF: ${row.patientCpf.trim()}` : null,
      row.notes?.trim() ?? null,
    ]
      .filter(Boolean)
      .join('\n');
    return buildMovlyGoogleEvent({
      summary: `Consulta · ${row.patientName}`,
      description: description || undefined,
      startAt: row.startAt,
      endAt: row.endAt,
      appointmentId: row.id,
      unitId: row.unitId,
      reminders: buildGoogleEventReminders(conn),
    });
  }

  /** Cria ou atualiza um evento no Google para uma consulta Movly. */
  async upsertAppointmentOnGoogle(
    conn: ProfessionalCalendarConnection,
    accessToken: string,
    row: HealthAppointment,
    retryAfterMissing = false,
    opts?: {
      formerStartAt?: Date;
      formerEndAt?: Date;
      budget?: GoogleSyncWriteBudget;
    },
  ): Promise<boolean> {
    const budget = opts?.budget;
    if (budget && !budget.canWrite()) return false;
    const calendarId = conn.googleCalendarId ?? 'primary';
    const event = this.appointmentGooglePayload(row, conn);

    try {
      await this.removeGoogleSlotForAppointment(accessToken, calendarId, row);

      if (row.googleEventId && row.googleCalendarId === calendarId) {
        const existing = await getGoogleEvent(accessToken, calendarId, row.googleEventId);
        if (!existing) {
          row.googleEventId = null;
          row.googleCalendarId = null;
          await this.appointments.save(row);
        } else {
          await patchGoogleEvent(accessToken, calendarId, row.googleEventId, event);
          await this.removeGoogleSlotForAppointment(accessToken, calendarId, row);
          budget?.recordSuccess();
          await this.noteGoogleWriteResult(conn, true);
          if (opts?.formerStartAt && opts?.formerEndAt) {
            await this.publishFreedGradeSlotOnGoogle(
              conn,
              accessToken,
              calendarId,
              row,
              opts.formerStartAt,
              opts.formerEndAt,
              budget,
            );
          }
          return true;
        }
      }
      if (budget && !budget.canWrite()) return false;
      const created = await insertGoogleEvent(accessToken, calendarId, event);
      row.googleEventId = created.id ?? null;
      row.googleCalendarId = calendarId;
      await this.appointments.save(row);
      await this.removeGoogleSlotForAppointment(accessToken, calendarId, row);
      budget?.recordSuccess();
      await this.noteGoogleWriteResult(conn, true);
      if (opts?.formerStartAt && opts?.formerEndAt) {
        await this.publishFreedGradeSlotOnGoogle(
          conn,
          accessToken,
          calendarId,
          row,
          opts.formerStartAt,
          opts.formerEndAt,
          budget,
        );
      }
      return true;
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      budget?.recordError(raw);
      if (isGoogleEventNotFoundError(raw) && row.googleEventId && !retryAfterMissing) {
        row.googleEventId = null;
        row.googleCalendarId = null;
        await this.appointments.save(row);
        return this.upsertAppointmentOnGoogle(conn, accessToken, row, true, opts);
      }
      this.logger.warn(`upsert Google appointment ${row.id}: ${raw}`);
      const hint = isGoogleInsufficientScopeError(raw)
        ? 'Sem permissão para gravar no Google. Reconecte com escopo calendar.events.'
        : raw.slice(0, 450);
      await this.noteGoogleWriteResult(conn, false, hint);
      return false;
    }
  }

  private movlyGoogleSlotKey(unitId: string, occurrenceKey: string): string {
    return `${unitId}:${occurrenceKey}`;
  }

  private appointmentBoundsSaoPaulo(row: HealthAppointment): {
    date: string;
    startTime: string;
    endTime: string;
  } {
    const date = brazilYmd(row.startAt);
    const fmt = (d: Date) =>
      d
        .toLocaleTimeString('pt-BR', {
          timeZone: 'America/Sao_Paulo',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
        .trim();
    return { date, startTime: fmt(row.startAt), endTime: fmt(row.endAt) };
  }

  private async findGradeOccurrenceForAppointment(
    row: HealthAppointment,
  ): Promise<{ unitId: string; unitName: string; occ: ModalityOccurrence } | null> {
    const ctx = this.unitResolver.assertHealthUnit(row.unitId);
    if (!ctx) return null;
    const unit = await this.unitSchedule.unitWithSchedule(ctx.unit);
    const { date } = this.appointmentBoundsSaoPaulo(row);
    const appt: { startMs: number; endMs: number } = {
      startMs: row.startAt.getTime(),
      endMs: row.endAt.getTime(),
    };
    const occs = expandOccurrences(unit, date, date);
    const occ =
      occs.find((o) => {
        const slot = {
          startMs: parseIsoToMs(`${date}T${o.startTime}:00.000-03:00`),
          endMs: parseIsoToMs(`${date}T${o.endTime}:00.000-03:00`),
        };
        return intervalsOverlap(appt, slot);
      }) ?? null;
    if (!occ) return null;
    const unitName = unit.unitName?.trim() || row.unitId;
    return { unitId: row.unitId, unitName, occ };
  }

  private async syncAppointmentFromGoogleEvent(
    appt: HealthAppointment,
    ev: GoogleCalendarEvent,
    calendarId: string,
  ): Promise<void> {
    const interval = googleEventInterval(ev);
    if (!interval) return;

    const formerStart = new Date(appt.startAt);
    const formerEnd = new Date(appt.endAt);

    let dirty = false;
    if (appt.startAt.getTime() !== interval.start.getTime()) {
      appt.startAt = interval.start;
      dirty = true;
    }
    if (appt.endAt.getTime() !== interval.end.getTime()) {
      appt.endAt = interval.end;
      dirty = true;
    }
    if (ev.id && appt.googleEventId !== ev.id) {
      appt.googleEventId = ev.id;
      dirty = true;
    }
    if (!appt.googleCalendarId) {
      appt.googleCalendarId = calendarId;
      dirty = true;
    }
    if (!dirty) return;
    await this.appointments.save(appt);
    const timeChanged =
      formerStart.getTime() !== appt.startAt.getTime() ||
      formerEnd.getTime() !== appt.endAt.getTime();
    await this.liftPhantomCancelOverridesForAppointment(appt);
    if (timeChanged && (await this.isPrimaryGoogleConnectionForUser(appt.professionalUserId))) {
      const conn = await this.findGoogleConnectionForUsers([
        appt.professionalUserId,
        appt.createdByUserId,
      ]);
      if (conn?.refreshTokenEnc) {
        const accessToken = await this.oauth.getAccessToken(conn);
        const calendarId = conn.googleCalendarId ?? 'primary';
        await this.publishFreedGradeSlotOnGoogle(
          conn,
          accessToken,
          calendarId,
          appt,
          formerStart,
          formerEnd,
        );
      }
    }
  }

  private async isPrimaryGoogleConnectionForUser(userId: string): Promise<boolean> {
    const conn = await this.findPrimaryGoogleConnection(userId);
    return Boolean(conn?.refreshTokenEnc);
  }

  private async liftPhantomCancelOverridesForAppointment(row: HealthAppointment): Promise<void> {
    const match = await this.findGradeOccurrenceForAppointment(row);
    if (!match?.occ.slotTemplateId) return;
    await this.clearCancelOverrideForSlot(
      match.unitId,
      match.occ.occurrenceDate,
      match.occ.slotTemplateId,
    );
  }

  private async clearCancelOverrideForSlot(
    unitId: string,
    date: string,
    slotTemplateId: string,
  ): Promise<void> {
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) return;
    const schedule = await this.unitSchedule.getSchedule(unit.id, unit);
    const overrides = schedule.overrides.filter(
      (o) => !(o.kind === 'cancel' && o.date === date && o.slotTemplateId === slotTemplateId),
    );
    if (overrides.length === schedule.overrides.length) return;
    await this.unitSchedule.saveOverrides(unit, overrides);
  }

  private async hasConfirmedAppointmentOnSlotTemplate(
    unitId: string,
    date: string,
    slotTemplateId: string,
    template: { startTime: string; endTime: string },
    overrides: ModalitySlotOverride[],
  ): Promise<boolean> {
    const patch = overrides.find(
      (o) => o.kind === 'patch' && o.date === date && o.slotTemplateId === slotTemplateId,
    );
    const startTime = patch?.startTime ?? template.startTime;
    const endTime = patch?.endTime ?? template.endTime;
    const startAt = new Date(`${date}T${startTime}:00.000-03:00`);
    const endAt = new Date(`${date}T${endTime}:00.000-03:00`);
    const qb = this.appointments
      .createQueryBuilder('a')
      .where('a.unit_id = :unitId', { unitId })
      .andWhere('a.status IN (:...st)', { st: ['confirmed', 'checked_in'] })
      .andWhere('a.start_at < :endAt', { endAt })
      .andWhere('a.end_at > :startAt', { startAt });
    return (await qb.getCount()) > 0;
  }

  private async hasConfirmedAppointmentOnOccurrence(
    unitId: string,
    occ: ModalityOccurrence,
    excludeAppointmentId?: string,
  ): Promise<boolean> {
    const startAt = new Date(`${occ.occurrenceDate}T${occ.startTime}:00.000-03:00`);
    const endAt = new Date(`${occ.occurrenceDate}T${occ.endTime}:00.000-03:00`);
    const qb = this.appointments
      .createQueryBuilder('a')
      .where('a.unit_id = :unitId', { unitId })
      .andWhere('a.status IN (:...st)', { st: ['confirmed', 'checked_in'] })
      .andWhere('a.start_at < :endAt', { endAt })
      .andWhere('a.end_at > :startAt', { startAt });
    if (excludeAppointmentId) {
      qb.andWhere('a.id != :exclude', { exclude: excludeAppointmentId });
    }
    return (await qb.getCount()) > 0;
  }

  /** Remove slots amarelos no Google que colidem com a consulta (só fica o evento azul). */
  private async removeGoogleSlotForAppointment(
    accessToken: string,
    calendarId: string,
    row: HealthAppointment,
  ): Promise<void> {
    const { date } = this.appointmentBoundsSaoPaulo(row);
    const apptStart = row.startAt.getTime();
    const apptEnd = row.endAt.getTime();

    const match = await this.findGradeOccurrenceForAppointment(row);
    if (match) {
      const slotKey = this.movlyGoogleSlotKey(match.unitId, match.occ.occurrenceKey);
      const existing = await findGoogleEventBySlotKey(accessToken, calendarId, slotKey);
      if (existing?.id) {
        try {
          await deleteGoogleEvent(accessToken, calendarId, existing.id);
        } catch (e) {
          const raw = e instanceof Error ? e.message : String(e);
          this.logger.warn(`remove Google slot for appointment ${row.id}: ${raw.slice(0, 200)}`);
        }
      }
    }

    const dayMin = new Date(`${date}T00:00:00.000-03:00`).toISOString();
    const dayMax = new Date(`${date}T23:59:59.999-03:00`).toISOString();
    let dayEvents: GoogleCalendarEvent[] = [];
    try {
      dayEvents = await listGoogleEventsInRange(accessToken, calendarId, dayMin, dayMax);
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      this.logger.warn(`list Google day for slot remove ${row.id}: ${raw.slice(0, 200)}`);
      return;
    }

    for (const ev of dayEvents) {
      if (!ev.id || ev.status === 'cancelled') continue;
      if (movlyAppointmentIdFromEvent(ev)) continue;
      const composite = movlySlotKeyFromEvent(ev);
      if (!composite) continue;
      const parsed = parseMovlyGoogleSlotKey(composite);
      if (!parsed || parsed.unitId !== row.unitId) continue;
      const interval = googleEventInterval(ev);
      if (!interval) continue;
      if (interval.start.getTime() >= apptEnd || interval.end.getTime() <= apptStart) continue;
      try {
        await deleteGoogleEvent(accessToken, calendarId, ev.id);
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        this.logger.warn(`remove overlapping Google slot ${ev.id}: ${raw.slice(0, 200)}`);
      }
    }
  }

  /** Consulta cancelada: recria o slot amarelo na grade se o horário voltar a ficar livre. */
  async restoreGoogleSlotAfterCancelledAppointment(
    actorUserIds: string[],
    row: HealthAppointment,
  ): Promise<void> {
    return this.tryRestoreGoogleYellowSlot(
      actorUserIds,
      row,
      row.startAt,
      row.endAt,
    );
  }

  /** Reagendamento/cancelamento: publica uma única vaga amarela no horário liberado. */
  async restoreGoogleSlotAfterReschedule(
    actorUserIds: string[],
    row: HealthAppointment,
    formerStartAt: Date,
    formerEndAt: Date,
  ): Promise<void> {
    if (
      formerStartAt.getTime() === row.startAt.getTime() &&
      formerEndAt.getTime() === row.endAt.getTime()
    ) {
      return;
    }
    const conn = await this.findGoogleConnectionForUsers(actorUserIds);
    if (!conn?.refreshTokenEnc || !(await this.isPrimaryGoogleConnection(conn))) return;
    const calendarId = conn.googleCalendarId ?? 'primary';
    const accessToken = await this.oauth.getAccessToken(conn);
    await this.publishFreedGradeSlotOnGoogle(
      conn,
      accessToken,
      calendarId,
      row,
      formerStartAt,
      formerEndAt,
    );
  }

  private appointmentAtTime(row: HealthAppointment, startAt: Date, endAt: Date): HealthAppointment {
    return Object.assign(Object.create(Object.getPrototypeOf(row)) as HealthAppointment, row, {
      startAt,
      endAt,
    });
  }

  private weekdayKeyFromDate(date: string): string {
    const keys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const d = new Date(`${date}T12:00:00`);
    return keys[d.getDay()];
  }

  private async clearCancelOverrideMatchingAppointmentTime(probe: HealthAppointment): Promise<void> {
    const ctx = this.unitResolver.assertHealthUnit(probe.unitId);
    if (!ctx) return;
    const { date, startTime, endTime } = this.appointmentBoundsSaoPaulo(probe);
    const store = loadStore();
    const unit = store.units.find((u) => u.id === probe.unitId);
    if (!unit) return;
    const schedule = await this.unitSchedule.getSchedule(unit.id, unit);
    const dayKey = this.weekdayKeyFromDate(date);

    for (const template of schedule.templates) {
      if (!template.active || template.dayOfWeek !== dayKey) continue;
      const patch = schedule.overrides.find(
        (o) => o.kind === 'patch' && o.date === date && o.slotTemplateId === template.id,
      );
      const slotStart = patch?.startTime ?? template.startTime;
      const slotEnd = patch?.endTime ?? template.endTime;
      const matches =
        (slotStart === startTime && slotEnd === endTime) || slotStart === startTime;
      if (!matches) continue;
      await this.clearCancelOverrideForSlot(probe.unitId, date, template.id);
      return;
    }
  }

  private async tryRestoreGoogleYellowSlot(
    actorUserIds: string[],
    row: HealthAppointment,
    slotStartAt: Date,
    slotEndAt: Date,
    budget?: GoogleSyncWriteBudget,
  ): Promise<void> {
    if (budget && !budget.canWrite()) return;
    const conn = await this.findGoogleConnectionForUsers(actorUserIds);
    if (!conn?.refreshTokenEnc || !(await this.isPrimaryGoogleConnection(conn))) return;
    const calendarId = conn.googleCalendarId ?? 'primary';
    const accessToken = await this.oauth.getAccessToken(conn);
    await this.publishFreedGradeSlotOnGoogle(
      conn,
      accessToken,
      calendarId,
      row,
      slotStartAt,
      slotEndAt,
      budget,
    );
  }

  /** Horário liberado na grade → um evento amarelo canônico (sem duplicar/apagar tudo no sync). */
  private async publishFreedGradeSlotOnGoogle(
    conn: ProfessionalCalendarConnection,
    accessToken: string,
    calendarId: string,
    row: HealthAppointment,
    slotStartAt: Date,
    slotEndAt: Date,
    budget?: GoogleSyncWriteBudget,
  ): Promise<void> {
    if (budget && !budget.canWrite()) return;
    const probe = this.appointmentAtTime(row, slotStartAt, slotEndAt);
    await this.clearCancelOverrideMatchingAppointmentTime(probe);

    const match = await this.findGradeOccurrenceForAppointment(probe);
    if (!match?.occ.slotTemplateId && !match?.occ.overrideId) return;
    if (await this.hasConfirmedAppointmentOnOccurrence(match.unitId, match.occ, row.id)) {
      return;
    }

    try {
      await this.upsertMovlyYellowSlotOnGoogle(
        conn,
        accessToken,
        calendarId,
        match.unitId,
        match.unitName,
        match.occ,
        row.id,
        budget ? { budget, dayEventsCache: new Map() } : undefined,
      );
      await this.noteGoogleWriteResult(conn, true);
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      budget?.recordError(raw);
      this.logger.warn(`publish freed Google slot (${row.id}): ${raw.slice(0, 200)}`);
    }
  }

  private async gradeExpectsYellowSlotOnGoogle(parsed: ParsedMovlyGoogleSlotKey): Promise<boolean> {
    const ctx = this.unitResolver.assertHealthUnit(parsed.unitId);
    if (!ctx) return false;
    const unit = await this.unitSchedule.unitWithSchedule(ctx.unit);
    const occ = expandOccurrences(unit, parsed.occurrenceDate, parsed.occurrenceDate).find(
      (o) => o.slotTemplateId === parsed.slotTemplateId,
    );
    if (!occ) return false;
    return !(await this.hasConfirmedAppointmentOnOccurrence(parsed.unitId, occ));
  }

  private async upsertMovlyYellowSlotOnGoogle(
    conn: ProfessionalCalendarConnection,
    accessToken: string,
    calendarId: string,
    unitId: string,
    unitName: string,
    occ: ModalityOccurrence,
    excludeAppointmentId?: string,
    syncCtx?: Pick<GoogleSyncPullContext, 'budget' | 'dayEventsCache'>,
  ): Promise<void> {
    if (!occ.slotTemplateId && !occ.overrideId) return;
    if (await this.hasConfirmedAppointmentOnOccurrence(unitId, occ, excludeAppointmentId)) {
      return;
    }
    const budget = syncCtx?.budget;
    if (budget && !budget.canWrite()) return;

    const parsed: ParsedMovlyGoogleSlotKey = {
      unitId,
      occurrenceKey: occ.occurrenceKey,
      occurrenceDate: occ.occurrenceDate,
      slotTemplateId: occ.slotTemplateId ?? occ.overrideId ?? 'adhoc',
    };

    const payload = this.slotGooglePayload(unitId, unitName, occ, conn);
    const slotKey = this.movlyGoogleSlotKey(unitId, occ.occurrenceKey);
    let keepId: string | null = null;

    try {
      const existing = await findGoogleEventBySlotKey(accessToken, calendarId, slotKey);
      if (existing?.id && existing.status !== 'cancelled') {
        keepId = existing.id;
        if (!movlySlotEventMatches(existing, payload)) {
          if (budget && !budget.canWrite()) return;
          await patchGoogleEvent(accessToken, calendarId, existing.id, payload);
          budget?.recordSuccess();
          await delayMs(GOOGLE_SYNC_WRITE_DELAY_MS);
        }
      } else {
        if (budget && !budget.canWrite()) return;
        const created = await insertGoogleEvent(accessToken, calendarId, payload);
        keepId = created.id ?? null;
        budget?.recordSuccess();
        await delayMs(GOOGLE_SYNC_WRITE_DELAY_MS);
      }

      await this.dedupeMovlySlotEventsOnGoogle(
        accessToken,
        calendarId,
        conn,
        parsed,
        keepId,
        syncCtx,
      );
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      budget?.recordError(raw);
      if (isGoogleQuotaExceededError(raw)) {
        this.logger.warn(`upsert Google slot (${slotKey}): rate limit`);
        return;
      }
      throw e;
    }
  }

  /**
   * Google → Movly: horário de atendimento alterado ou removido no Google atualiza override do dia.
   * Só na conexão Google primária (calendário que publica os slots).
   */
  private async importGoogleSlotToStore(
    conn: ProfessionalCalendarConnection,
    compositeSlotKey: string,
    ev: GoogleCalendarEvent,
    google?: {
      accessToken: string;
      calendarId: string;
      pullCtx?: GoogleSyncPullContext;
    },
  ): Promise<void> {
    if (!(await this.isPrimaryGoogleConnection(conn))) return;

    const parsed = parseMovlyGoogleSlotKey(compositeSlotKey);
    if (!parsed) return;

    const allowedUnits = await this.unitResolver.resolveUnitIdsForCalendarUser(conn.userId);
    if (!allowedUnits.includes(parsed.unitId)) return;
    if (!this.unitResolver.assertHealthUnit(parsed.unitId)) return;

    const store = loadStore();
    const unit = store.units.find((u) => u.id === parsed.unitId);
    if (!unit) return;

    const schedule = await this.unitSchedule.getSchedule(unit.id, unit);
    const template = schedule.templates.find((t) => t.id === parsed.slotTemplateId);
    if (!template) return;

    const { occurrenceDate: date, slotTemplateId } = parsed;
    let overrides: ModalitySlotOverride[] = [...schedule.overrides];

    const sameSlot = (o: ModalitySlotOverride) =>
      o.date === date && o.slotTemplateId === slotTemplateId;

    if (ev.status === 'cancelled') {
      /* Evento amarelo removido no Google → volta à grade aqui (não «marcar como livre»). */
      overrides = overrides.filter((o) => !(o.kind === 'patch' && sameSlot(o)));
      overrides = overrides.filter((o) => !(o.kind === 'cancel' && sameSlot(o)));
      await this.unitSchedule.saveOverrides(unit, overrides);
      if (google && parsed) {
        try {
          if (await this.gradeExpectsYellowSlotOnGoogle(parsed)) {
            /* Pull não reenvia amarelo cancelado no Google — evita loop insert + rate limit. */
          } else {
            await this.deleteAllMovlyYellowSlotsForTemplate(
              google.accessToken,
              google.calendarId,
              conn,
              parsed,
              google.pullCtx,
            );
          }
        } catch (e) {
          this.logger.warn(
            `import cancelled slot Google ${compositeSlotKey}: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      return;
    }

    const times = googleEventTimesHm(ev);
    if (!times) return;

    if (
      await this.hasConfirmedAppointmentOnSlotTemplate(
        parsed.unitId,
        date,
        slotTemplateId,
        template,
        overrides,
      )
    ) {
      return;
    }

    overrides = overrides.filter((o) => !(o.kind === 'cancel' && sameSlot(o)));

    const unitWithSchedule = await this.unitSchedule.unitWithSchedule(
      this.unitSchedule.attachToUnit(unit, {
        templates: schedule.templates,
        overrides,
        instructors: schedule.instructors,
      }),
    );
    const occ = expandOccurrences(unitWithSchedule, date, date).find(
      (o) => o.slotTemplateId === slotTemplateId,
    );

    const currentStart = occ?.startTime ?? template.startTime;
    const currentEnd = occ?.endTime ?? template.endTime;
    const unitName = unit.unitName?.trim() || parsed.unitId;

    if (times.startTime === currentStart && times.endTime === currentEnd) {
      if (google && ev.id) {
        try {
          await this.dedupeMovlySlotEventsOnGoogle(
            google.accessToken,
            google.calendarId,
            conn,
            parsed,
            ev.id,
            google.pullCtx,
          );
        } catch (e) {
          this.logger.warn(
            `dedupe import slot ${compositeSlotKey}: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      return;
    }

    if (times.startTime === template.startTime && times.endTime === template.endTime) {
      overrides = overrides.filter((o) => !(o.kind === 'patch' && sameSlot(o)));
      await this.unitSchedule.saveOverrides(unit, overrides);
      if (google && ev.id) {
        try {
          await this.dedupeMovlySlotEventsOnGoogle(
            google.accessToken,
            google.calendarId,
            conn,
            parsed,
            ev.id,
            google.pullCtx,
          );
          await this.refreshMovlySlotEventOnGoogle(
            conn,
            google.accessToken,
            google.calendarId,
            parsed.unitId,
            unitName,
            template,
            date,
            times,
            ev.id,
            google.pullCtx?.budget,
          );
        } catch (e) {
          this.logger.warn(
            `import slot Google ${compositeSlotKey}: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      return;
    }

    const existingPatch = overrides.find((o) => o.kind === 'patch' && sameSlot(o));
    if (existingPatch) {
      existingPatch.startTime = times.startTime;
      existingPatch.endTime = times.endTime;
    } else {
      overrides.push({
        id: randomUUID(),
        date,
        kind: 'patch',
        slotTemplateId,
        modality: template.modality,
        instructorName: template.instructorName,
        startTime: times.startTime,
        endTime: times.endTime,
        capacity: template.capacity ?? 1,
      });
    }

    try {
      await this.unitSchedule.saveOverrides(unit, overrides);
      if (google && ev.id) {
        try {
          await this.dedupeMovlySlotEventsOnGoogle(
            google.accessToken,
            google.calendarId,
            conn,
            parsed,
            ev.id,
            google.pullCtx,
          );
          await this.refreshMovlySlotEventOnGoogle(
            conn,
            google.accessToken,
            google.calendarId,
            parsed.unitId,
            unitName,
            template,
            date,
            times,
            ev.id,
            google.pullCtx?.budget,
          );
        } catch (e) {
          this.logger.warn(
            `import slot patch Google ${compositeSlotKey}: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
    } catch (e) {
      this.logger.warn(
        `import Google slot ${compositeSlotKey}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** Remove duplicatas no Google (mesmo template + dia) e blocos «ocupado» órfãos. */
  private async listGoogleDayEventsCached(
    accessToken: string,
    calendarId: string,
    occurrenceDate: string,
    cache: Map<string, GoogleCalendarEvent[]>,
  ): Promise<GoogleCalendarEvent[]> {
    const cached = cache.get(occurrenceDate);
    if (cached) return cached;
    const dayMin = new Date(`${occurrenceDate}T00:00:00.000-03:00`).toISOString();
    const dayMax = new Date(`${occurrenceDate}T23:59:59.999-03:00`).toISOString();
    const dayEvents = await listGoogleEventsInRange(accessToken, calendarId, dayMin, dayMax);
    cache.set(occurrenceDate, dayEvents);
    return dayEvents;
  }

  private async dedupeMovlySlotEventsOnGoogle(
    accessToken: string,
    calendarId: string,
    conn: ProfessionalCalendarConnection,
    parsed: ParsedMovlyGoogleSlotKey,
    keepEventId: string | null,
    syncCtx?: Pick<GoogleSyncPullContext, 'budget' | 'dayEventsCache'>,
  ): Promise<void> {
    let dayEvents: GoogleCalendarEvent[] = [];
    try {
      dayEvents = syncCtx?.dayEventsCache
        ? await this.listGoogleDayEventsCached(
            accessToken,
            calendarId,
            parsed.occurrenceDate,
            syncCtx.dayEventsCache,
          )
        : await listGoogleEventsInRange(
            accessToken,
            calendarId,
            new Date(`${parsed.occurrenceDate}T00:00:00.000-03:00`).toISOString(),
            new Date(`${parsed.occurrenceDate}T23:59:59.999-03:00`).toISOString(),
          );
    } catch (e) {
      this.logger.warn(
        `dedupe slots ${parsed.occurrenceDate}: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }

    const matching: GoogleCalendarEvent[] = [];
    for (const other of dayEvents) {
      if (!other.id || other.status === 'cancelled') continue;
      const key = movlySlotKeyFromEvent(other);
      if (!key) continue;
      const p = parseMovlyGoogleSlotKey(key);
      if (
        !p ||
        p.unitId !== parsed.unitId ||
        p.occurrenceDate !== parsed.occurrenceDate ||
        p.slotTemplateId !== parsed.slotTemplateId
      ) {
        continue;
      }
      matching.push(other);
    }

    if (matching.length <= 1) return;

    const canonicalKey = this.movlyGoogleSlotKey(parsed.unitId, parsed.occurrenceKey);
    let keepId = keepEventId;
    if (keepId && !matching.some((ev) => ev.id === keepId)) {
      keepId = null;
    }
    if (!keepId) {
      keepId =
        matching.find((ev) => movlySlotKeyFromEvent(ev) === canonicalKey)?.id ??
        matching[0]?.id ??
        null;
    }

    const budget = syncCtx?.budget;
    for (const other of matching) {
      if (!other.id || other.id === keepId) continue;
      if (budget && !budget.canWrite()) break;
      try {
        await deleteGoogleEvent(accessToken, calendarId, other.id);
        await this.blocks.delete({ connectionId: conn.id, externalEventId: other.id });
        budget?.recordSuccess();
        await delayMs(GOOGLE_SYNC_WRITE_DELAY_MS);
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        budget?.recordError(raw);
        if (!isGoogleQuotaExceededError(raw)) {
          this.logger.warn(`dedupe delete ${other.id}: ${raw}`);
        }
      }
    }
  }

  private async deleteAllMovlyYellowSlotsForTemplate(
    accessToken: string,
    calendarId: string,
    conn: ProfessionalCalendarConnection,
    parsed: ParsedMovlyGoogleSlotKey,
    syncCtx?: Pick<GoogleSyncPullContext, 'budget' | 'dayEventsCache'>,
  ): Promise<void> {
    let dayEvents: GoogleCalendarEvent[] = [];
    try {
      dayEvents = syncCtx?.dayEventsCache
        ? await this.listGoogleDayEventsCached(
            accessToken,
            calendarId,
            parsed.occurrenceDate,
            syncCtx.dayEventsCache,
          )
        : await listGoogleEventsInRange(
            accessToken,
            calendarId,
            new Date(`${parsed.occurrenceDate}T00:00:00.000-03:00`).toISOString(),
            new Date(`${parsed.occurrenceDate}T23:59:59.999-03:00`).toISOString(),
          );
    } catch {
      return;
    }
    const budget = syncCtx?.budget;
    for (const other of dayEvents) {
      if (!other.id || other.status === 'cancelled') continue;
      if (budget && !budget.canWrite()) break;
      const key = movlySlotKeyFromEvent(other);
      if (!key) continue;
      const p = parseMovlyGoogleSlotKey(key);
      if (
        !p ||
        p.unitId !== parsed.unitId ||
        p.occurrenceDate !== parsed.occurrenceDate ||
        p.slotTemplateId !== parsed.slotTemplateId
      ) {
        continue;
      }
      try {
        await deleteGoogleEvent(accessToken, calendarId, other.id);
        await this.blocks.delete({ connectionId: conn.id, externalEventId: other.id });
        budget?.recordSuccess();
        await delayMs(GOOGLE_SYNC_WRITE_DELAY_MS);
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        budget?.recordError(raw);
      }
    }
  }

  /** Atualiza `movlySlotKey` e horários no evento canônico após import (evita registro fantasma). */
  private async refreshMovlySlotEventOnGoogle(
    conn: ProfessionalCalendarConnection,
    accessToken: string,
    calendarId: string,
    unitId: string,
    unitName: string,
    template: { id: string; modality: string; instructorName?: string; capacity: number },
    date: string,
    times: { startTime: string; endTime: string },
    eventId: string,
    budget?: GoogleSyncWriteBudget,
  ): Promise<void> {
    if (budget && !budget.canWrite()) return;
    const occurrenceKey = buildOccurrenceKey({
      occurrenceDate: date,
      startTime: times.startTime,
      endTime: times.endTime,
      modality: template.modality,
      slotTemplateId: template.id,
    });
    const occ: ModalityOccurrence = {
      occurrenceKey,
      occurrenceDate: date,
      startTime: times.startTime,
      endTime: times.endTime,
      modality: template.modality,
      slotTemplateId: template.id,
      instructorName: template.instructorName,
      capacity: template.capacity ?? 1,
    };
    const payload = this.slotGooglePayload(unitId, unitName, occ, conn);
    try {
      const existing = await getGoogleEvent(accessToken, calendarId, eventId);
      if (existing && movlySlotEventMatches(existing, payload)) return;
      await patchGoogleEvent(accessToken, calendarId, eventId, payload);
      budget?.recordSuccess();
      await delayMs(GOOGLE_SYNC_WRITE_DELAY_MS);
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      budget?.recordError(raw);
      if (!isGoogleQuotaExceededError(raw)) {
        this.logger.warn(`refresh Google slot meta ${eventId}: ${raw.slice(0, 200)}`);
      }
    }
  }

  private slotGooglePayload(
    unitId: string,
    unitName: string,
    occ: ModalityOccurrence,
    conn?: ProfessionalCalendarConnection,
  ): GoogleCalendarEvent {
    const startAt = new Date(`${occ.occurrenceDate}T${occ.startTime}:00.000-03:00`);
    const endAt = new Date(`${occ.occurrenceDate}T${occ.endTime}:00.000-03:00`);
    const modality = occ.modality?.trim() || 'Atendimento';
    const instructor = occ.instructorName?.trim();
    const description = [
      'Horário de atendimento na agenda Movly (disponível para agendamentos).',
      instructor ? `Profissional: ${instructor}` : null,
      unitName?.trim() ? `Unidade: ${unitName.trim()}` : null,
    ]
      .filter(Boolean)
      .join('\n');
    return buildMovlySlotGoogleEvent({
      summary: `Atendimento · ${modality}`,
      description,
      startAt,
      endAt,
      slotKey: this.movlyGoogleSlotKey(unitId, occ.occurrenceKey),
      unitId,
      reminders: buildGoogleEventReminders(conn),
    });
  }

  /** Slots da grade Movly → eventos no Google (conta primária). */
  async pushOutboundAvailabilitySlots(
    conn: ProfessionalCalendarConnection,
    accessToken: string,
  ): Promise<void> {
    const calendarId = conn.googleCalendarId ?? 'primary';
    const windowStart = new Date(Date.now() - GOOGLE_SLOT_PUSH_WINDOW_BACK_DAYS * 86400000);
    const windowEnd = new Date(Date.now() + GOOGLE_SLOT_PUSH_WINDOW_FORWARD_DAYS * 86400000);
    const from = brazilYmd(windowStart);
    const to = brazilYmd(windowEnd);

    const unitIds = await this.unitResolver.resolveUnitIdsForCalendarUser(conn.userId);
    const expectedKeys = new Set<string>();
    const toPush: { unitId: string; unitName: string; occ: ModalityOccurrence }[] = [];

    for (const unitId of unitIds) {
      const ctx = this.unitResolver.assertHealthUnit(unitId);
      if (!ctx) continue;
      const unit = await this.unitSchedule.unitWithSchedule(ctx.unit);
      const unitName = unit.unitName?.trim() || unitId;
      for (const occ of expandOccurrences(unit, from, to)) {
        if (await this.hasConfirmedAppointmentOnOccurrence(unitId, occ)) continue;
        const key = this.movlyGoogleSlotKey(unitId, occ.occurrenceKey);
        expectedKeys.add(key);
        toPush.push({ unitId, unitName, occ });
      }
    }

    const rangeMin = windowStart.toISOString();
    const rangeMax = windowEnd.toISOString();
    let rangeEvents: GoogleCalendarEvent[] = [];
    try {
      rangeEvents = await listGoogleEventsInRange(accessToken, calendarId, rangeMin, rangeMax);
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      this.logger.warn(`list Google for slots ${conn.id}: ${raw}`);
      await this.noteGoogleWriteResult(
        conn,
        false,
        isGoogleInsufficientScopeError(raw)
          ? 'Sem permissão para gravar no Google. Reconecte com escopo calendar.events.'
          : raw.slice(0, 450),
      );
      return;
    }

    const eventBySlotKey = new Map<string, GoogleCalendarEvent>();
    for (const ev of rangeEvents) {
      const key = movlySlotKeyFromEvent(ev);
      if (key && ev.id && ev.status !== 'cancelled') eventBySlotKey.set(key, ev);
    }

    let writes = 0;
    let pushErrors = 0;
    let pushOk = 0;
    let quotaStop = false;

    const canWrite = () => writes < GOOGLE_SLOT_PUSH_MAX_WRITES_PER_RUN && !quotaStop;

    for (const row of toPush) {
      if (!canWrite()) break;
      const key = this.movlyGoogleSlotKey(row.unitId, row.occ.occurrenceKey);
      if (eventBySlotKey.has(key)) continue;

      try {
        await this.upsertMovlyYellowSlotOnGoogle(
          conn,
          accessToken,
          calendarId,
          row.unitId,
          row.unitName,
          row.occ,
        );
        writes += 1;
        const synced = await findGoogleEventBySlotKey(accessToken, calendarId, key);
        if (synced?.id) eventBySlotKey.set(key, synced);
        pushOk += 1;
        await delayMs(120);
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        pushErrors += 1;
        if (isGoogleQuotaExceededError(raw)) quotaStop = true;
        this.logger.warn(`insert Google slot ${key}: ${raw.slice(0, 200)}`);
      }
    }

    for (const ev of rangeEvents) {
      if (!canWrite()) break;
      const key = movlySlotKeyFromEvent(ev);
      if (!key || !ev.id || ev.status === 'cancelled') continue;
      if (expectedKeys.has(key)) continue;
      try {
        await deleteGoogleEvent(accessToken, calendarId, ev.id);
        writes += 1;
        pushOk += 1;
        await delayMs(120);
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        pushErrors += 1;
        if (isGoogleQuotaExceededError(raw)) quotaStop = true;
        this.logger.warn(`delete stale Google slot ${key}: ${raw.slice(0, 200)}`);
      }
    }

    const truncated =
      writes >= GOOGLE_SLOT_PUSH_MAX_WRITES_PER_RUN ||
      toPush.length > eventBySlotKey.size + pushOk;

    if (pushErrors > 0 || truncated || quotaStop) {
      const parts: string[] = [];
      if (quotaStop) parts.push('Google: limite de requisições; tente de novo em 1 minuto.');
      if (truncated) parts.push('Envio de horários em lotes; reconecte ou sincronize de novo mais tarde.');
      if (pushErrors > 0 && !quotaStop) {
        parts.push(`Horários Movly: ${pushOk} ok; ${pushErrors} falha(s).`);
      }
      const prev = conn.lastError?.trim();
      conn.lastError = prev ? `${prev} ${parts.join(' ')}` : parts.join(' ');
      await this.connections.save(conn);
    } else if (pushOk > 0) {
      await this.noteGoogleWriteResult(conn, true);
    }
  }

  private async googleConnectionsForUnitSync(
    userId: string,
    unitId: string,
  ): Promise<ProfessionalCalendarConnection[]> {
    const proIds = await this.unitResolver.resolveProfessionalUserIdsForUnit(unitId);
    const userIds = [...new Set([userId.trim(), ...proIds].filter(Boolean))];
    const out: ProfessionalCalendarConnection[] = [];
    const seen = new Set<string>();
    for (const uid of userIds) {
      const rows = await this.listGoogleConnectionsForUser(uid);
      for (const row of rows) {
        if (!row.refreshTokenEnc || seen.has(row.id)) continue;
        seen.add(row.id);
        out.push(row);
      }
    }
    return out;
  }

  private async deleteMovlySlotEventOnGoogle(
    conn: ProfessionalCalendarConnection,
    accessToken: string,
    unitId: string,
    occurrenceDate: string,
    slotKey: string,
  ): Promise<boolean> {
    const calendarId = conn.googleCalendarId ?? 'primary';
    const byKey = await findGoogleEventBySlotKey(accessToken, calendarId, slotKey);
    if (byKey?.id) {
      await deleteGoogleEvent(accessToken, calendarId, byKey.id);
      return true;
    }

    const dayStart = new Date(`${occurrenceDate}T00:00:00-03:00`).toISOString();
    const dayEnd = new Date(`${occurrenceDate}T23:59:59-03:00`).toISOString();
    const events = await listGoogleEventsInRange(accessToken, calendarId, dayStart, dayEnd);
    let deleted = false;
    for (const ev of events) {
      if (ev.status === 'cancelled') continue;
      if (movlyAppointmentIdFromEvent(ev)) continue;
      if (movlySlotKeyFromEvent(ev) !== slotKey) continue;
      if (!ev.id) continue;
      await deleteGoogleEvent(accessToken, calendarId, ev.id);
      deleted = true;
    }
    return deleted;
  }

  /** Bloqueio/liberação de um horário na grade → remove ou recria o evento no Google (conta primária). */
  async syncAvailabilitySlotOnGoogle(
    userId: string,
    unitId: string,
    occurrenceDate: string,
    ref: {
      slotTemplateId?: string;
      overrideId?: string;
      occurrenceKey?: string;
      removeFromGoogle?: boolean;
    },
  ): Promise<{
    action: 'upserted' | 'deleted' | 'skipped';
    googleSynced: boolean;
    errorMessage?: string;
  }> {
    const ctx = this.unitResolver.assertHealthUnit(unitId);
    if (!ctx) return { action: 'skipped', googleSynced: false };

    const conns = await this.googleConnectionsForUnitSync(userId, unitId);
    if (!conns.length) {
      return { action: 'skipped', googleSynced: false };
    }

    const slotTemplateId = ref.slotTemplateId?.trim();
    const overrideId = ref.overrideId?.trim();
    if (!slotTemplateId && !overrideId) {
      return { action: 'skipped', googleSynced: false };
    }

    const unit = await this.unitSchedule.unitWithSchedule(ctx.unit);
    const occs = expandOccurrences(unit, occurrenceDate, occurrenceDate);
    const occ =
      (overrideId
        ? occs.find((o) => o.overrideId === overrideId)
        : undefined) ??
      (slotTemplateId ? occs.find((o) => o.slotTemplateId === slotTemplateId) : undefined);
    const occurrenceKey =
      ref.occurrenceKey?.trim() ||
      occ?.occurrenceKey ||
      (slotTemplateId
        ? occurrenceKeyForTemplateOnDate(unit, occurrenceDate, slotTemplateId)
        : null);
    if (!occurrenceKey) return { action: 'skipped', googleSynced: false };

    const unitName = unit.unitName?.trim() || unitId;
    const primaryConn = conns[0]!;
    const mustDelete = ref.removeFromGoogle === true || !occ;

    if (occ && !mustDelete) {
      try {
        const accessToken = await this.oauth.getAccessToken(primaryConn);
        const calendarId = primaryConn.googleCalendarId ?? 'primary';
        await this.upsertMovlyYellowSlotOnGoogle(
          primaryConn,
          accessToken,
          calendarId,
          unitId,
          unitName,
          occ,
        );
        await this.noteGoogleWriteResult(primaryConn, true);
        return { action: 'upserted', googleSynced: true };
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        const slotKey = this.movlyGoogleSlotKey(unitId, occurrenceKey);
        this.logger.warn(`sync slot Google upsert ${slotKey}: ${raw}`);
        const hint = isGoogleInsufficientScopeError(raw)
          ? 'Sem permissão para gravar no Google. Reconecte com escopo calendar.events.'
          : raw.slice(0, 450);
        await this.noteGoogleWriteResult(primaryConn, false, hint);
        return { action: 'skipped', googleSynced: false, errorMessage: hint };
      }
    }

    const slotKey = this.movlyGoogleSlotKey(unitId, occurrenceKey);
    let deletedAny = false;
    let hardFailure = false;
    let lastError = '';
    for (const conn of conns) {
      try {
        const accessToken = await this.oauth.getAccessToken(conn);
        const removed = await this.deleteMovlySlotEventOnGoogle(
          conn,
          accessToken,
          unitId,
          occurrenceDate,
          slotKey,
        );
        if (removed) deletedAny = true;
        await this.noteGoogleWriteResult(conn, true);
      } catch (e) {
        hardFailure = true;
        const raw = e instanceof Error ? e.message : String(e);
        this.logger.warn(`sync slot Google delete ${slotKey} conn ${conn.id}: ${raw}`);
        const hint = isGoogleInsufficientScopeError(raw)
          ? 'Sem permissão para gravar no Google. Reconecte com escopo calendar.events.'
          : raw.slice(0, 450);
        lastError = hint;
        await this.noteGoogleWriteResult(conn, false, hint);
      }
    }

    if (hardFailure && !deletedAny) {
      return {
        action: 'skipped',
        googleSynced: false,
        errorMessage:
          lastError ||
          'Não foi possível remover o horário no Google. Reconecte em Calendários.',
      };
    }
    return { action: 'deleted', googleSynced: true };
  }

  /** Envia consultas Movly pendentes e remove canceladas do Google (mesma conexão). */
  async pushOutboundAppointments(
    conn: ProfessionalCalendarConnection,
    accessToken: string,
    budget?: GoogleSyncWriteBudget,
  ): Promise<void> {
    const windowStart = new Date(Date.now() - 30 * 86400000);
    const windowEnd = new Date(Date.now() + 400 * 86400000);
    const unitIds = await this.unitResolver.resolveUnitIdsForCalendarUser(conn.userId);

    const qb = this.appointments
      .createQueryBuilder('a')
      .where('a.end_at > :windowStart', { windowStart })
      .andWhere('a.start_at < :windowEnd', { windowEnd });

    if (unitIds.length > 0) {
      qb.andWhere(
        new Brackets((inner) => {
          inner.where('a.unit_id IN (:...unitIds)', { unitIds });
          inner.orWhere('a.professional_user_id = :userId', { userId: conn.userId });
          inner.orWhere('a.created_by_user_id = :userId', { userId: conn.userId });
        }),
      );
    } else {
      qb.andWhere(
        new Brackets((inner) => {
          inner.where('a.professional_user_id = :userId', { userId: conn.userId });
          inner.orWhere('a.created_by_user_id = :userId', { userId: conn.userId });
        }),
      );
    }

    const rows = await qb.getMany();

    let pushErrors = 0;
    let pushOk = 0;
    for (const row of rows) {
      if (budget?.quotaStop) break;
      if (row.status === 'cancelled') {
        if (row.googleEventId && row.googleCalendarId && (!budget || budget.canWrite())) {
          try {
            await deleteGoogleEvent(accessToken, row.googleCalendarId, row.googleEventId);
            row.googleEventId = null;
            row.googleCalendarId = null;
            await this.appointments.save(row);
            budget?.recordSuccess();
            await delayMs(GOOGLE_SYNC_WRITE_DELAY_MS);
          } catch (e) {
            pushErrors += 1;
            const raw = e instanceof Error ? e.message : String(e);
            budget?.recordError(raw);
            this.logger.warn(`delete cancelled on Google ${row.id}: ${raw}`);
          }
        }
        if (!budget || budget.canWrite()) {
          await this.tryRestoreGoogleYellowSlot(
            [row.professionalUserId, row.createdByUserId, conn.userId],
            row,
            row.startAt,
            row.endAt,
            budget,
          );
        }
        continue;
      }

      if (row.status !== 'confirmed' && row.status !== 'checked_in') continue;
      if (budget && !budget.canWrite()) break;

      const ok = await this.upsertAppointmentOnGoogle(conn, accessToken, row, false, { budget });
      if (!ok) pushErrors += 1;
      else {
        pushOk += 1;
        await delayMs(GOOGLE_SYNC_WRITE_DELAY_MS);
      }
    }

    if (budget?.quotaStop) {
      conn.lastError =
        'Google: limite de requisições; aguarde ~1 minuto e sincronize de novo.';
      await this.connections.save(conn);
      return;
    }

    if (pushErrors > 0) {
      conn.lastError = `Enviadas ao Google: ${pushOk}; falhas: ${pushErrors}. Veja permissão calendar.events.`;
      await this.connections.save(conn);
    } else if (pushOk > 0) {
      conn.lastError = null;
      await this.connections.save(conn);
    }
  }

  async noteGoogleWriteResult(
    connection: ProfessionalCalendarConnection,
    ok: boolean,
    errorMessage?: string,
  ) {
    if (ok) {
      connection.lastError = null;
      connection.status = 'active';
    } else if (errorMessage) {
      connection.lastError = errorMessage.slice(0, 500);
      if (isGoogleInsufficientScopeError(errorMessage)) {
        connection.status = 'error';
      }
    }
    await this.connections.save(connection);
  }
}

function brazilYmd(date: Date): string {
  return date.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}