import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type CalendarConnectionProvider = 'google' | 'ical_url';
export type CalendarConnectionStatus = 'active' | 'error' | 'revoked';

@Entity('acaf_professional_calendar_connections')
@Index(['userId', 'provider'])
@Index(['userId', 'googleAccountEmail'])
export class ProfessionalCalendarConnection {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ type: 'varchar', length: 16 })
  provider: CalendarConnectionProvider;

  @Column({ type: 'varchar', length: 16, default: 'active' })
  status: CalendarConnectionStatus;

  @Column({ name: 'refresh_token_enc', type: 'text', nullable: true })
  refreshTokenEnc: string | null;

  @Column({ name: 'ical_url_enc', type: 'text', nullable: true })
  icalUrlEnc: string | null;

  @Column({ name: 'google_account_email', type: 'varchar', length: 320, nullable: true })
  googleAccountEmail: string | null;

  @Column({ name: 'google_calendar_id', type: 'varchar', length: 256, nullable: true })
  googleCalendarId: string | null;

  @Column({ name: 'google_sync_token', type: 'text', nullable: true })
  googleSyncToken: string | null;

  @Column({ name: 'google_watch_channel_id', type: 'varchar', length: 64, nullable: true })
  googleWatchChannelId: string | null;

  @Column({ name: 'google_watch_resource_id', type: 'varchar', length: 128, nullable: true })
  googleWatchResourceId: string | null;

  @Column({ name: 'google_watch_expires_at', type: 'datetime', nullable: true })
  googleWatchExpiresAt: Date | null;

  @Column({ name: 'google_watch_token', type: 'varchar', length: 128, nullable: true })
  googleWatchToken: string | null;

  @Column({ name: 'last_synced_at', type: 'datetime', nullable: true })
  lastSyncedAt: Date | null;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError: string | null;

  @Column({ name: 'show_event_titles', type: 'boolean', default: false })
  showEventTitles: boolean;

  /** Lembretes (popup) nos eventos Movly no Google. Padrão: desligado. */
  @Column({ name: 'google_reminders_enabled', type: 'boolean', default: false })
  googleRemindersEnabled: boolean;

  /** Antecedência do lembrete, em minutos (5, 10, 15, 30, 60, 1440). */
  @Column({ name: 'google_reminder_minutes', type: 'int', default: 10 })
  googleReminderMinutes: number;

  @CreateDateColumn({ name: 'created_at', type: 'datetime' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime' })
  updatedAt: Date;
}