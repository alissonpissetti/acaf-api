import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CalendarCryptoService } from './calendar-crypto.service';
import { GOOGLE_CALENDAR_SCOPES, googleTokenGrantsCalendarAccess } from './calendar.constants';
import {
  exchangeGoogleCode,
  fetchGoogleUserinfo,
  refreshGoogleAccessToken,
  revokeGoogleToken,
} from './google-calendar-api.client';
import { GoogleCalendarSyncService } from './google-calendar-sync.service';
import { GoogleCalendarWatchService } from './google-calendar-watch.service';
import { ProfessionalCalendarConnection } from './professional-calendar-connection.entity';

@Injectable()
export class GoogleCalendarOAuthService {
  private readonly logger = new Logger(GoogleCalendarOAuthService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly crypto: CalendarCryptoService,
    @InjectRepository(ProfessionalCalendarConnection)
    private readonly connections: Repository<ProfessionalCalendarConnection>,
    @Inject(forwardRef(() => GoogleCalendarSyncService))
    private readonly sync: GoogleCalendarSyncService,
    @Inject(forwardRef(() => GoogleCalendarWatchService))
    private readonly watch: GoogleCalendarWatchService,
  ) {}

  private clientId(): string {
    const id = this.config.get<string>('GOOGLE_CALENDAR_CLIENT_ID', '').trim();
    if (!id) throw new BadRequestException('Integração Google Agenda não configurada (CLIENT_ID).');
    return id;
  }

  private clientSecret(): string {
    return this.config.get<string>('GOOGLE_CALENDAR_CLIENT_SECRET', '').trim();
  }

  redirectUri(): string {
    const uri = this.config.get<string>('GOOGLE_CALENDAR_REDIRECT_URI', '').trim();
    if (!uri) throw new BadRequestException('GOOGLE_CALENDAR_REDIRECT_URI não configurado.');
    return uri;
  }

  startOAuth(userId: string): { url: string } {
    const payload = Buffer.from(JSON.stringify({ u: userId, t: Date.now() }), 'utf8').toString('base64url');
    const state = this.crypto.signOAuthState(payload);
    const params = new URLSearchParams({
      client_id: this.clientId(),
      redirect_uri: this.redirectUri(),
      response_type: 'code',
      scope: GOOGLE_CALENDAR_SCOPES,
      access_type: 'offline',
      prompt: 'consent select_account',
      include_granted_scopes: 'true',
      state,
    });
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` };
  }

  async handleCallback(code: string, state: string): Promise<string> {
    const payload = this.crypto.verifyOAuthState(state);
    if (!payload) throw new BadRequestException('State OAuth inválido.');
    let userId: string;
    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { u: string };
      userId = parsed.u;
    } catch {
      throw new BadRequestException('State OAuth inválido.');
    }
    if (!code?.trim()) throw new BadRequestException('Código OAuth ausente.');

    let tokens: Awaited<ReturnType<typeof exchangeGoogleCode>>;
    try {
      tokens = await exchangeGoogleCode({
        code: code.trim(),
        clientId: this.clientId(),
        clientSecret: this.clientSecret(),
        redirectUri: this.redirectUri(),
      });
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      this.logger.warn(`Google token exchange: ${detail}`);
      throw new BadRequestException(
        'Não foi possível validar o código do Google. Tente conectar de novo (use «Continuar» na tela de app não verificado).',
      );
    }
    if (!tokens.refresh_token) {
      throw new BadRequestException('Google não retornou refresh token. Revogue o acesso e tente de novo com consent.');
    }
    if (!googleTokenGrantsCalendarAccess(tokens.scope)) {
      this.logger.warn(`OAuth sem escopo de calendário. scope=${tokens.scope ?? '(vazio)'}`);
      throw new BadRequestException(
        'O Google não liberou acesso à Agenda. Desconecte em myaccount.google.com/permissions, conecte de novo e aceite a permissão de calendário.',
      );
    }

    const accessForProfile = tokens.access_token;
    const profile = await fetchGoogleUserinfo(accessForProfile);
    const accountEmail = profile.email?.toLowerCase() ?? null;
    if (!accountEmail) {
      throw new BadRequestException(
        'Não foi possível identificar o e-mail da conta Google. Tente outra conta ou permita acesso ao e-mail.',
      );
    }

    let row: ProfessionalCalendarConnection | null = null;
    if (accountEmail) {
      row = await this.connections.findOne({
        where: { userId, provider: 'google', googleAccountEmail: accountEmail },
      });
    }
    if (!row) {
      row = this.connections.create({
        userId,
        provider: 'google',
        status: 'active',
        refreshTokenEnc: this.crypto.encrypt(tokens.refresh_token),
        googleAccountEmail: accountEmail,
        googleCalendarId: 'primary',
        googleSyncToken: null,
        icalUrlEnc: null,
        showEventTitles: true,
      });
    } else {
      row.status = 'active';
      row.refreshTokenEnc = this.crypto.encrypt(tokens.refresh_token);
      row.googleAccountEmail = accountEmail ?? row.googleAccountEmail;
      row.googleCalendarId = row.googleCalendarId ?? 'primary';
      row.googleSyncToken = null;
      row.lastError = null;
    }
    await this.connections.save(row);
    try {
      await this.sync.syncGoogleConnection(row.id, { softFail: true, pushSlots: true });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`Sync inicial pós-OAuth ${row.id}: ${msg}`);
    }
    try {
      await this.watch.registerWatchForConnection(row.id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`Google watch pós-OAuth ${row.id}: ${msg}`);
    }
    return userId;
  }

  async getAccessToken(connection: ProfessionalCalendarConnection): Promise<string> {
    if (!connection.refreshTokenEnc) throw new BadRequestException('Conexão Google sem refresh token.');
    const refresh = this.crypto.decrypt(connection.refreshTokenEnc);
    const tokens = await refreshGoogleAccessToken(refresh, this.clientId(), this.clientSecret());
    return tokens.access_token;
  }

  async revokeConnection(connectionId: string, userId: string) {
    const row = await this.connections.findOne({ where: { id: connectionId, userId } });
    if (!row) throw new NotFoundException('Conexão não encontrada.');
    try {
      await this.watch.stopWatchForConnection(row, { quiet: true });
    } catch {
      /* ignore */
    }
    if (row.refreshTokenEnc) {
      try {
        const refresh = this.crypto.decrypt(row.refreshTokenEnc);
        await revokeGoogleToken(refresh);
      } catch {
        /* ignore */
      }
    }
    row.status = 'revoked';
    row.refreshTokenEnc = null;
    row.googleSyncToken = null;
    await this.connections.save(row);
  }
}