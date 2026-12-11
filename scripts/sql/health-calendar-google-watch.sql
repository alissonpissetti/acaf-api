-- Webhook Google Calendar (events.watch) — colunas em acaf_professional_calendar_connections
ALTER TABLE acaf_professional_calendar_connections
  ADD COLUMN google_watch_channel_id VARCHAR(64) NULL,
  ADD COLUMN google_watch_resource_id VARCHAR(128) NULL,
  ADD COLUMN google_watch_expires_at DATETIME NULL,
  ADD COLUMN google_watch_token VARCHAR(128) NULL;