import { Module } from '@nestjs/common';
import { HealthCalendarModule } from './health-calendar.module';
import { HealthCalendarScheduler } from './health-calendar.scheduler';
import { HealthNoShowRefundScheduler } from './health-no-show-refund.scheduler';
import { JobsPlatformModule } from '../jobs/jobs-platform.module';

@Module({
  imports: [JobsPlatformModule, HealthCalendarModule],
  providers: [HealthCalendarScheduler, HealthNoShowRefundScheduler],
})
export class HealthCalendarJobsModule {}