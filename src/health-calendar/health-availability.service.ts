import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, MoreThan, Repository } from 'typeorm';
import { loadStore } from '../partner/store';
import {
  cancelledTemplateSlotsForDate,
  expandOccurrences,
  type ModalityOccurrence,
} from '../partner/modalitySchedule';
import { UnitScheduleService } from '../partner/unit-schedule.service';
import {
  dateKeyInBrazil,
  intervalsOverlap,
  mergeIntervals,
  parseIsoToMs,
  timeHmInBrazil,
  type TimeInterval,
} from './calendar-interval.util';
import {
  isMovlyPublishedAvailabilityBlock,
  modalityFromMovlyAvailabilityBlock,
} from './external-calendar-block.util';
import { ExternalCalendarBlock } from './external-calendar-block.entity';
import { HealthAppointment } from './health-appointment.entity';
import { consultationCheckInWindow } from '../partner/consultationCheckInWindow';
import { HealthCalendarUnitResolver } from './health-calendar-unit.util';
import { GoogleCalendarSyncService } from './google-calendar-sync.service';
import { IcalSubscriptionService } from './ical-subscription.service';
import { ProfessionalCalendarConnection } from './professional-calendar-connection.entity';

export type FreeSlotDto = {
  occurrenceDate: string;
  startTime: string;
  endTime: string;
  modality: string;
  slotTemplateId?: string;
  overrideId?: string;
};

export type CalendarEventDto =
  | {
      kind: 'slot';
      occurrenceDate: string;
      startTime: string;
      endTime: string;
      modality: string;
      capacity: number;
      booked: number;
    }
  | {
      kind: 'appointment';
      id: string;
      startAt: string;
      endAt: string;
      patientName: string;
      specialty: string;
      status: string;
      /** Consulta paga no app (estorno automático se não houver check-in). */
      paid?: boolean;
      /** Janela de leitura do QR (1 h antes do início até 1 h após o fim). */
      checkInOpensAt?: string;
      checkInClosesAt?: string;
    }
  | {
      kind: 'external_busy';
      id: string;
      startAt: string;
      endAt: string;
      label: string;
      description: string | null;
      location: string | null;
      source: 'google' | 'ical';
    };

@Injectable()
export class HealthAvailabilityService {
  constructor(
    private readonly unitSchedule: UnitScheduleService,
    private readonly unitResolver: HealthCalendarUnitResolver,
    private readonly googleSync: GoogleCalendarSyncService,
    private readonly ical: IcalSubscriptionService,
    @InjectRepository(HealthAppointment)
    private readonly appointments: Repository<HealthAppointment>,
    @InjectRepository(ExternalCalendarBlock)
    private readonly blocks: Repository<ExternalCalendarBlock>,
    @InjectRepository(ProfessionalCalendarConnection)
    private readonly connections: Repository<ProfessionalCalendarConnection>,
  ) {}

