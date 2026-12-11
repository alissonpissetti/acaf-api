import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AssociationsJobsModule } from '../associations/associations-jobs.module';
import { EvolutionJobsModule } from '../evolution/evolution-jobs.module';
import { FinanceJobsModule } from '../asaas/finance-jobs.module';
import { HealthCalendarJobsModule } from '../health-calendar/health-calendar-jobs.module';
import { PartnerJobsModule } from '../partner/partner-jobs.module';
import { SocialPostsJobsModule } from '../social-posts/social-posts-jobs.module';
import { buildTypeOrmOptions } from '../database/typeorm-entities';
import { JobsPlatformModule } from './jobs-platform.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => buildTypeOrmOptions(config),
    }),
    AuthModule,
    JobsPlatformModule,
    PartnerJobsModule,
    SocialPostsJobsModule,
    EvolutionJobsModule,
    AssociationsJobsModule,
    FinanceJobsModule,
    HealthCalendarJobsModule,
  ],
})
export class JobsAppModule {}