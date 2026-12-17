# Agenda saúde · Google / iCal

## Variáveis de ambiente

| Variável | Descrição |
|----------|-----------|
| `GOOGLE_CALENDAR_CLIENT_ID` | OAuth Client ID (Google Cloud Console) |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | OAuth Client Secret |
| `GOOGLE_CALENDAR_REDIRECT_URI` | Callback público, ex. `https://api.seudominio.com/api/partner/health/calendar/connections/google/callback` |
| `CALENDAR_TOKEN_ENCRYPTION_KEY` | Segredo ≥ 32 caracteres para AES (refresh token e URLs iCal) |
| `HEALTH_PARTNER_PORTAL_URL` | URL do portal saúde (redirect pós-OAuth), ex. `http://localhost:5217` |
| `HEALTH_CALENDAR_SYNC_ENABLED` | `true` (padrão) no processo **jobs** — renovação de watch + polling plano B |
| `GOOGLE_CALENDAR_WEBHOOK_URL` | **HTTPS** público, ex. `https://api…/api/public/google/calendar/webhook` |
| `HEALTH_CALENDAR_GOOGLE_WATCH_ENABLED` | `true` (padrão) — desliga push se `false` |

## Google Cloud

1. Criar projeto → APIs & Services → Enable **Google Calendar API**.
2. OAuth consent screen → **Data access** → adicionar escopos:
   - `.../auth/calendar.readonly` (ler eventos)
   - `.../auth/calendar.events` (criar/alterar consultas Movly)
   Sem isso o token vem só com e-mail e o sync retorna **403 insufficient authentication scopes**.
3. Credentials → OAuth client (Web) com redirect URI acima.
4. Profissional conecta pelo portal **Agenda** → eventos Movly levam `extendedProperties.private.movlyAppointmentId`.
5. **Novo agendamento** no portal (`POST .../appointments`) cria evento no calendário **`primary`** do Google conectado (título `Consulta · {paciente}`, fuso `America/Sao_Paulo`, cor **azul** `colorId=9`) e **remove** o evento amarelo do mesmo horário da grade, para não duplicar. Horários livres da grade usam cor **amarela** `colorId=5`. Ao **cancelar** ou **reagendar** a consulta, o horário liberado na grade volta como evento amarelo no Google (se ainda houver faixa na programação e ninguém ocupa o horário).
   - Paciente só com **nome** é permitido (sem usuário Movly). Telefone, e-mail e CPF são opcionais (`patient_user_id`, `patient_email`, `patient_cpf` na tabela).
5. Enquanto o app estiver **em teste / não verificado**, na tela do Google use **Continuar** (não «Voltar à segurança»). Cadastre e-mails em **Usuários de teste** na tela de consentimento.

## iCal (Outlook / Apple)

1. No calendário do provedor, copie o **link de assinatura** (ICS/HTTPS).
2. Cole no portal em **Calendários conectados** — somente leitura; blocos reduzem disponibilidade.

## Webhook Google (tempo quase real)

Com `GOOGLE_CALENDAR_WEBHOOK_URL` em **HTTPS** acessível na internet:

1. Ao conectar o Google (ou «Sincronizar»), a API registra `events.watch` no calendário `primary`.
2. O Google faz `POST` em `/api/public/google/calendar/webhook` quando há mudanças.
3. A API responde `200` imediato e roda **um** pull incremental (`syncToken`) na conexão (debounce ~3s).
4. O canal expira em até ~7 dias — job `health-calendar-google-watch-renew` renova a cada 12h.

**Plano B (sem webhook ou canal expirado):** pull incremental no máximo a cada ~15 min (jobs + carga da agenda + portal a cada 15 min com aba aberta). Em dev local use ngrok/Cloudflare Tunnel na URL do webhook ou deixe `GOOGLE_CALENDAR_WEBHOOK_URL` vazio.

Rodar `scripts/sql/health-calendar-google-watch.sql` se `DB_SYNC=false`.

## Jobs

O sync periódico roda no binário `main-jobs` (`HealthCalendarJobsModule`), não na API HTTP (o webhook roda no **main** HTTP).

Sync manual: `POST /api/partner/health/calendar/connections/:id/sync` — **bidirecional (Google)**:
1. **Lê** eventos do Google → blocos ocupados + atualiza consultas com `movlyAppointmentId`.
2. **Envia** consultas Movly confirmadas sem evento no Google (ou atualiza as já vinculadas) e **remove** canceladas do Google.
3. Re-registra o **watch** do webhook quando configurado.

Só entram eventos do calendário **`primary`** do Google conectado.

Os bloqueios exibidos na agenda da unidade vêm dos profissionais **vinculados à unidade** e da **conta que está logada** (quem conectou o Google). Conecte o Google com o mesmo usuário que atende naquela unidade, ou garanta que o profissional da unidade tenha feito a conexão.

## Tabelas (TypeORM)

- `acaf_professional_calendar_connections`
- `acaf_external_calendar_blocks` (`title`, `description`, `location` vindos do Google/iCal)

Com `DB_SYNC=false`, adicione colunas se necessário:

```sql
ALTER TABLE acaf_external_calendar_blocks
  ADD COLUMN description TEXT NULL,
  ADD COLUMN location VARCHAR(512) NULL;

ALTER TABLE acaf_professional_calendar_connections
  ADD COLUMN google_account_email VARCHAR(320) NULL;
```

Várias contas Google por usuário Movly: uma linha por `google_account_email`. A **primeira** conectada envia consultas Movly para o Google; as demais importam bloqueios.

Bloquear ou liberar um horário na grade:

- `PUT /api/units/:unitId/modality-slot-overrides` com corpo `{ overrides, googleSyncSlot: { occurrenceDate, slotTemplateId } }` (salva + sync), ou
- `POST /api/units/:unitId/modality-slot-google-sync` com `{ occurrenceDate, slotTemplateId }`.

Remove ou recria o evento `movlySlotKey` no Google na hora (conta primária).

**Quota Google:** o sync normal **não** reenvia todos os slots (só consultas + leitura). Bloqueio/liberação manda **1 evento**. Envio em massa de slots só na conexão OAuth (`pushSlots`) ou `POST …/sync?pushSlots=1`, com no máximo 24 gravações por vez e sem PATCH em massa.

**Google → Movly (horários de atendimento):** ao sincronizar, eventos com `movlySlotKey` na conta Google **primária** atualizam a grade: mudança de início/fim vira override `patch` naquele dia; exclusão no Google vira `cancel` (bloqueio). Consultas (`movlyAppointmentId`) não alteram a grade semanal.
- `acaf_health_appointments`

Com `DB_SYNC=false`, rode `scripts/sql/health-appointments-patient-contact.sql` (colunas `patient_user_id`, `patient_email`, `patient_cpf`). Sem isso, **nenhum** agendamento novo grava no banco.
## Lembretes no Google Agenda

Eventos criados pelo Movly (consultas e horários da grade) são enviados com `reminders` explícito:
- Padrão (novas e antigas conexões): `useDefault=false`, `overrides=[]` (sem pop-up/e-mail).
- Opt-in: `overrides=[{method:'popup', minutes}]` com minutes em 5/10/15/30/60/1440.
- Config por conexão: colunas `google_reminders_enabled` / `google_reminder_minutes`; `PATCH /partner/health/calendar/connections/:id/google-reminders` `{ enabled, minutesBefore }` (reaplica com sync + pushSlots em background).
- SQL manual (DB_SYNC=false): `scripts/sql/health-calendar-google-reminders.sql`.
