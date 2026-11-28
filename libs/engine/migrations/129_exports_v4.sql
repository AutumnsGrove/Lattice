-- Migration 129: The export row learns where it is
-- Database: D1 (SQLite) - grove-engine-db
--
-- `storage_exports` was written for a Durable Object that advanced a job through
-- phases and stored its own progress in DO storage. V4 replaces that object with
-- a Cloudflare Workflow, and the row becomes the only thing anyone reads: the
-- page polls it, the cron expires it, support answers questions from it.
--
-- ## What each column is for
--
-- - `items_done` / `items_kind` — the difference between a progress bar that
--   means something and one that sits at 0. `assemble` writes them every 20
--   items; the page reads `items_kind` to say "Packing images — 312 of 487"
--   instead of a bare percentage. Without a kind, 312 of 487 of *what* is a
--   riddle.
-- - `mode` — what was asked for. It exists now, accepting only `'blog'`, so
--   attaching Amber later is a widened check and a catalog branch rather than a
--   migration against live rows. A companion `user_id` column is deliberately
--   **not** here: Amber's files are user-scoped, and that column belongs with
--   the code that reads `storage_files`, not ahead of it.
-- - `upload_id` — the live R2 multipart upload. Cancel and the workflow's
--   rollback handler both need it to abort cleanly; without it, a cancelled
--   export leaves parts in the bucket until R2's 7-day sweep.
-- - `skipped_images` — the files that could not be included, by name. JSON array.
--   A complete export that quietly dropped images is the exact failure #1742
--   exists to end, so the names are kept and printed in the archive's README.
--
-- ## The index
--
-- One active export per tenant used to be a check-then-insert in two processes,
-- which is a race with extra steps. A partial unique index makes the database
-- say no. `failed`, `cancelled`, `complete` and `expired` are not active, so
-- their rows never collide.
--
-- ## Applying
--
-- The ALTERs are not idempotent (SQLite has no `ADD COLUMN IF NOT EXISTS`); the
-- index is. Fresh bootstraps run 054 → 056 → this in order and land in the same
-- shape as production.

-- Per-item progress: how many, and of what kind.
ALTER TABLE storage_exports ADD COLUMN items_done INTEGER NOT NULL DEFAULT 0;
ALTER TABLE storage_exports ADD COLUMN items_kind TEXT;

-- What was asked for. Only 'blog' is accepted today; see the spec's appendix.
ALTER TABLE storage_exports ADD COLUMN mode TEXT NOT NULL DEFAULT 'blog';

-- The live multipart upload, so cancel and rollback can abort it.
ALTER TABLE storage_exports ADD COLUMN upload_id TEXT;

-- Files we could not include, by name (JSON array), surfaced in README.md.
ALTER TABLE storage_exports ADD COLUMN skipped_images TEXT;

-- One active export per tenant, enforced by the database.
--
-- Before the index can exist, any pre-existing duplicates have to go. The old
-- system had no such guard, so a tenant could legitimately be sitting on two
-- active rows (one abandoned mid-alarm, one started later). Failing the index
-- would block the deploy; failing every duplicate would throw away a job someone
-- may still be waiting on. Keeping the newest and closing the rest is the only
-- choice that is true to both.
UPDATE storage_exports
   SET status = 'failed',
       error_message = 'Superseded by a newer export request',
       updated_at = CAST(strftime('%s', 'now') AS INTEGER)
 WHERE status IN ('pending', 'querying', 'assembling', 'uploading', 'notifying')
   AND EXISTS (
     SELECT 1 FROM storage_exports AS newer
      WHERE newer.tenant_id = storage_exports.tenant_id
        AND newer.status IN ('pending', 'querying', 'assembling', 'uploading', 'notifying')
        AND (newer.created_at > storage_exports.created_at
             OR (newer.created_at = storage_exports.created_at AND newer.id > storage_exports.id))
   );

CREATE UNIQUE INDEX IF NOT EXISTS idx_exports_one_active
  ON storage_exports(tenant_id)
  WHERE status IN ('pending', 'querying', 'assembling', 'uploading', 'notifying');
