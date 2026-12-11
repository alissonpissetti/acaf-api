import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JOB_CATALOG } from './job-catalog';
import { JobDefinition } from './job-definition.entity';

@Injectable()
export class JobsSeedService implements OnModuleInit {
  private readonly logger = new Logger(JobsSeedService.name);

  constructor(
    @InjectRepository(JobDefinition)
    private readonly definitions: Repository<JobDefinition>,
  ) {}

  async onModuleInit(): Promise<void> {
    for (const entry of JOB_CATALOG) {
      const existing = await this.definitions.findOne({ where: { id: entry.id } });
      if (existing) {
        existing.name = entry.name;
        existing.description = entry.description;
        existing.category = entry.category;
        existing.intervalMs = entry.intervalMs ?? null;
        existing.envFlag = entry.envFlag ?? null;
        await this.definitions.save(existing);
        continue;
      }
      const row = this.definitions.create({
        id: entry.id,
        name: entry.name,
        description: entry.description,
        category: entry.category,
        intervalMs: entry.intervalMs ?? null,
        envFlag: entry.envFlag ?? null,
        enabled: entry.defaultEnabled,
      });
      await this.definitions.save(row);
    }
    this.logger.log(`Catálogo de jobs sincronizado (${JOB_CATALOG.length} definições).`);
  }
}