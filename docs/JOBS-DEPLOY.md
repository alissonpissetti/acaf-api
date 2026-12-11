# Deploy: acaf-jobs (jobs.sejamovly.com)

## Arquitetura

| Serviço Coolify | Imagem | Start command | Porta |
|-----------------|--------|---------------|-------|
| **acaf-api** | `acaf-api/Dockerfile` | `node dist/main.js` | 8787 |
| **acaf-jobs** | `acaf-api/Dockerfile` (mesma) | `node dist/main-jobs.js` | 8788 (health) |
| **acaf-jobs-adm** | `acaf-jobs-adm/Dockerfile` | nginx | 80 |

## Checklist de migração

1. Deploy **acaf-jobs** com schedulers; conferir `GET /health`, `GET /ready` e tabelas `acaf_job_definitions` / `acaf_job_runs`.
2. Validar logs dos 5 crons + job manual de backfill Connect.
3. Deploy **acaf-api** sem schedulers (processo `main` apenas).
4. Deploy **acaf-jobs-adm** com `API_BACKEND_URL` apontando para o serviço jobs (rede interna Coolify).
5. Conceder permissão `jobs.manage` ao grupo administrador (seed de navegação já inclui o item).

## Variáveis

- **Compartilhadas** com a API: `DATABASE_URL`, `JWT_SECRET`, `DB_SYNC`, integrações (Buffer, Evolution, Asaas, etc.).
- **Jobs only**: flags `*_JOBS_*`, `BUFFER_SYNC_ENABLED`, `SOCIAL_MANUAL_REMINDER_ENABLED` — podem ficar só no serviço jobs.

## Desenvolvimento local

```bash
# Terminal 1 — API
cd acaf-api && npm run start:dev

# Terminal 2 — Jobs (porta 8788; variável JOBS_PORT, não PORT da API)
cd acaf-api && npm run start:jobs:dev

# Terminal 3 — UI
cd acaf-jobs-adm && npm run dev
# Proxy dev: login → API principal :8787; /api/jobs → main-jobs :8788 (ver acaf-jobs-adm/.env.example)
```

## CI

`npm run build` na API executa `verify:api-no-schedulers` — schedulers não podem voltar aos módulos REST.