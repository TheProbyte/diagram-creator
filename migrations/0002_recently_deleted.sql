-- Deleted diagrams stay restorable for 30 days (see TRASH_DAYS in the Worker).
ALTER TABLE diagrams ADD COLUMN deleted_at INTEGER;
CREATE INDEX diagrams_deleted ON diagrams(deleted_at) WHERE deleted_at IS NOT NULL;
