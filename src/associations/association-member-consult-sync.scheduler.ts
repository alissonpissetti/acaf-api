import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JobRunnerService } from '../jobs/job-runner.service';
import { AssociationMemberConsultSyncService } from './association-member-consult-sync.service';
import { AssociationsService } from './associations.service';

const JOB_TICK_MS = 15 * 60 * 1000;
const TZ = 'America/Sao_Paulo';

function saoPauloHour(): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hour: 'numeric',
    hour12: false,
  }).formatToParts(new Date());
  return Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
}

function saoPauloDayKey(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: TZ });
}

@Injectable()
export class AssociationMemberConsultSyncScheduler implements OnModuleInit {
  private readonly logger = new Logger(AssociationMemberConsultSyncScheduler.name);
  private readonly inFlight = new Set<string>();
  private lastRunDayByAssociation = new Map<string, string>();

  constructor(
    private readonly config: ConfigService,
    private readonly associations: AssociationsService,
    private readonly sync: AssociationMemberConsultSyncService,
    private readonly jobRunner: JobRunnerService,
  ) {}

  onModuleInit() {
    this.jobRunner.registerInterval({
      jobId: 'association-member-consult',
      intervalMs: JOB_TICK_MS,
      envEnabled: () => this.jobsEnabled(),
      handler: () => this.tick(),
    });
    this.logger.log('Sync noturno consulta associados registrado no job runner (tick 15 min).');
  }

  private jobsEnabled(): boolean {
    const flag = String(
      this.config.get<string>('ASSOCIATION_MEMBER_CONSULT_JOBS_ENABLED', 'true'),
    ).toLowerCase();
    return flag !== '0' && flag !== 'false';
  }

  private nightWindowBounds(): { start: number; end: number } {
    const start = Number(this.config.get<string>('ASSOCIATION_MEMBER_CONSULT_NIGHTLY_HOUR_START', '22'));
    const end = Number(this.config.get<string>('ASSOCIATION_MEMBER_CONSULT_NIGHTLY_HOUR_END', '24'));
    return {
      start: Number.isFinite(start) ? start : 22,
      end: Number.isFinite(end) ? end : 24,
    };
  }

  private inNightWindow(): boolean {
    const { start, end } = this.nightWindowBounds();
    const hour = saoPauloHour();
    return hour >= start && hour < end;
  }

  private async tick(): Promise<void> {
    if (!this.inNightWindow()) return;

    const dayKey = saoPauloDayKey();
    const rows = await this.associations.listEligibleForAutoMemberConsult();

    for (const row of rows) {
      if (!row.memberConsultApiKey?.trim()) continue;
      if (this.lastRunDayByAssociation.get(row.id) === dayKey) continue;
      if (this.inFlight.has(row.id)) continue;

      this.inFlight.add(row.id);
      try {
        const summary = await this.sync.runNightlyForAssociation(row);
        this.lastRunDayByAssociation.set(row.id, dayKey);
        this.logger.log(
          `Associação ${row.slug}: sync noturno concluído — ${summary.processed} CNPJ(s), ${summary.updated} atualizado(s), ${summary.errors} erro(s).`,
        );
      } catch (err) {
        this.logger.warn(
          `Associação ${row.slug}: falha no sync noturno — ${err instanceof Error ? err.message : 'erro'}.`,
        );
      } finally {
        this.inFlight.delete(row.id);
      }
    }
  }
}