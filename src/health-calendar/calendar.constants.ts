export const MOVLY_GOOGLE_PRIVATE_KEYS = {
  appointmentId: 'movlyAppointmentId',
  unitId: 'movlyUnitId',
  slotKey: 'movlySlotKey',
} as const;

/** Leitura (events.list) + escrita (consultas Movly). Ambos precisam estar no OAuth consent (Google Cloud). */
export const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'openid',
  'email',
].join(' ');

export function googleTokenGrantsCalendarAccess(scope: string | undefined): boolean {
  if (!scope?.trim()) return false;
  return /calendar(\.events|\.readonly)?|auth\/calendar/.test(scope);
}

export function isGoogleInsufficientScopeError(message: string): boolean {
  return /insufficientauthentication scopes|insufficientpermissions|insufficient permission/i.test(
    message,
  );
}

export function isGoogleQuotaExceededError(message: string): boolean {
  return /quota exceeded|userRateLimit|rateLimitExceeded|rate limit/i.test(message);
}

/** Máx. inserts+deletes de slots por execução (evita estourar quota por minuto). */
export const GOOGLE_SLOT_PUSH_MAX_WRITES_PER_RUN = 24;

/** Escritas no Google por execução de sync (pull + push consultas + import). */
export const GOOGLE_SYNC_MAX_WRITES_PER_RUN = 14;

/** Pausa entre escritas no sync (ms). */
export const GOOGLE_SYNC_WRITE_DELAY_MS = 200;

/** Não forçar sync Google de novo se acabou de sincronizar (ms). */
export const GOOGLE_FORCE_SYNC_MIN_INTERVAL_MS = 60_000;

/** Re-pull leve do dia ao abrir a agenda (por conexão+dia). */
export const GOOGLE_ENTER_DAY_SYNC_MIN_INTERVAL_MS = 3 * 60_000;

/** Pull incremental (syncToken) ao carregar a agenda — detecta exclusões no Google sem sync manual. */
export const GOOGLE_INCREMENTAL_PULL_MIN_INTERVAL_MS = 90_000;

/** Com webhook ativo: pull só como plano B (canal expirado ou sem notificação recente). */
export const GOOGLE_INCREMENTAL_FALLBACK_PULL_MS = 15 * 60_000;

/** Renovação do canal watch (Google expira em até ~7 dias). */
export const GOOGLE_WATCH_RENEW_LEAD_MS = 24 * 60 * 60_000;

/** Debounce entre notificações push e um pull incremental. */
export const GOOGLE_WATCH_PULL_DEBOUNCE_MS = 3_000;

export class GoogleSyncWriteBudget {
  writes = 0;
  quotaStop = false;

  constructor(private readonly max = GOOGLE_SYNC_MAX_WRITES_PER_RUN) {}

  canWrite(): boolean {
    return !this.quotaStop && this.writes < this.max;
  }

  recordSuccess(): void {
    this.writes += 1;
  }

  recordError(message: string): void {
    if (isGoogleQuotaExceededError(message)) this.quotaStop = true;
  }
}

export const GOOGLE_SLOT_PUSH_WINDOW_BACK_DAYS = 7;

export const GOOGLE_SLOT_PUSH_WINDOW_FORWARD_DAYS = 90;

/** Paleta padrão Google Agenda: 5 = Banana (amarelo), 9 = Mirtilo (azul). */
export const GOOGLE_EVENT_COLOR_SLOT = '5';

export const GOOGLE_EVENT_COLOR_APPOINTMENT = '9';