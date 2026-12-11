/**
 * Catálogo canônico de jobs (workers + crons).
 * Sincronizado em `acaf_job_definitions` na subida do serviço jobs.
 */
export type JobCatalogEntry = {
  id: string;
  name: string;
  description: string;
  category: 'cron' | 'manual';
  /** Intervalo em ms (somente cron). */
  intervalMs?: number;
  /** Variável de ambiente que desliga o job quando 0/false (documentação + UI). */
  envFlag?: string;
  defaultEnabled: boolean;
};

export const JOB_CATALOG: JobCatalogEntry[] = [
  {
    id: 'associate-repasse-daily',
    name: 'Snapshot diário — vidas pagantes / repasse',
    description: 'Grava snapshot idempotente por dia civil (America/Sao_Paulo) no partner store.',
    category: 'cron',
    intervalMs: 60 * 60 * 1000,
    defaultEnabled: true,
  },
  {
    id: 'social-buffer-sync',
    name: 'Sincronização Buffer (redes sociais)',
    description: 'Atualiza status das publicações agendadas no Buffer.',
    category: 'cron',
    intervalMs: 12 * 60 * 1000,
    envFlag: 'BUFFER_SYNC_ENABLED',
    defaultEnabled: true,
  },
  {
    id: 'social-manual-reminders',
    name: 'Lembretes publicação manual',
    description: 'Notifica responsáveis ~15 min antes do horário de post manual.',
    category: 'cron',
    intervalMs: 60_000,
    envFlag: 'SOCIAL_MANUAL_REMINDER_ENABLED',
    defaultEnabled: true,
  },
  {
    id: 'evolution-inbox-media',
    name: 'Evolution — inbox e mídia',
    description: 'Catch-up e jobs noturnos de mídia e reparo de inbox WhatsApp.',
    category: 'cron',
    intervalMs: 15 * 60 * 1000,
    envFlag: 'EVOLUTION_INBOX_JOBS_ENABLED',
    defaultEnabled: true,
  },
  {
    id: 'association-member-consult',
    name: 'Consulta associados (noite)',
    description: 'Sincroniza cadastro de associados via API de consulta das federações.',
    category: 'cron',
    intervalMs: 15 * 60 * 1000,
    envFlag: 'ASSOCIATION_MEMBER_CONSULT_JOBS_ENABLED',
    defaultEnabled: true,
  },
  {
    id: 'connect-transactions-backfill',
    name: 'Backfill transações Connect / Asaas',
    description: 'Relinka recebíveis e transações de assinatura (manual, idempotente).',
    category: 'manual',
    defaultEnabled: true,
  },
];