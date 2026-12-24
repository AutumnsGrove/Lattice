-- Migration 013: pull requests and issues on the heatmap's row (#1928)
--
-- `timeline_activity` knew one thing about a day: how many commits landed in it.
-- That is the number GitHub's own contribution graph shows, and it is the number
-- the timeline's heatmap colours from. It is also the number that says the least
-- about a day of work, because the repo is worked on by pull request: a
-- five-commit pull request is one piece of work that a commit count calls five,
-- and an issue worked through in a comment thread is nothing at all.
--
-- The day already knows better. `fetchTimelineDay` reads pull requests and
-- issues alongside commits, with what each one did (opened, merged, closed,
-- commented), and `activityOn` attributes it to the local calendar day. Until
-- now that answer only reached the page — the prose the model wrote — and never
-- the row the heatmap reads.
--
-- Four counts, all for the day in the tenant's timezone:
--
--   pulls_opened   pull requests she opened
--   pulls_merged   pull requests of hers that merged (a merge is the outcome,
--                  so it counts here and not under `pulls_closed`)
--   issues_opened  issues she opened
--   issues_closed  issues she closed
--
-- Defaults are 0, so every existing row reads back exactly as it did: a day with
-- no thread activity shows four zeroes, and `commit_count` is untouched. The
-- metrics are independent of the fold — a merge commit moves out of
-- `commit_count` and into `pulls_merged`, so the work is still on the day, once.
--
-- Written by both paths that write a day: `writeDaySummary` (the nightly run and
-- the Arbor generate route) and the backfill. `MAX(...)` on the conflict clause,
-- like the columns beside it, so a backfill can never lower a night's real count.

ALTER TABLE timeline_activity ADD COLUMN pulls_opened INTEGER NOT NULL DEFAULT 0;
ALTER TABLE timeline_activity ADD COLUMN pulls_merged INTEGER NOT NULL DEFAULT 0;
ALTER TABLE timeline_activity ADD COLUMN issues_opened INTEGER NOT NULL DEFAULT 0;
ALTER TABLE timeline_activity ADD COLUMN issues_closed INTEGER NOT NULL DEFAULT 0;
