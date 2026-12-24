-- Migration 133: the export row remembers whether the ready email went out
-- Database: D1 (SQLite) - grove-engine-db
--
-- The ready email is a courtesy, not a gate: an archive that exists is finished
-- whether or not a mail server cooperates (#1883). But "courtesy" had become
-- "silence" — `notify` swallowed a Zephyr 401, the row said `complete` with
-- `error_message: null`, and the page kept promising "check your email" to a
-- Wanderer who would never get one.
--
-- These two columns make the outcome a fact the page can read:
--
-- - `notified_at` — unix seconds the provider accepted the message. NULL means
--   no email was sent, which is also the honest value for `delivery_method =
--   'download'`.
-- - `notification_error` — why it did not go out, capped by the writer. A row
--   that has one is still complete and still downloadable; it just has no email
--   on the way, and the page can say so.
--
-- Deliberately not folded into `error_message`: that column means the export
-- broke. Conflating the two is how "the archive is fine" started looking like a
-- failure in the first place.

ALTER TABLE storage_exports ADD COLUMN notified_at INTEGER;
ALTER TABLE storage_exports ADD COLUMN notification_error TEXT;
