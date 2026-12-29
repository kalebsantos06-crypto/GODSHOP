-- GODSHOP Pro — Optimize point lookups for specific records in cloud_records
-- Affected queries: SELECT data FROM cloud_records WHERE table_name = ? AND id = ? AND deleted = 0

CREATE INDEX IF NOT EXISTS idx_cloud_records_table_id_deleted ON cloud_records(table_name, id, deleted);
