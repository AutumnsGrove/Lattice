-- Migration 132: each subscription remembers what it has been sent
-- Database: D1 (SQLite) - grove-engine-db
--
-- The digest cleared `pending_notifications` for a grove at the end of a run that
-- succeeded, so whichever timezone group happened to be eligible first received
-- the post and deleted it for everyone else (#1893). A subscriber's eligibility is
-- a single local hour, so the other groups never saw that post at all.
--
-- Delivery is now per subscription instead of per run. A run sends everything
-- published after that subscription's mark and moves the mark only when the send
-- succeeds; the queue itself is never deleted on send, just aged out.
--
-- Backfilled from `created_at` — the moment the reader subscribed — so nobody
-- receives a backlog of posts published before they asked to follow.
--
-- `attempts` (131) counted failed *runs* against a row. The row is no longer the
-- unit of delivery, so a row-level attempt count has nothing left to count; the
-- mark simply does not move until a send works.

ALTER TABLE subscriptions ADD COLUMN last_digest_at INTEGER;

UPDATE subscriptions
   SET last_digest_at = COALESCE(created_at, unixepoch())
 WHERE last_digest_at IS NULL;

ALTER TABLE pending_notifications DROP COLUMN attempts;
