import {
  GOOGLE_EVENT_COLOR_APPOINTMENT,
  GOOGLE_EVENT_COLOR_SLOT,
  MOVLY_GOOGLE_PRIVATE_KEYS,
} from './calendar.constants';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API_BASE = 'https://www.googleapis.com/calendar/v3';

export type GoogleTokenResponse = {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  token_type: string;
};

export type GoogleCalendarEvent = {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  transparency?: 'opaque' | 'transparent';
  colorId?: string;
  extendedProperties?: { private?: Record<string, string> };
  reminders?: GoogleEventReminders;
};

export type GoogleEventReminders = {
  useDefault: boolean;
  overrides?: { method: 'popup' | 'email'; minutes: number }[];
};

/** Presets aceitos no painel (minutos; 0 = sem lembrete). */
export const GOOGLE_REMINDER_MINUTES_OPTIONS = [5, 10, 15, 30, 60, 1440] as const;
export const GOOGLE_REMINDER_DEFAULT_MINUTES = 10;

export function normalizeGoogleReminderMinutes(value: unknown): number {
  const n = Number(value);
  return (GOOGLE_REMINDER_MINUTES_OPTIONS as readonly number[]).includes(n)
    ? n
    : GOOGLE_REMINDER_DEFAULT_MINUTES;
}

/**
 * Lembretes dos eventos criados pelo Movly. Desativado: `useDefault=false` e sem overrides
 * (não herda os avisos padrão da agenda Google).
 */
export function buildGoogleEventReminders(settings?: {
  googleRemindersEnabled?: boolean | null;
  googleReminderMinutes?: number | null;
}): GoogleEventReminders {
  if (!settings?.googleRemindersEnabled) return { useDefault: false, overrides: [] };
  return {
    useDefault: false,
    overrides: [
      { method: 'popup', minutes: normalizeGoogleReminderMinutes(settings.googleReminderMinutes) },
    ],
  };
}

function reminderSignature(r?: GoogleEventReminders): string {
  if (!r) return 'unset';
  if (r.useDefault) return 'default';
  return (r.overrides ?? [])
    .map((o) => `${o.method}:${o.minutes}`)
    .sort()
    .join(',');
}

export function plainGoogleEventText(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  const text = value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return null;
  return text.length > 4000 ? `${text.slice(0, 3997)}…` : text;
}

export async function fetchGoogleUserinfo(accessToken: string): Promise<{ email: string | null; sub: string | null }> {
  const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google userinfo failed: ${text.slice(0, 200)}`);
  }
  const data = (await res.json()) as { email?: string; sub?: string };
  return { email: data.email?.trim() || null, sub: data.sub?.trim() || null };
}

export async function exchangeGoogleCode(
  params: { code: string; clientId: string; clientSecret: string; redirectUri: string },
): Promise<GoogleTokenResponse> {
  const body = new URLSearchParams({
    code: params.code,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    redirect_uri: params.redirectUri,
    grant_type: 'authorization_code',
  });
  const res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google token exchange failed: ${text.slice(0, 200)}`);
  }
  return res.json() as Promise<GoogleTokenResponse>;
}

