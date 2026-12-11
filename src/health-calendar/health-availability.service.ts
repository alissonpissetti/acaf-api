import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, MoreThan, Repository } from 'typeorm';
import { loadStore } from '../partner/store';
import { expandOccurrences, type ModalityOccurrence } from '../partner/modalitySchedule';
import { UnitScheduleService } from '../partner/unit-schedule.service';
import { intervalsOverlap, parseIsoToMs, type TimeInterval } from './calendar-interval.util';
import { ExternalCalendarBlock } from './external-calendar-block.entity';
import { HealthAppointment } from './health-appointment.entity';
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

    const appts = await this.appointments.find({
      where: {
        unitId,
        status: In(['confirmed', 'checked_in']),
        startAt: LessThan(toDate),
        endAt: MoreThan(fromDate),
      },
      order: { startAt: 'ASC' },
    });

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
      const booked = this.countOverlappingAppointments(appts, occ);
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
      });
    }

    for (const b of external) {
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

    const busy: TimeInterval[] = [
      ...apptsForBusy.map((a) => ({ startMs: a.startAt.getTime(), endMs: a.endAt.getTime() })),
      ...external.map((b) => ({ startMs: b.startAt.getTime(), endMs: b.endAt.getTime() })),
    ];

    const free: FreeSlotDto[] = [];
    for (const occ of occurrences) {
      const slot = occurrenceToInterval(occ);
      const booked = busy.filter((b) => intervalsOverlap(slot, b)).length;
      if (booked >= occ.capacity) continue;
      const hasExternalBlock = busy.some((b) => intervalsOverlap(slot, b));
      if (hasExternalBlock && occ.capacity <= 1) continue;
      free.push({
        occurrenceDate: occ.occurrenceDate,
        startTime: occ.startTime,
        endTime: occ.endTime,
        modality: occ.modality,
        slotTemplateId: occ.slotTemplateId,
        overrideId: occ.overrideId,
      });
    }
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
      if (intervalsOverlap(interval, { startMs: b.startAt.getTime(), endMs: b.endAt.getTime() })) {
        return true;
      }
    }
    return false;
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