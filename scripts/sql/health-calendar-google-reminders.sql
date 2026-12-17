-- Lembretes Google Agenda (eventos criados pelo Movly). Executar se DB_SYNC=false.
-- Padrão: desligado (sem popup/e-mail herdado da agenda Google).
ALTER TABLE acaf_professional_calendar_connections
  ADD COLUMN google_reminders_enabled TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN google_reminder_minutes INT NOT NULL DEFAULT 10;