  async listCalendarEvents(
    unitId: string,
    from: string,
    to: string,
    opts?: { forceSync?: boolean; syncEnterDay?: string; viewerUserId?: string },
  ): Promise<CalendarEventDto[]> {
    const ctx = this.unitResolver.assertHealthUnit(unitId);
    if (!ctx) return [];

    const professionalUserIds = await this.calendarUserIdsForUnit(
      unitId,
      opts?.viewerUserId,
    );
    if (professionalUserIds.length) {
      await this.refreshExternalCalendarsIfStale(professionalUserIds, {
        forceSync: opts?.forceSync === true,
        syncEnterDay: opts?.syncEnterDay,
      });
    }
    const store = loadStore();
    const unit = await this.unitSchedule.unitWithSchedule(ctx.unit);
    const occurrences = expandOccurrences(unit, from, to);

    const { fromDate, toDate } = brazilDateRangeBounds(from, to);

    // no_show entra só para a agenda mostrar "não realizada · estornada"; não ocupa vaga.
    const appts = await this.appointments.find({
      where: {
        unitId,
        status: In(['confirmed', 'checked_in', 'no_show']),
        startAt: LessThan(toDate),
        endAt: MoreThan(fromDate),
      },
      order: { startAt: 'ASC' },
    });
    const occupyingAppts = appts.filter((a) => a.status !== 'no_show');

    const external =
      professionalUserIds.length > 0
        ? await this.blocks.find({
            where: {
              professionalUserId: In(professionalUserIds),
              startAt: LessThan(toDate),
              endAt: MoreThan(fromDate),
            },
          })
        : [];

    const events: CalendarEventDto[] = [];

    for (const occ of occurrences) {
      const booked = this.countOverlappingAppointments(occupyingAppts, occ);
      events.push({
        kind: 'slot',
        occurrenceDate: occ.occurrenceDate,
        startTime: occ.startTime,
        endTime: occ.endTime,
        modality: occ.modality,
        capacity: occ.capacity,
        booked,
      });
    }

    for (const a of appts) {
      events.push({
        kind: 'appointment',
        id: a.id,
        startAt: a.startAt.toISOString(),
        endAt: a.endAt.toISOString(),
        patientName: a.patientName,
        specialty: a.specialty,
        status: a.status,
        paid: Boolean(a.connectOneTimePaymentId?.trim()),
        checkInOpensAt: consultationCheckInWindow(a.startAt, a.endAt).opensAt.toISOString(),
        checkInClosesAt: consultationCheckInWindow(a.startAt, a.endAt).closesAt.toISOString(),
      });
    }

    await this.purgeMirroredMovlyAvailabilityBlocks(external);

    for (const b of external) {
      if (isMovlyPublishedAvailabilityBlock(b)) continue;
      events.push({
        kind: 'external_busy',
        id: b.id,
        startAt: b.startAt.toISOString(),
        endAt: b.endAt.toISOString(),
        label: b.title?.trim() || 'Sem título',
        description: b.description?.trim() || null,
        location: b.location?.trim() || null,
        source: b.source,
      });
    }

    return events;
  }

