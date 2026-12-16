import { Module } from '@nestjs/common';
import { AssociateRepasseDailyScheduler } from './associate-repasse-daily.scheduler';
import { PayoutReleaseScheduler } from './payout-release.scheduler';
import { PartnerModule } from './partner.module';

@Module({
  imports: [PartnerModule],
  providers: [AssociateRepasseDailyScheduler, PayoutReleaseScheduler],
})
export class PartnerJobsModule {}