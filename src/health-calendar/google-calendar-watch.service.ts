import { randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  GOOGLE_WATCH_PULL_DEBOUNCE_MS,
  GOOGLE_WATCH_RENEW_LEAD_MS,
} from './calendar.constants';
import { GoogleCalendarOAuthService } from './google-calendar-oauth.service';
import {
  stopGoogleCalendarChannel,
  watchGoogleCalendarEvents,
} from './google-calendar-api.client';
import { GoogleCalendarSyncService } from './google-calendar-sync.service';
import { ProfessionalCalendarConnection } from './professional-calendar-connection.entity';

/** Canal Google Push Notifications (events.watch). */
@Injectable()
export class GoogleCalendarWatchService {
  private readonly logger = new Logger(GoogleCalendarWatchService.name);
  private readonly pullDebounce = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(ProfessionalCalendarConnection)
    private readonly connections: Repository<ProfessionalCalendarConnection>,
    @Inject(forwardRef(() => GoogleCalendarOAuthService))
    private readonly oauth: GoogleCalendarOAuthService,
    @Inject(forwardRef(() => GoogleCalendarSyncService))
    private readonly sync: GoogleCalendarSyncService,
  ) {}

  webhookPublicUrl(): string | null {
    const url = this.config.get<string>('GOOGLE_CALENDAR_WEBHOOK_URL', '').trim();
    return url || null;
  }

  isWatchConfigured(): boolean {
    if (this.config.get('HEALTH_CALENDAR_GOOGLE_WATCH_ENABLED', 'true') !== 'true') {
      return false;
    }
    return Boolean(this.webhookPublicUrl());
  }

  isConnectionWatchHealthy(conn: ProfessionalCalendarConnection): boolean {
    if (!this.isWatchConfigured()) return false;
    if (!conn.googleWatchChannelId || !conn.googleWatchResourceId || !conn.googleWatchExpiresAt) {
      return false;
    }
    return conn.googleWatchExpiresAt.getTime() > Date.now() + 60 * 60 * 1000;
  }

  async registerWatchForConnection(connectionId: string): Promise<void> {
    if (!this.isWatchConfigured()) return;
    const conn = await this.connections.findOne({
      where: { id: connectionId, provider: 'google', status: In(['active', 'error']) },
    });
    if (!conn?.refreshTokenEnc) return;

    await this.stopWatchForConnection(conn, { quiet: true });

    const channelId = randomUUID();
    const token = randomBytes(24).toString('hex');
    const expirationMs = Date.now() + 6 * 24 * 60 * 60 * 1000;
    const calendarId = conn.googleCalendarId ?? 'primary';
    const address = this.webhookPublicUrl()!;

    try {
      const accessToken = await this.oauth.getAccessToken(conn);
      const result = await watchGoogleCalendarEvents(accessToken, calendarId, {
        channelId,
        address,
        token,
        expirationMs,
      });
      conn.googleWatchChannelId = channelId;
      conn.googleWatchResourceId = result.resourceId;
      conn.googleWatchExpiresAt = new Date(result.expiration);
      conn.googleWatchToken = token;
      conn.lastError = conn.lastError?.includes('watch') ? null : conn.lastError;
      await this.connections.save(conn);
      this.logger.log(`Google watch registrado conn=${conn.id} exp=${conn.googleWatchExpiresAt.toISOString()}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`Google watch register ${conn.id}: ${msg.slice(0, 200)}`);
      conn.googleWatchChannelId = null;
      conn.googleWatchResourceId = null;
      conn.googleWatchExpiresAt = null;
      conn.googleWatchToken = null;
      await this.connections.save(conn);
    }
  }

  async stopWatchForConnection(
    conn: ProfessionalCalendarConnection,
    opts?: { quiet?: boolean },
  ): Promise<void> {
    const channelId = conn.googleWatchChannelId;
    const resourceId = conn.googleWatchResourceId;
    if (!channelId || !resourceId || !conn.refreshTokenEnc) {
      conn.googleWatchChannelId = null;
      conn.googleWatchResourceId = null;
      conn.googleWatchExpiresAt = null;
      conn.googleWatchToken = null;
      await this.connections.save(conn);
      return;
    }
    try {
      const accessToken = await this.oauth.getAccessToken(conn);
      await stopGoogleCalendarChannel(accessToken, channelId, resourceId);
    } catch (e) {
      if (!opts?.quiet) {
        const msg = e instanceof Error ? e.message : String(e);
        this.logger.warn(`Google watch stop ${conn.id}: ${msg.slice(0, 160)}`);
      }
    }
    conn.googleWatchChannelId = null;
    conn.googleWatchResourceId = null;
    conn.googleWatchExpiresAt = null;
    conn.googleWatchToken = null;
    await this.connections.save(conn);
  }

  async renewDueWatches(): Promise<void> {
    if (!this.isWatchConfigured()) return;
    const threshold = new Date(Date.now() + GOOGLE_WATCH_RENEW_LEAD_MS);
    const rows = await this.connections.find({
      where: {
        provider: 'google',
        status: In(['active', 'error']),
      },
    });
    for (const row of rows) {
      if (!row.refreshTokenEnc) continue;
      const needs =
        !row.googleWatchChannelId ||
        !row.googleWatchExpiresAt ||
        row.googleWatchExpiresAt < threshold;
      if (!needs) continue;
      await this.registerWatchForConnection(row.id);
    }
  }

  /** Chamado pelo webhook público — deve retornar rápido. */
  enqueuePullFromWebhookHeaders(headers: Record<string, string | undefined>): void {
    if (!this.isWatchConfigured()) return;

    const channelId = headers['x-goog-channel-id']?.trim();
    const token = headers['x-goog-channel-token']?.trim();
    const state = headers['x-goog-resource-state']?.trim()?.toLowerCase();
    if (!channelId || !token) return;

    void this.connections
      .findOne({ where: { googleWatchChannelId: channelId, provider: 'google' } })
      .then((conn) => {
        if (!conn || conn.status === 'revoked') return;
        if (conn.googleWatchToken !== token) {
          this.logger.warn(`Google webhook token inválido channel=${channelId}`);
          return;
        }
        if (state === 'sync') return;
        if (state !== 'exists' && state !== 'not_exists') return;
        this.scheduleDebouncedPull(conn.id);
      })
      .catch((e) => {
        this.logger.warn(
          `Google webhook lookup: ${e instanceof Error ? e.message : String(e)}`,
        );
      });
  }

  private scheduleDebouncedPull(connectionId: string) {
    const prev = this.pullDebounce.get(connectionId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.pullDebounce.delete(connectionId);
      void this.sync.syncGoogleConnection(connectionId, {
        softFail: true,
        pullOnly: true,
        forceIncremental: true,
      });
    }, GOOGLE_WATCH_PULL_DEBOUNCE_MS);
    this.pullDebounce.set(connectionId, timer);
  }

  async clearRevokedWatchRows(): Promise<void> {
    await this.connections.update(
      { provider: 'google', status: 'revoked' },
      {
        googleWatchChannelId: null,
        googleWatchResourceId: null,
        googleWatchExpiresAt: null,
        googleWatchToken: null,
      },
    );
  }

  /** Conexões ativas sem canal válido (para polling plano B). */
  async connectionIdsWithoutHealthyWatch(): Promise<string[]> {
    const rows = await this.connections.find({
      where: { provider: 'google', status: In(['active', 'error']) },
    });
    if (!this.isWatchConfigured()) {
      return rows.map((r) => r.id);
    }
    return rows.filter((r) => !this.isConnectionWatchHealthy(r)).map((r) => r.id);
  }
}