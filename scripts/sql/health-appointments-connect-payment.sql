-- Vincula consulta ao pagamento avulso (estorno no cancelamento pelo app).
-- Execute se DB_SYNC=false. Ignore erro "Duplicate column" se já existir.

ALTER TABLE acaf_health_appointments ADD COLUMN connect_one_time_payment_id VARCHAR(64) NULL;