export async function refreshGoogleAccessToken(
  refreshToken: string,
  clientId: string,
  clientSecret: string,
): Promise<GoogleTokenResponse> {
  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
  });
  const res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google refresh failed: ${text.slice(0, 200)}`);
  }
  return res.json() as Promise<GoogleTokenResponse>;
}

export async function revokeGoogleToken(token: string) {
  await fetch(`${REVOKE_URL}?token=${encodeURIComponent(token)}`, { method: 'POST' });
}

const BR_OFFSET = '-03:00';

function parseEventBounds(ev: GoogleCalendarEvent): { start: Date; end: Date } | null {
  if (ev.start?.date && ev.end?.date) {
    const start = new Date(`${ev.start.date}T00:00:00${BR_OFFSET}`);
    const end = new Date(`${ev.end.date}T00:00:00${BR_OFFSET}`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    if (end <= start) return null;
    return { start, end };
  }
  const startRaw = ev.start?.dateTime ?? null;
  const endRaw = ev.end?.dateTime ?? null;
  if (!startRaw || !endRaw) return null;
  const start = new Date(startRaw);
  const end = new Date(endRaw);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  if (end <= start) return null;
  return { start, end };
}

export function googleEventInterval(ev: GoogleCalendarEvent): { start: Date; end: Date } | null {
  if (ev.status === 'cancelled') return null;
  return parseEventBounds(ev);
}

export function movlyAppointmentIdFromEvent(ev: GoogleCalendarEvent): string | null {
  return ev.extendedProperties?.private?.[MOVLY_GOOGLE_PRIVATE_KEYS.appointmentId]?.trim() || null;
}

export function movlySlotKeyFromEvent(ev: GoogleCalendarEvent): string | null {
  return ev.extendedProperties?.private?.[MOVLY_GOOGLE_PRIVATE_KEYS.slotKey]?.trim() || null;
}

/** Evita PATCH quando o evento no Google já bate com o payload Movly. */
export function movlySlotEventMatches(
  existing: GoogleCalendarEvent,
  desired: GoogleCalendarEvent,
): boolean {
  const priv = MOVLY_GOOGLE_PRIVATE_KEYS.slotKey;
  const exKey = existing.extendedProperties?.private?.[priv]?.trim();
  const wantKey = desired.extendedProperties?.private?.[priv]?.trim();
  if (!exKey || !wantKey || exKey !== wantKey) return false;
  return (
    (existing.summary?.trim() ?? '') === (desired.summary?.trim() ?? '') &&
    (existing.start?.dateTime ?? '') === (desired.start?.dateTime ?? '') &&
    (existing.end?.dateTime ?? '') === (desired.end?.dateTime ?? '') &&
    (!desired.reminders ||
      reminderSignature(existing.reminders) === reminderSignature(desired.reminders))
  );
}

export function isMovlyOwnedGoogleEvent(ev: GoogleCalendarEvent): boolean {
  return Boolean(movlyAppointmentIdFromEvent(ev) || movlySlotKeyFromEvent(ev));
}

export type ParsedMovlyGoogleSlotKey = {
  unitId: string;
  occurrenceKey: string;
  occurrenceDate: string;
  slotTemplateId: string;
};

/** Formato gravado em `movlySlotKey`: `unitId:YYYY-MM-DD|HH:mm|HH:mm|modality|templateId`. */
export function parseMovlyGoogleSlotKey(composite: string): ParsedMovlyGoogleSlotKey | null {
  const raw = composite.trim();
  const colon = raw.indexOf(':');
  if (colon <= 0) return null;
  const unitId = raw.slice(0, colon);
  const occurrenceKey = raw.slice(colon + 1);
  const parts = occurrenceKey.split('|');
  if (parts.length < 5) return null;
  const occurrenceDate = parts[0]?.trim() ?? '';
  const slotTemplateId = parts[4]?.trim() ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(occurrenceDate) || !slotTemplateId) return null;
  return { unitId, occurrenceKey, occurrenceDate, slotTemplateId };
}

export function googleEventTimesHm(ev: GoogleCalendarEvent): { startTime: string; endTime: string } | null {
  const interval = googleEventInterval(ev);
  if (!interval) return null;
  const fmt = (d: Date) =>
    d
      .toLocaleTimeString('pt-BR', {
        timeZone: 'America/Sao_Paulo',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
      .trim();
  const startTime = fmt(interval.start);
  const endTime = fmt(interval.end);
  if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) return null;
  return { startTime, endTime };
}

export async function listGoogleEventsIncremental(
  accessToken: string,
  calendarId: string,
  syncToken: string | null,
  timeMin?: string,
  pageToken?: string | null,
  timeMax?: string,
): Promise<{
  items: GoogleCalendarEvent[];
  nextSyncToken: string | null;
  nextPageToken: string | null;
  syncTokenInvalid?: boolean;
}> {
  const params = new URLSearchParams({
    singleEvents: 'true',
    maxResults: '250',
    showDeleted: 'true',
  });
  if (syncToken) {
    params.set('syncToken', syncToken);
  } else if (timeMin) {
    params.set('timeMin', timeMin);
  }
  if (timeMax) params.set('timeMax', timeMax);
  if (pageToken) params.set('pageToken', pageToken);
  const url = `${API_BASE}/calendars/${encodeURIComponent(calendarId)}/events?${params}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (res.status === 410) {
    return { items: [], nextSyncToken: null, nextPageToken: null, syncTokenInvalid: true };
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google events.list failed: ${text.slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    items?: GoogleCalendarEvent[];
    nextSyncToken?: string;
    nextPageToken?: string;
  };
  return {
    items: data.items ?? [],
    nextSyncToken: data.nextSyncToken ?? null,
    nextPageToken: data.nextPageToken ?? null,
  };
}