  async listFreeSlots(
    unitId: string,
    from: string,
    to: string,
    excludeAppointmentId?: string,
  ): Promise<FreeSlotDto[]> {
    const ctx = this.unitResolver.assertHealthUnit(unitId);
    if (!ctx) return [];

    const professionalUserIds = await this.unitResolver.resolveProfessionalUserIdsForUnit(unitId);
    const unit = await this.unitSchedule.unitWithSchedule(ctx.unit);
    const occurrences = expandOccurrences(unit, from, to);

    const { fromDate, toDate } = brazilDateRangeBounds(from, to);

    const appts = await this.appointments.find({
      where: {
        unitId,
        status: In(['confirmed', 'checked_in']),
        startAt: LessThan(toDate),
        endAt: MoreThan(fromDate),
      },
    });
    const apptsForBusy = excludeAppointmentId
      ? appts.filter((a) => a.id !== excludeAppointmentId)
      : appts;

    const external =
      professionalUserIds.length > 0
        ? await this.blocks.find({
            where: {
              professionalUserId: In(professionalUserIds),
              startAt: LessThan(toDate),
              endAt: MoreThan(fromDate),
            },
          })
        : [];

    await this.purgeMirroredMovlyAvailabilityBlocks(external);

    const blockingExternal = external.filter((b) => !isMovlyPublishedAvailabilityBlock(b));
    const movlyAvailabilityExternal = external.filter((b) => isMovlyPublishedAvailabilityBlock(b));

    const apptIntervals = apptsForBusy.map((a) => ({
      startMs: a.startAt.getTime(),
      endMs: a.endAt.getTime(),
    }));
    const blockingIntervals = blockingExternal.map((b) => ({
      startMs: b.startAt.getTime(),
      endMs: b.endAt.getTime(),
    }));

    const free: FreeSlotDto[] = [];
    const seenKeys = new Set<string>();

    const pushFree = (row: FreeSlotDto) => {
      const key = `${row.occurrenceDate}|${row.startTime}|${row.endTime}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      free.push(row);
    };

    for (const occ of occurrences) {
      const slot = occurrenceToInterval(occ);
      const bookedAppts = apptIntervals.filter((b) => intervalsOverlap(slot, b)).length;
      if (bookedAppts >= occ.capacity) continue;
      const hasBlockingExternal = blockingIntervals.some((b) => intervalsOverlap(slot, b));
      if (hasBlockingExternal && occ.capacity <= 1) continue;
      pushFree({
        occurrenceDate: occ.occurrenceDate,
        startTime: occ.startTime,
        endTime: occ.endTime,
        modality: occ.modality,
        slotTemplateId: occ.slotTemplateId,
        overrideId: occ.overrideId,
      });
    }

    const defaultModality = unit.modalities?.[0]?.trim() || 'Atendimento';

    for (const b of movlyAvailabilityExternal) {
      const interval = { startMs: b.startAt.getTime(), endMs: b.endAt.getTime() };
      if (apptIntervals.some((a) => intervalsOverlap(interval, a))) continue;
      if (blockingIntervals.some((x) => intervalsOverlap(interval, x))) continue;
      const date = dateKeyInBrazil(b.startAt.getTime());
      if (date < from || date > to) continue;
      pushFree({
        occurrenceDate: date,
        startTime: timeHmInBrazil(b.startAt.getTime()),
        endTime: timeHmInBrazil(b.endAt.getTime()),
        modality: modalityFromMovlyAvailabilityBlock(b) || defaultModality,
      });
    }

    for (let cursor = from; cursor <= to; cursor = addDaysYmd(cursor, 1)) {
      const openRows = this.openWindowSlotsForDay(
        unit,
        cursor,
        occurrences.filter((o) => o.occurrenceDate === cursor),
        apptIntervals,
        blockingIntervals,
        defaultModality,
      );
      for (const row of openRows) pushFree(row);
    }

    free.sort((a, b) =>
      a.occurrenceDate.localeCompare(b.occurrenceDate) ||
      a.startTime.localeCompare(b.startTime),
    );
    return free;
  }

  async hasConflict(
    professionalUserId: string,
    unitId: string,
    startAt: Date,
    endAt: Date,
    excludeAppointmentId?: string,
  ): Promise<boolean> {
    const interval: TimeInterval = { startMs: startAt.getTime(), endMs: endAt.getTime() };

    const apptWhere: Record<string, unknown> = {
      unitId,
      status: In(['confirmed', 'checked_in']),
      startAt: LessThan(endAt),
      endAt: MoreThan(startAt),
    };
    const appts = await this.appointments.find({ where: apptWhere });
    for (const a of appts) {
      if (excludeAppointmentId && a.id === excludeAppointmentId) continue;
      if (intervalsOverlap(interval, { startMs: a.startAt.getTime(), endMs: a.endAt.getTime() })) {
        return true;
      }
    }

    const blocks = await this.blocks.find({
      where: {
        professionalUserId,
        startAt: LessThan(endAt),
        endAt: MoreThan(startAt),
      },
    });
    for (const b of blocks) {
      if (isMovlyPublishedAvailabilityBlock(b)) continue;
      if (intervalsOverlap(interval, { startMs: b.startAt.getTime(), endMs: b.endAt.getTime() })) {
        return true;
      }
    }
    return false;
  }

  private openWindowSlotsForDay(
    unit: Awaited<ReturnType<UnitScheduleService['unitWithSchedule']>>,
    date: string,
    dayOccurrences: ModalityOccurrence[],
    apptIntervals: TimeInterval[],
    blockingIntervals: TimeInterval[],
    defaultModality: string,
  ): FreeSlotDto[] {
    const minOpenMs = 10 * 60 * 1000;
    const dayStart = parseIsoToMs(`${date}T00:00:00-03:00`);
    const dayEnd = dayStart + 86400000;
    let viewStart = parseIsoToMs(`${date}T06:00:00-03:00`);
    let viewEnd = parseIsoToMs(`${date}T22:00:00-03:00`);

    const cancelled = cancelledTemplateSlotsForDate(unit, date);
    const occupied: TimeInterval[] = [
      ...dayOccurrences.map((o) => occurrenceToInterval(o)),
      ...cancelled.map((o) => occurrenceToInterval(o)),
      ...apptIntervals.filter((a) => a.startMs < dayEnd && a.endMs > dayStart),
      ...blockingIntervals.filter((a) => a.startMs < dayEnd && a.endMs > dayStart),
    ];
    const merged = mergeIntervals(occupied);
    for (const block of merged) {
      viewStart = Math.min(viewStart, block.startMs);
      viewEnd = Math.max(viewEnd, block.endMs);
    }
    viewStart = Math.max(viewStart, dayStart);
    viewEnd = Math.min(Math.max(viewEnd, viewStart + 60 * 60 * 1000), dayEnd);

    const gaps: TimeInterval[] = [];
    let cursor = viewStart;
    for (const block of merged) {
      if (block.startMs > cursor) {
        gaps.push({ startMs: cursor, endMs: block.startMs });
      }
      cursor = Math.max(cursor, block.endMs);
    }
    if (cursor < viewEnd) {
      gaps.push({ startMs: cursor, endMs: viewEnd });
    }

    const out: FreeSlotDto[] = [];
    for (const gap of gaps) {
      if (gap.endMs - gap.startMs < minOpenMs) continue;
      const clippedStart = Math.max(gap.startMs, dayStart);
      const clippedEnd = Math.min(gap.endMs, dayEnd);
      if (clippedEnd - clippedStart < minOpenMs) continue;
      out.push({
        occurrenceDate: date,
        startTime: timeHmInBrazil(clippedStart),
        endTime: timeHmInBrazil(clippedEnd),
        modality: defaultModality,
      });
    }
    return out;
  }

  /** Remove da tabela blocos que são só o espelho Google da grade (nunca bloqueio real). */
  private async purgeMirroredMovlyAvailabilityBlocks(
    blocks: ExternalCalendarBlock[],
  ): Promise<void> {
    const junk = blocks.filter((b) => isMovlyPublishedAvailabilityBlock(b));
    if (!junk.length) return;
    await this.blocks.remove(junk);
    const junkIds = new Set(junk.map((b) => b.id));
    blocks.splice(0, blocks.length, ...blocks.filter((b) => !junkIds.has(b.id)));
  }

  private async calendarUserIdsForUnit(unitId: string, viewerUserId?: string): Promise<string[]> {
    const ids = await this.unitResolver.resolveProfessionalUserIdsForUnit(unitId);
    if (viewerUserId?.trim() && !ids.includes(viewerUserId.trim())) {
      ids.push(viewerUserId.trim());
    }
    return ids;
  }

  private async refreshExternalCalendarsIfStale(
    professionalUserIds: string[],
    opts: { forceSync?: boolean; syncEnterDay?: string },
  ) {
    const seen = new Set<string>();
    const enterDay = opts.syncEnterDay?.trim();
    for (const professionalUserId of professionalUserIds) {
      if (seen.has(professionalUserId)) continue;
      seen.add(professionalUserId);

      const hasGoogle = await this.connections.exist({
        where: {
          userId: professionalUserId,
          provider: 'google',
          status: In(['active', 'error']),
        },
      });
      if (hasGoogle) {
        await this.googleSync.syncGoogleIncrementalPullForUser(professionalUserId, 'fallback');
      }

      if (opts.forceSync) {
        const googles = await this.connections.find({
          where: {
            userId: professionalUserId,
            provider: 'google',
            status: In(['active', 'error']),
          },
          order: { createdAt: 'ASC' },
        });
        for (const google of googles) {
          if (google.status === 'error') {
            google.status = 'active';
            await this.connections.save(google);
          }
          await this.googleSync.syncGoogleConnectionForce(google.id, false);
        }
      } else if (enterDay && /^\d{4}-\d{2}-\d{2}$/.test(enterDay)) {
        await this.googleSync.syncGoogleEnterDayForUser(professionalUserId, enterDay);
      }

      if (!opts.forceSync && !enterDay) continue;

      const ical = await this.connections.findOne({
        where: {
          userId: professionalUserId,
          provider: 'ical_url',
          status: In(['active', 'error']),
        },
      });
      if (!ical) continue;
      if (opts.forceSync) {
        if (ical.status === 'error') {
          ical.status = 'active';
          await this.connections.save(ical);
        }
        try {
          await this.ical.syncIcalConnection(ical.id);
        } catch {
          /* lastError na conexão */
        }
      }
    }
  }

  private countOverlappingAppointments(
    appts: HealthAppointment[],
    occ: ModalityOccurrence,
  ): number {
    const slot = occurrenceToInterval(occ);
    return appts.filter((a) =>
      intervalsOverlap(slot, { startMs: a.startAt.getTime(), endMs: a.endAt.getTime() }),
    ).length;
  }
}

function brazilDateRangeBounds(from: string, to: string) {
  return {
    fromDate: new Date(`${from}T00:00:00-03:00`),
    toDate: new Date(`${to}T23:59:59.999-03:00`),
  };
}

function occurrenceToInterval(occ: ModalityOccurrence): TimeInterval {
  const startMs = parseIsoToMs(`${occ.occurrenceDate}T${occ.startTime}:00.000-03:00`);
  const endMs = parseIsoToMs(`${occ.occurrenceDate}T${occ.endTime}:00.000-03:00`);
  return { startMs, endMs };
}

function addDaysYmd(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00-03:00`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}