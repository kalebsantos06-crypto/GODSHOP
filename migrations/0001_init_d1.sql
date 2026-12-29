-- GODSHOP Pro — Cloudflare D1 (SQLite) Initial Schema
-- Database: godshop-db (Binding: DB)

CREATE TABLE IF NOT EXISTS auth_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT DEFAULT '',
  role TEXT DEFAULT 'admin',
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);

CREATE TABLE IF NOT EXISTS cloud_records (
  table_name TEXT NOT NULL,
  id TEXT NOT NULL,
  user_id TEXT DEFAULT '',
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (table_name, id)
);

CREATE INDEX IF NOT EXISTS idx_cloud_records_table ON cloud_records(table_name, deleted);
CREATE INDEX IF NOT EXISTS idx_cloud_records_table_id_deleted ON cloud_records(table_name, id, deleted);
CREATE INDEX IF NOT EXISTS idx_cloud_records_user ON cloud_records(table_name, user_id);

CREATE TABLE IF NOT EXISTS store_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public_sales (
  id TEXT PRIMARY KEY,
  sale_data TEXT NOT NULL,
  signature_data TEXT,
  signed_at TEXT,
  signed_ip TEXT,
  client_name TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  used_at TEXT,
  expires_at TEXT NOT NULL,
  client_data TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public_clients (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_cadastro TEXT,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_public_clients_user ON public_clients(user_id);

CREATE TABLE IF NOT EXISTS pairing_tokens (
  code TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
