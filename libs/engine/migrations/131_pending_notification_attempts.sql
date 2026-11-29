-- Migration 131: give the digest a retry budget
-- Database: D1 (SQLite) - grove-engine-db
--
-- The digest worker cleared `pending_notifications` for a tenant at the end of
-- the run that first touched those rows, whether or not the sends succeeded —
-- so one bad night at Zephyr deleted posts that nobody had received (#1862).
--
-- Rows now stay until every send in a run succeeds. `attempts` is how a row that
-- cannot be delivered eventually stops being retried instead of living in the
-- table forever: the worker gives up after MAX_ATTEMPTS runs and says so in the
-- run summary.
--
-- Existing rows start at 0, which is accurate: they have never been sent.

ALTER TABLE pending_notifications ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
