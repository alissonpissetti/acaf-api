import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { JobRunnerService } from '../jobs/job-runner.service';
import { PayoutReleaseService } from './payout-release.service';

/**
 * Libera saldo de saque quando o Asaas compensa o pagamento (rede de segurança do webhook):
 * reconsulta cobranças pendentes na data prevista de crédito.
 */
const TICK_MS = 30 * 60 * 1000;

@Injectable()
export class PayoutReleaseScheduler implements OnModuleInit {
  private readonly logger = new Logger(PayoutReleaseScheduler.name);

  constructor(
    private readonly releases: PayoutReleaseService,
    private readonly jobRunner: JobRunnerService,
  ) {}

  onModuleInit() {
    this.jobRunner.registerInterval({
      jobId: 'payout-release-asaas-credit',
      intervalMs: TICK_MS,
      handler: () => this.tick(),
    });
    this.logger.log(
      'Liberação de saldo (compensação Asaas) registrada no job runner.',
    );
  }

  async tick() {
    try {
      const { checked, released } = await this.releases.refreshDue();
      if (checked > 0) {
        this.logger.log(
          'Compensação Asaas: ' +
            checked +
            ' cobrança(s) consultada(s), ' +
            released +
            ' liberada(s).',
        );
      }
    } catch (err) {
      this.logger.warn('Compensação Asaas: ' + (err as Error).message);
    }
  }
}
