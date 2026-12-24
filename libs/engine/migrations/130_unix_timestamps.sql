-- Migration 130: timestamps go back to being seconds
-- Database: D1 (SQLite) - grove-engine-db
--
-- `pages.created_at`, `pages.updated_at` and `posts.created_at` are INTEGER
-- columns holding unix seconds — `DEFAULT (unixepoch())`, multiplied by 1000 by
-- every reader that builds a Date. Two writers broke that contract and stored
-- `new Date().toISOString()` instead, and because SQLite is dynamically typed
-- the column accepted it without complaint:
--
--   PUT  /api/pages/[slug]   updated_at = ISO string
--   POST /api/pages          created_at, updated_at = now() (ISO string)
--
-- Both now write seconds; this repairs the rows they already left behind, so a
-- reader that does `timestamp * 1000` stops getting NaN.
--
-- The failure that surfaced it was export v4 (#1880): it built page frontmatter
-- with `new Date(updated_at * 1000).toISOString()`, which throws
-- `RangeError: Invalid time value` on a string, and one bad row failed the whole
-- archive at 5% with that message in the toast. The export is now tolerant of
-- both shapes either way — this is the data half of the fix, so the same NaN
-- stops appearing in page lists, feeds, and anything else doing date maths.
--
-- ISO-8601 text is exactly what `strftime('%s', ...)` parses (fractional seconds
-- and the `Z` suffix included). Anything it cannot parse would become NULL, and
-- these columns are NOT NULL, so the COALESCE keeps a row usable rather than
-- letting the migration fail.
--
-- ## Applying
--
-- Idempotent: every statement is narrowed to `typeof(...) = 'text'`, so a second
-- run matches nothing. On a fresh bootstrap the tables are all-integer and this
-- file is a no-op.

-- Pages: created_at and updated_at.
UPDATE pages
   SET created_at = COALESCE(CAST(strftime('%s', created_at) AS INTEGER), unixepoch())
 WHERE typeof(created_at) = 'text'
   AND created_at <> '';

UPDATE pages
   SET updated_at = COALESCE(CAST(strftime('%s', updated_at) AS INTEGER), unixepoch())
 WHERE typeof(updated_at) = 'text'
   AND updated_at <> '';

-- Posts: created_at and updated_at.
UPDATE posts
   SET created_at = COALESCE(CAST(strftime('%s', created_at) AS INTEGER), unixepoch())
 WHERE typeof(created_at) = 'text'
   AND created_at <> '';

UPDATE posts
   SET updated_at = COALESCE(CAST(strftime('%s', updated_at) AS INTEGER), unixepoch())
 WHERE typeof(updated_at) = 'text'
   AND updated_at <> '';

-- Posts: published_at is nullable, so it is repaired without being invented.
UPDATE posts
   SET published_at = CAST(strftime('%s', published_at) AS INTEGER)
 WHERE typeof(published_at) = 'text'
   AND published_at <> ''
   AND strftime('%s', published_at) IS NOT NULL;
