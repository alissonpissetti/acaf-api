import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JobRunnerService } from '../jobs/job-runner.service';
import { SocialPostsBufferService } from './social-posts-buffer.service';

const TICK_MS = 12 * 60 * 1000;

@Injectable()
export class SocialPostsSyncScheduler implements OnModuleInit {
  private readonly logger = new Logger(SocialPostsSyncScheduler.name);

  constructor(
    private readonly config: ConfigService,
    private readonly buffer: SocialPostsBufferService,
    private readonly jobRunner: JobRunnerService,
  ) {}

  onModuleInit() {
    this.jobRunner.registerInterval({
      jobId: 'social-buffer-sync',
      intervalMs: TICK_MS,
      envEnabled: () => this.config.get('BUFFER_SYNC_ENABLED', '1') === '1',
      handler: () => this.tick(),
    });
    this.logger.log('Sincronização Buffer registrada no job runner (tick 12 min).');
  }

  async tick() {
    try {
      const result = await this.buffer.syncAll();
      if (result.errors.length) {
        this.logger.warn(`Buffer sync: ${result.errors.slice(0, 3).join(' · ')}`);
      }
    } catch (e) {
      this.logger.warn(e instanceof Error ? e.message : 'Falha no job Buffer.');
    }
  }
}