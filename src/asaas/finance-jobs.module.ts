import { Module, OnModuleInit } from '@nestjs/common';
import { ConnectTransactionBackfillService } from './connect-transaction-backfill.service';
import { AsaasModule } from './asaas.module';
import { JobRunnerService } from '../jobs/job-runner.service';

@Module({
  imports: [AsaasModule],
})
export class FinanceJobsModule implements OnModuleInit {
  constructor(
    private readonly runner: JobRunnerService,
    private readonly backfill: ConnectTransactionBackfillService,
  ) {}

  onModuleInit(): void {
    this.runner.registerManual({
      jobId: 'connect-transactions-backfill',
      handler: async (metadata) =>
        this.backfill.run({
          limit: typeof metadata?.limit === 'number' ? metadata.limit : undefined,
          fetchFromAsaas: metadata?.fetchFromAsaas !== false,
        }),
    });
  }
}