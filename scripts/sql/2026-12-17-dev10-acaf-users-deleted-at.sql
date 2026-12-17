-- DEV-10 · Exclusão de conta (soft delete + anonimização) — coluna acaf_users.deleted_at
--
-- O acaf-api usa TypeORM com synchronize (DB_SYNC=true): ao subir a API com o código novo,
-- o TypeORM cria esta coluna automaticamente. Use este script apenas se o banco estiver com
-- DB_SYNC=false ou se preferir aplicar manualmente antes do deploy (operação aditiva, nullable,
-- não altera dados existentes).
--
-- MariaDB/MySQL:
ALTER TABLE acaf_users
  ADD COLUMN IF NOT EXISTS deleted_at DATETIME NULL DEFAULT NULL;

-- Conferência:
-- SHOW COLUMNS FROM acaf_users LIKE 'deleted_at';
