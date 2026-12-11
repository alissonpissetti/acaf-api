import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import { UsersService } from '../users/users.service';
import { normalizeCpf, normalizeMobilePhone } from '../users/person.utils';
import { HealthAppointment } from './health-appointment.entity';
import { HealthCalendarUnitResolver } from './health-calendar-unit.util';

export type HealthPatientSearchItem =
  | {
      kind: 'platform_user';
      userId: string;
      name: string;
      email: string;
      cpf: string | null;
      phone: string | null;
    }
  | {
      kind: 'prior_contact';
      name: string;
      phone: string | null;
      email: string | null;
      cpf: string | null;
      patientUserId: string | null;
      lastSeenAt: string;
    };

@Injectable()
export class HealthPatientSearchService {
  constructor(
    private readonly users: UsersService,
    @InjectRepository(HealthAppointment)
    private readonly appointments: Repository<HealthAppointment>,
    private readonly unitResolver: HealthCalendarUnitResolver,
  ) {}

  async searchPatients(unitId: string, query: string, limit = 12): Promise<HealthPatientSearchItem[]> {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];

    const ctx = this.unitResolver.assertHealthUnit(unitId);
    if (!ctx) return [];

    const networkId = ctx.network.id;
    const platformUsers = await this.users.search(trimmed, Math.min(limit, 8));

    const cpfDigits = normalizeCpf(trimmed);
    const phoneDigits = normalizeMobilePhone(trimmed);
    const like = `%${trimmed.toLowerCase()}%`;

    let apptRows: HealthAppointment[] = [];
    try {
      apptRows = await this.appointments
        .createQueryBuilder('a')
        .where('a.networkId = :networkId', { networkId })
        .andWhere('a.status != :cancelled', { cancelled: 'cancelled' })
        .andWhere(
          new Brackets((where) => {
            where.where('LOWER(a.patientName) LIKE :like', { like });
            if (cpfDigits.length >= 3) {
              where.orWhere('a.patientCpf LIKE :cpfQ', { cpfQ: `${cpfDigits}%` });
            }
            if (phoneDigits.length >= 4) {
              where.orWhere('a.patientPhone LIKE :phoneQ', { phoneQ: `${phoneDigits}%` });
            }
            where.orWhere('LOWER(a.patientEmail) LIKE :like', { like });
          }),
        )
        .orderBy('a.startAt', 'DESC')
        .take(24)
        .getMany();
    } catch {
      apptRows = await this.appointments
        .createQueryBuilder('a')
        .where('a.networkId = :networkId', { networkId })
        .andWhere('a.status != :cancelled', { cancelled: 'cancelled' })
        .andWhere(
          new Brackets((where) => {
            where.where('LOWER(a.patientName) LIKE :like', { like });
            if (phoneDigits.length >= 4) {
              where.orWhere('a.patientPhone LIKE :phoneQ', { phoneQ: `${phoneDigits}%` });
            }
          }),
        )
        .orderBy('a.startAt', 'DESC')
        .take(24)
        .getMany();
    }

    const seenUserIds = new Set<string>();
    const out: HealthPatientSearchItem[] = [];

    for (const u of platformUsers) {
      if (seenUserIds.has(u.id)) continue;
      seenUserIds.add(u.id);
      out.push({
        kind: 'platform_user',
        userId: u.id,
        name: u.name,
        email: u.email,
        cpf: u.cpf ?? null,
        phone: u.mobilePhone ?? null,
      });
      if (out.length >= limit) return out;
    }

    const contactKeys = new Set<string>();
    for (const row of apptRows) {
      if (row.patientUserId) {
        if (seenUserIds.has(row.patientUserId)) continue;
        // Prior appointment linked to a user not in text search — skip duplicate path.
        continue;
      }
      const key = [
        row.patientName.trim().toLowerCase(),
        row.patientPhone?.trim() ?? '',
        row.patientEmail?.trim().toLowerCase() ?? '',
        row.patientCpf?.trim() ?? '',
      ].join('|');
      if (contactKeys.has(key)) continue;
      contactKeys.add(key);
      out.push({
        kind: 'prior_contact',
        name: row.patientName,
        phone: row.patientPhone,
        email: row.patientEmail,
        cpf: row.patientCpf,
        patientUserId: row.patientUserId,
        lastSeenAt: row.startAt.toISOString(),
      });
      if (out.length >= limit) return out;
    }

    return out;
  }
}