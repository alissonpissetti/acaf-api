#!/usr/bin/env node
/**
 * Garante que schedulers de jobs não estão registrados nos módulos da API pública.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', 'src');

const forbidden = [
  { file: 'partner/partner.module.ts', symbol: 'AssociateRepasseDailyScheduler' },
  { file: 'partner/partner.module.ts', symbol: 'PayoutReleaseScheduler' },
  { file: 'social-posts/social-posts.module.ts', symbol: 'SocialPostsSyncScheduler' },
  { file: 'social-posts/social-posts.module.ts', symbol: 'SocialPostsManualReminderScheduler' },
  { file: 'evolution/evolution.module.ts', symbol: 'EvolutionInboxJobsScheduler' },
  { file: 'associations/associations.module.ts', symbol: 'AssociationMemberConsultSyncScheduler' },
];

let failed = false;
for (const { file, symbol } of forbidden) {
  const full = path.join(root, file);
  const text = fs.readFileSync(full, 'utf8');
  if (text.includes(symbol)) {
    console.error(`[verify-api-no-schedulers] ${file} ainda referencia ${symbol}`);
    failed = true;
  }
}

const jobsApp = path.join(root, 'jobs/jobs-app.module.ts');
if (!fs.existsSync(jobsApp)) {
  console.error('[verify-api-no-schedulers] jobs-app.module.ts ausente');
  failed = true;
}

if (failed) process.exit(1);
console.log('verify-api-no-schedulers: OK');