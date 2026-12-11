import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EvolutionInboxJobsScheduler } from './evolution-inbox-jobs.scheduler';
import { EvolutionInstance } from './evolution-instance.entity';
import { EvolutionModule } from './evolution.module';

@Module({
  imports: [EvolutionModule, TypeOrmModule.forFeature([EvolutionInstance])],
  providers: [EvolutionInboxJobsScheduler],
})
export class EvolutionJobsModule {}