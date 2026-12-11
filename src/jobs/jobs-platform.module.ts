import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessControlModule } from '../access-control/access-control.module';
import { JobDefinition } from './job-definition.entity';
import { JobRun } from './job-run.entity';
import { JobRunnerService } from './job-runner.service';
import { JobsAdminController } from './jobs-admin.controller';
import { JobsHealthController } from './jobs-health.controller';
import { JobsSeedService } from './jobs-seed.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([JobDefinition, JobRun]), AccessControlModule],
  controllers: [JobsAdminController, JobsHealthController],
  providers: [JobRunnerService, JobsSeedService],
  exports: [JobRunnerService, TypeOrmModule],
})
export class JobsPlatformModule {}