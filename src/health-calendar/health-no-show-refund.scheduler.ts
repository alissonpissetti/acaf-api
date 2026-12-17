import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JobRunnerService } from '../jobs/job-runner.service';
import { HealthAttendanceService } from './health-attendance.service';

/** Verifica a cada 5 min consultas pagas cuja janela de check-in fechou sem confirmação. */
const TICK_MS = 5 * 60 * 1000;

@Injectable()
export class HealthNoShowRefundScheduler implements OnModuleInit {
  private readonly logger = new Logger(HealthNoShowRefundScheduler.name);

  constructor(
    private readonly config: ConfigService,
    private readonly jobRunner: JobRunnerService,
    private readonly attendance: HealthAttendanceService,
  ) {}

  onModuleInit() {
    this.jobRunner.registerInterval({
      jobId: 'health-consultation-no-show-refund',
      intervalMs: TICK_MS,
      envEnabled: () =>
        this.config.get<string>('HEALTH_NO_SHOW_REFUND_ENABLED', 'true') === 'true',
      handler: () => this.tick(),
    });
    this.logger.log(
      'Estorno de consulta sem check-in registrado (reservas desde ' +
        this.attendance.noShowRefundSince().toISOString() +
        ').',
    );
  }

  async tick() {
    try {
      const { checked, refunded, failed } = await this.attendance.refundNoShows();
      if (checked > 0) {
        this.logger.log(
          'Consultas sem check-in: ' + checked + ' verificada(s), ' + refunded +
            ' estornada(s), ' + failed.length + ' com falha.',
        );
      }
    } catch (err) {
      this.logger.warn('Consultas sem check-in: ' + (err as Error).message);
    }
  }
}

