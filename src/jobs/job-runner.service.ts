import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { JobDefinition } from './job-definition.entity';
import { JobRun } from './job-run.entity';

export type JobIntervalRegistration = {
  jobId: string;
  intervalMs: number;
  /** Retorna false para não agendar ticks (env flags). */
  envEnabled?: () => boolean;
  handler: () => void | Promise<void>;
};

export type JobManualRegistration = {
  jobId: string;
  handler: (metadata?: Record<string, unknown>) => void | Promise<unknown>;
};

@Injectable()
export class JobRunnerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(JobRunnerService.name);
  private readonly intervals: JobIntervalRegistration[] = [];
  private readonly manualHandlers = new Map<string, JobManualRegistration['handler']>();

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(JobDefinition)
    private readonly definitions: Repository<JobDefinition>,
    @InjectRepository(JobRun)
    private readonly runs: Repository<JobRun>,
  ) {}

  registerInterval(reg: JobIntervalRegistration): void {
    this.intervals.push(reg);
  }

  registerManual(reg: JobManualRegistration): void {
    this.manualHandlers.set(reg.jobId, reg.handler);
  }

  onApplicationBootstrap(): void {
    for (const reg of this.intervals) {
      const tick = () => void this.execute(reg.jobId, 'scheduled', reg.envEnabled, reg.handler);
      void tick();
      setInterval(tick, reg.intervalMs);
      this.logger.log(`Job cron registrado: ${reg.jobId} (intervalo ${reg.intervalMs} ms).`);
    }
  }

  async runManual(jobId: string, metadata?: Record<string, unknown>): Promise<JobRun> {
    const handler = this.manualHandlers.get(jobId);
    if (!handler) {
      throw new Error(`Job manual não registrado: ${jobId}`);
    }
    return this.execute(jobId, 'manual', () => true, () => handler(metadata));
  }

  private async execute(
    jobId: string,
    trigger: 'scheduled' | 'manual',
    envEnabled: (() => boolean) | undefined,
    handler: () => void | Promise<unknown>,
  ): Promise<JobRun> {
    if (envEnabled && !envEnabled()) {
      return this.skippedRun(jobId, trigger, 'desabilitado por env');
    }

    const def = await this.definitions.findOne({ where: { id: jobId } });
    if (def && !def.enabled) {
      return this.skippedRun(jobId, trigger, 'desabilitado no catálogo');
    }

    const lockName = `acaf:job:${jobId}`;
    const locked = await this.tryMysqlLock(lockName);
    if (!locked) {
      return this.skippedRun(jobId, trigger, 'lock indisponível (execução em andamento)');
    }

    const run = this.runs.create({
      jobId,
      status: 'running',
      trigger,
      finishedAt: null,
      error: null,
      metadata: null,
    });
    await this.runs.save(run);

    try {
      const result = await handler();
      run.status = 'success';
      run.finishedAt = new Date();
      if (result !== undefined && result !== null && typeof result === 'object') {
        run.metadata = result as Record<string, unknown>;
      }
      await this.runs.save(run);
      return run;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      run.status = 'failed';
      run.finishedAt = new Date();
      run.error = message.slice(0, 4000);
      await this.runs.save(run);
      this.logger.warn(`Job ${jobId} falhou: ${message}`);
      return run;
    } finally {
      await this.releaseMysqlLock(lockName);
    }
  }

  private async skippedRun(jobId: string, trigger: 'scheduled' | 'manual', reason: string): Promise<JobRun> {
    const run = this.runs.create({
      jobId,
      status: 'skipped',
      trigger,
      finishedAt: new Date(),
      error: null,
      metadata: { reason },
    });
    return this.runs.save(run);
  }

  private async tryMysqlLock(name: string): Promise<boolean> {
    const driver = this.dataSource.driver.options.type;
    if (driver !== 'mysql' && driver !== 'mariadb') {
      return true;
    }
    const rows = await this.dataSource.query('SELECT GET_LOCK(?, 0) AS locked', [name]);
    const locked = Number(rows?.[0]?.locked) === 1;
    return locked;
  }

  private async releaseMysqlLock(name: string): Promise<void> {
    const driver = this.dataSource.driver.options.type;
    if (driver !== 'mysql' && driver !== 'mariadb') {
      return;
    }
    try {
      await this.dataSource.query('SELECT RELEASE_LOCK(?)', [name]);
    } catch {
      // ignore
    }
  }
}