/** Lista completa na janela (sem syncToken) — atualiza título/descrição de eventos já importados. */
export async function findGoogleEventBySlotKey(
  accessToken: string,
  calendarId: string,
  slotKey: string,
): Promise<GoogleCalendarEvent | null> {
  const params = new URLSearchParams({
    privateExtendedProperty: `${MOVLY_GOOGLE_PRIVATE_KEYS.slotKey}=${slotKey}`,
    maxResults: '5',
  });
  const url = `${API_BASE}/calendars/${encodeURIComponent(calendarId)}/events?${params}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) {
    return null;
  }
  const data = (await res.json()) as { items?: GoogleCalendarEvent[] };
  const item = (data.items ?? []).find((ev) => ev.status !== 'cancelled' && ev.id);
  return item ?? null;
}

export async function listGoogleEventsInRange(
  accessToken: string,
  calendarId: string,
  timeMin: string,
  timeMax: string,
): Promise<GoogleCalendarEvent[]> {
  const items: GoogleCalendarEvent[] = [];
  let pageToken: string | null = null;
  do {
    const page = await listGoogleEventsIncremental(
      accessToken,
      calendarId,
      null,
      timeMin,
      pageToken,
      timeMax,
    );
    items.push(...page.items);
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items;
}

export function googleEventTitle(ev: GoogleCalendarEvent): string | null {
  const summary = ev.summary?.trim();
  if (summary) return summary;
  const fromDesc = ev.description?.trim().split(/\r?\n/)[0]?.trim();
  if (fromDesc) return fromDesc.slice(0, 512);
  return null;
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function insertGoogleEvent(
  accessToken: string,
  calendarId: string,
  event: GoogleCalendarEvent,
): Promise<GoogleCalendarEvent> {
  const url = `${API_BASE}/calendars/${encodeURIComponent(calendarId)}/events`;
  let lastText = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    });
    if (res.ok) {
      return res.json() as Promise<GoogleCalendarEvent>;
    }
    lastText = await res.text();
  const rateLimited = /rateLimitExceeded|quota exceeded|userRateLimit/i.test(lastText);
    if (rateLimited && attempt === 0) {
      await delayMs(2500);
      continue;
    }
    throw new Error(`Google events.insert failed: ${lastText.slice(0, 300)}`);
  }
  throw new Error(`Google events.insert failed: ${lastText.slice(0, 300)}`);
}

export function isGoogleEventNotFoundError(message: string): boolean {
  return /notFound|404|Resource has been deleted/i.test(message);
}

export async function getGoogleEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
): Promise<GoogleCalendarEvent | null> {
  const url = `${API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google events.get failed: ${text.slice(0, 300)}`);
  }
  return res.json() as Promise<GoogleCalendarEvent>;
}

export async function patchGoogleEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
  event: Partial<GoogleCalendarEvent>,
): Promise<GoogleCalendarEvent> {
  const url = `${API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(event),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google events.patch failed: ${text.slice(0, 300)}`);
  }
  return res.json() as Promise<GoogleCalendarEvent>;
}

export async function deleteGoogleEvent(accessToken: string, calendarId: string, eventId: string) {
  const url = `${API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
  const res = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } });
  if (res.status === 404 || res.status === 410) return;
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google events.delete failed: ${text.slice(0, 300)}`);
  }
}

const SAO_PAULO_TZ = 'America/Sao_Paulo';

function toGoogleLocalDateTime(date: Date): string {
  return date
    .toLocaleString('sv-SE', { timeZone: SAO_PAULO_TZ })
    .replace(' ', 'T')
    .slice(0, 19);
}

export function buildMovlyGoogleEvent(input: {
  summary: string;
  description?: string;
  startAt: Date;
  endAt: Date;
  appointmentId: string;
  unitId: string;
  reminders?: GoogleEventReminders;
}): GoogleCalendarEvent {
  return {
    summary: input.summary,
    description: input.description,
    colorId: GOOGLE_EVENT_COLOR_APPOINTMENT,
    reminders: input.reminders,
    start: { dateTime: toGoogleLocalDateTime(input.startAt), timeZone: SAO_PAULO_TZ },
    end: { dateTime: toGoogleLocalDateTime(input.endAt), timeZone: SAO_PAULO_TZ },
    extendedProperties: {
      private: {
        [MOVLY_GOOGLE_PRIVATE_KEYS.appointmentId]: input.appointmentId,
        [MOVLY_GOOGLE_PRIVATE_KEYS.unitId]: input.unitId,
      },
    },
  };
}

/** Horário de atendimento da agenda Movly (slot da grade), sem paciente. */
export async function watchGoogleCalendarEvents(
  accessToken: string,
  calendarId: string,
  input: {
    channelId: string;
    address: string;
    token: string;
    expirationMs: number;
  },
): Promise<{ resourceId: string; expiration: number }> {
  const url = `${API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/watch`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      id: input.channelId,
      type: 'web_hook',
      address: input.address,
      token: input.token,
      expiration: String(input.expirationMs),
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google events.watch failed: ${text.slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    resourceId?: string;
    expiration?: string | number;
  };
  const resourceId = data.resourceId?.trim();
  if (!resourceId) throw new Error('Google events.watch sem resourceId.');
  const expiration =
    typeof data.expiration === 'string'
      ? Number(data.expiration)
      : Number(data.expiration ?? 0);
  if (!Number.isFinite(expiration) || expiration <= 0) {
    throw new Error('Google events.watch sem expiration válida.');
  }
  return { resourceId, expiration };
}

export async function stopGoogleCalendarChannel(
  accessToken: string,
  channelId: string,
  resourceId: string,
): Promise<void> {
  const res = await fetch(`${API_BASE}/channels/stop`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ id: channelId, resourceId }),
  });
  if (res.ok) return;
  const text = await res.text();
  if (/notFound|404|channel not found/i.test(text)) return;
  throw new Error(`Google channels.stop failed: ${text.slice(0, 200)}`);
}

export function buildMovlySlotGoogleEvent(input: {
  summary: string;
  description?: string;
  startAt: Date;
  endAt: Date;
  slotKey: string;
  unitId: string;
  reminders?: GoogleEventReminders;
}): GoogleCalendarEvent {
  return {
    summary: input.summary,
    description: input.description,
    colorId: GOOGLE_EVENT_COLOR_SLOT,
    reminders: input.reminders,
    transparency: 'transparent',
    start: { dateTime: toGoogleLocalDateTime(input.startAt), timeZone: SAO_PAULO_TZ },
    end: { dateTime: toGoogleLocalDateTime(input.endAt), timeZone: SAO_PAULO_TZ },
    extendedProperties: {
      private: {
        [MOVLY_GOOGLE_PRIVATE_KEYS.slotKey]: input.slotKey,
        [MOVLY_GOOGLE_PRIVATE_KEYS.unitId]: input.unitId,
      },
    },
  };
}