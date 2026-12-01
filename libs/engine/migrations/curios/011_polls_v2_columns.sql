-- Migration 011: the polls v2 columns the panel has been asking for
--
-- `093_polls_v2.sql` added `container_style` and `status` to a `polls` table in the
-- **engine** database, and closed with the note "the polls v2 schema lives in the
-- curios DB instead". It does not: `curios/001_initial_schema.sql` creates the
-- table without either column, and no curio migration added them afterwards.
--
-- So the two statements that matter have been failing since the curios DB split:
--
--   SELECT … container_style, status …   → "no such column", swallowed by the
--                                          `.catch(() => ({ results: [] }))` in
--                                          the panel's load, which is why an
--                                          owner with polls sees an empty panel
--   INSERT … container_style …           → 500, shown as "We couldn't save that"
--
-- Both defaults match what the panel and `093` used, so existing rows read back
-- exactly as they did.

ALTER TABLE polls ADD COLUMN container_style TEXT NOT NULL DEFAULT 'glass';
ALTER TABLE polls ADD COLUMN status TEXT NOT NULL DEFAULT 'active';

CREATE INDEX IF NOT EXISTS idx_polls_tenant_status
  ON polls(tenant_id, status);
