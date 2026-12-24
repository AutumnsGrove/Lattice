-- Migration 012: retire the timeline prompt path's dead columns (#1925)
--
-- Six columns on `timeline_summaries` outlived the code that wrote them. The
-- prompt path filled them; the Lyra recipe writes NULL or 0/1 into them because
-- it has the real day and those were keyword guesses over commit prose (#1798).
-- Nothing reads them any more:
--
--   context_brief       a guess at what the day was about
--   detected_focus      the guess, again, as JSON
--   focus_streak        consecutive days on that guess — rendered as "Day N of X"
--                       from 2 upward, which the new path never reached
--   is_rest_day         written by the prompt path; production holds zero rows
--   rest_day_message    the same, and the page synthesizes its own rest day
--                       from commit_count = 0
--   generation_time_ms  never written by either path
--
-- Dropped rather than left in place because a column nothing writes and nothing
-- reads is a column the next person has to prove is dead again.
--
-- All six are plain columns with no index, no primary key and no routine that
-- reads them, so DROP COLUMN is enough — no table copy. The one index that does
-- mention them is dropped below, because SQLite refuses a column drop while an
-- index still names it.
--
-- `continuation_of` stays. `mark_continuation` writes it from the day itself, and
-- it is the honest version of what `focus_streak` was guessing at.
--
-- Fresh databases still get these columns from 001 and lose them here: 001 is
-- already applied and recorded everywhere, so it is not edited.

-- The index was built for the prompt path's context lookup and names one of these
-- columns, so SQLite refuses the drop until it is gone. Found by the aspen test
-- harness (it applies these migrations to a real D1), not by reading the schema.
DROP INDEX IF EXISTS idx_timeline_summaries_context_lookup;

ALTER TABLE timeline_summaries DROP COLUMN context_brief;
ALTER TABLE timeline_summaries DROP COLUMN detected_focus;
ALTER TABLE timeline_summaries DROP COLUMN focus_streak;
ALTER TABLE timeline_summaries DROP COLUMN is_rest_day;
ALTER TABLE timeline_summaries DROP COLUMN rest_day_message;
ALTER TABLE timeline_summaries DROP COLUMN generation_time_ms;
