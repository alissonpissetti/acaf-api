-- Campos de paciente (usuário Movly ou contato para convite futuro).
-- Execute se DB_SYNC=false. Ignore erro "Duplicate column" se já existirem.

ALTER TABLE acaf_health_appointments ADD COLUMN patient_user_id CHAR(36) NULL;
ALTER TABLE acaf_health_appointments ADD COLUMN patient_email VARCHAR(255) NULL;
ALTER TABLE acaf_health_appointments ADD COLUMN patient_cpf CHAR(11) NULL;