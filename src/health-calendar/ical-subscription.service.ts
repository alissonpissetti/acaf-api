import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CalendarCryptoService } from './calendar-crypto.service';
import { ExternalCalendarBlock } from './external-calendar-block.entity';
import { ProfessionalCalendarConnection } from './professional-calendar-connection.entity';

type IcalEvent = {
  uid: string;
  start: Date;
  end: Date;
  summary: string | null;
  description: string | null;
  location: string | null;
};

@Injectable()
export class IcalSubscriptionService {
  private readonly logger = new Logger(IcalSubscriptionService.name);

  constructor(
    @InjectRepository(ProfessionalCalendarConnection)
    private readonly connections: Repository<ProfessionalCalendarConnection>,
    @InjectRepository(ExternalCalendarBlock)
    private readonly blocks: Repository<ExternalCalendarBlock>,
    private readonly crypto: CalendarCryptoService,
  ) {}

  async addIcalUrl(userId: string, icalUrl: string) {
    const url = icalUrl.trim();
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      throw new BadRequestException('Informe uma URL iCal válida (http/https).');
    }
    await this.fetchAndParse(url);

    let row = await this.connections.findOne({ where: { userId, provider: 'ical_url' } });
    if (!row) {
      row = this.connections.create({
        userId,
        provider: 'ical_url',
        status: 'active',
        icalUrlEnc: this.crypto.encrypt(url),
        refreshTokenEnc: null,
        googleCalendarId: null,
        googleSyncToken: null,
        showEventTitles: false,
      });
    } else {
      row.icalUrlEnc = this.crypto.encrypt(url);
      row.status = 'active';
      row.lastError = null;
    }
    await this.connections.save(row);
    await this.syncIcalConnection(row.id);
    return row;
  }

  async syncAllActiveIcal() {
    const rows = await this.connections.find({ where: { provider: 'ical_url', status: 'active' } });
    for (const row of rows) {
      try {
        await this.syncIcalConnection(row.id);
      } catch (e) {
        this.logger.warn(`iCal sync ${row.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  async syncIcalConnection(connectionId: string) {
    const conn = await this.connections.findOne({ where: { id: connectionId } });
    if (!conn?.icalUrlEnc || conn.provider !== 'ical_url') return;
    const url = this.crypto.decrypt(conn.icalUrlEnc);
    try {
      const events = await this.fetchAndParse(url);
      const now = Date.now();
      const min = new Date(now - 30 * 86400000);
      const max = new Date(now + 120 * 86400000);
      const seen = new Set<string>();

      for (const ev of events) {
        if (ev.end <= min || ev.start >= max) continue;
        seen.add(ev.uid);
        let block = await this.blocks.findOne({
          where: { connectionId: conn.id, externalEventId: ev.uid },
        });
        const title = conn.showEventTitles ? ev.summary : null;
        const description = conn.showEventTitles ? ev.description?.trim() || null : null;
        const location = conn.showEventTitles ? ev.location?.trim() || null : null;
        if (!block) {
          block = this.blocks.create({
            connectionId: conn.id,
            professionalUserId: conn.userId,
            externalEventId: ev.uid,
            startAt: ev.start,
            endAt: ev.end,
            title,
            description,
            location,
            source: 'ical',
          });
        } else {
          block.startAt = ev.start;
          block.endAt = ev.end;
          block.title = title;
          block.description = description;
          block.location = location;
        }
        await this.blocks.save(block);
      }

      const existing = await this.blocks.find({ where: { connectionId: conn.id, source: 'ical' } });
      for (const b of existing) {
        if (!seen.has(b.externalEventId)) {
          await this.blocks.remove(b);
        }
      }

      conn.lastSyncedAt = new Date();
      conn.lastError = null;
      await this.connections.save(conn);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Falha no sync iCal';
      conn.status = 'error';
      conn.lastError = msg.slice(0, 500);
      await this.connections.save(conn);
      throw e;
    }
  }

  private async fetchAndParse(url: string): Promise<IcalEvent[]> {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'MovlySaudePartner/1.0' },
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) throw new BadRequestException(`Não foi possível baixar o calendário (${res.status}).`);
    const text = await res.text();
    return parseIcsEvents(text);
  }
}

/** Parser ICS mínimo (VEVENT). */
export function parseIcsEvents(ics: string): IcalEvent[] {
  const unfolded = ics.replace(/\r\n[ \t]/g, '');
  const chunks = unfolded.split('BEGIN:VEVENT');
  const out: IcalEvent[] = [];
  for (let i = 1; i < chunks.length; i++) {
    const body = chunks[i]!.split('END:VEVENT')[0] ?? '';
    const uid = readIcsField(body, 'UID');
    if (!uid) continue;
    const dtstart = parseIcsDate(readIcsField(body, 'DTSTART'));
    const dtend = parseIcsDate(readIcsField(body, 'DTEND'));
    if (!dtstart || !dtend || dtend <= dtstart) continue;
    out.push({
      uid,
      start: dtstart,
      end: dtend,
      summary: readIcsField(body, 'SUMMARY'),
      description: readIcsField(body, 'DESCRIPTION'),
      location: readIcsField(body, 'LOCATION'),
    });
  }
  return out;
}

function readIcsField(body: string, key: string): string | null {
  const re = new RegExp(`^${key}[^:]*:(.*)$`, 'mi');
  const m = body.match(re);
  return m?.[1]?.trim().replace(/\\n/g, '\n') ?? null;
}

function parseIcsDate(raw: string | null): Date | null {
  if (!raw) return null;
  const v = raw.trim();
  if (/^\d{8}T\d{6}Z$/i.test(v)) {
    const d = new Date(
      `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T${v.slice(9, 11)}:${v.slice(11, 13)}:${v.slice(13, 15)}Z`,
    );
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (/^\d{8}$/.test(v)) {
    const d = new Date(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T12:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}