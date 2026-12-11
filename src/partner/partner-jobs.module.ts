import { Module } from '@nestjs/common';
import { AssociateRepasseDailyScheduler } from './associate-repasse-daily.scheduler';
import { PartnerModule } from './partner.module';

@Module({
  imports: [PartnerModule],
  providers: [AssociateRepasseDailyScheduler],
})
export class PartnerJobsModule {}