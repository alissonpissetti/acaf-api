import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PermissionsGuard } from '../access-control/permissions.guard';
import { RequirePermissions } from '../access-control/require-permissions.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { JobDefinition } from './job-definition.entity';
import { JobRun } from './job-run.entity';
import { JobRunnerService } from './job-runner.service';

@Controller('jobs')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('jobs.manage')
export class JobsAdminController {
  constructor(
    @InjectRepository(JobDefinition)
    private readonly definitions: Repository<JobDefinition>,
    @InjectRepository(JobRun)
    private readonly runs: Repository<JobRun>,
    private readonly runner: JobRunnerService,
  ) {}

  @Get()
  async listJobs() {
    const defs = await this.definitions.find({ order: { id: 'ASC' } });
    const enriched = await Promise.all(
      defs.map(async (def) => {
        const lastRun = await this.runs.findOne({
          where: { jobId: def.id },
          order: { startedAt: 'DESC' },
        });
        return { ...def, lastRun };
      }),
    );
    return enriched;
  }

  @Get(':id/runs')
  async listRuns(
    @Param('id') id: string,
    @Query('page') pageRaw?: string,
    @Query('pageSize') pageSizeRaw?: string,
  ) {
    const def = await this.definitions.findOne({ where: { id } });
    if (!def) throw new NotFoundException('Job não encontrado');
    const page = Math.max(1, Number(pageRaw) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeRaw) || 20));
    const [items, total] = await this.runs.findAndCount({
      where: { jobId: id },
      order: { startedAt: 'DESC' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return { items, total, page, pageSize };
  }

  @Post(':id/run')
  async runNow(@Param('id') id: string, @Body() body?: { metadata?: Record<string, unknown> }) {
    const def = await this.definitions.findOne({ where: { id } });
    if (!def) throw new NotFoundException('Job não encontrado');
    const run = await this.runner.runManual(id, body?.metadata);
    return run;
  }

  @Patch(':id')
  async patchJob(@Param('id') id: string, @Body() body: { enabled?: boolean }) {
    const def = await this.definitions.findOne({ where: { id } });
    if (!def) throw new NotFoundException('Job não encontrado');
    if (typeof body.enabled === 'boolean') {
      def.enabled = body.enabled;
      await this.definitions.save(def);
    }
    return def;
  }
}