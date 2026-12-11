import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JobRunnerService } from '../jobs/job-runner.service';
import { GoogleCalendarSyncService } from './google-calendar-sync.service';
import { GoogleCalendarWatchService } from './google-calendar-watch.service';
import { IcalSubscriptionService } from './ical-subscription.service';

const GOOGLE_FALLBACK_TICK_MS = 15 * 60 * 1000;
const GOOGLE_WATCH_RENEW_MS = 12 * 60 * 60 * 1000;
const ICAL_TICK_MS = 15 * 60 * 1000;

@Injectable()
export class HealthCalendarScheduler implements OnModuleInit {
  private readonly logger = new Logger(HealthCalendarScheduler.name);

  constructor(
    private readonly config: ConfigService,
    private readonly jobRunner: JobRunnerService,
    private readonly googleSync: GoogleCalendarSyncService,
    private readonly googleWatch: GoogleCalendarWatchService,
    private readonly ical: IcalSubscriptionService,
  ) {}

  onModuleInit() {
    if (this.config.get('HEALTH_CALENDAR_SYNC_ENABLED', 'true') !== 'true') {
      this.logger.log(
        'Sync periódico de calendários saúde desativado (use «Sincronizar» no portal ou HEALTH_CALENDAR_SYNC_ENABLED=true).',
      );
      return;
    }
    this.jobRunner.registerInterval({
      jobId: 'health-calendar-google-watch-renew',
      intervalMs: GOOGLE_WATCH_RENEW_MS,
      handler: () => this.googleWatch.renewDueWatches(),
    });
    this.jobRunner.registerInterval({
      jobId: 'health-calendar-google-sync-fallback',
      intervalMs: GOOGLE_FALLBACK_TICK_MS,
      handler: () => this.googleSync.syncAllActiveGoogleFallback(),
    });
    this.jobRunner.registerInterval({
      jobId: 'health-calendar-ical-sync',
      intervalMs: ICAL_TICK_MS,
      handler: () => this.ical.syncAllActiveIcal(),
    });
    this.logger.log('Jobs de sync Google/iCal (agenda saúde) registrados.');
  }
}