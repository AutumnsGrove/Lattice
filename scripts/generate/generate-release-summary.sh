#!/bin/bash
#
# 🌲 Lattice Release Summary Generator
#
# Generates meaningful release summaries using LLM analysis of git commits.
# Integrates with the auto-tag workflow to create summaries for each version.
#
# Usage: ./scripts/generate-release-summary.sh <version-tag> [previous-tag] [label]
# Example: ./scripts/generate-release-summary.sh v0.9.0 v0.8.6
#
# A release tag carries its package (`lattice/v1.3.0`, `curios/v0.2.0`), because
# two packages can release on the same day (#1927). The tag is the git ref the
# commit range is taken from; the label is what the summary is *called* — the
# file name, the `version` field, and the row in `snapshots/history.csv` that the
# journey page joins against. Without a label the tag is used for both, which is
# what every release before #1927 did.
#
# Requirements:
# - OPENROUTER_API_KEY environment variable
# - curl, jq installed
#

set -e

# Colors for terminal output
GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

# Get script directory and project root
# Script is at scripts/generate/generate-release-summary.sh, so go up two directories
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$(dirname "$SCRIPT_DIR")")"
SUMMARIES_DIR="$PROJECT_ROOT/snapshots/summaries"

# Create summaries directory if it doesn't exist
mkdir -p "$SUMMARIES_DIR"

# Check arguments
if [ -z "$1" ]; then
    echo -e "${RED}Error: Version tag required${NC}"
    echo "Usage: $0 <version-tag> [previous-tag]"
    exit 1
fi

VERSION_TAG="$1"
LABEL="${3:-$1}"
PREVIOUS_TAG="${2:-}"

# `--strict` as any argument: refuse to write a fallback summary.
STRICT=false
for arg in "$@"; do
    if [ "$arg" = "--strict" ]; then STRICT=true; fi
done

echo -e "${CYAN}🌲 Generating Release Summary for $LABEL (tag $VERSION_TAG)${NC}"
echo -e "${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

cd "$PROJECT_ROOT"

# ============================================================================
# FIND PREVIOUS TAG
# ============================================================================

if [ -z "$PREVIOUS_TAG" ]; then
    echo -e "Finding previous version tag..."

    # Previous release of the *same* package. A tag is `<package>/v<version>`
    # (#1927), and the versions of two packages interleave; picking the highest
    # tag in the repository would put curios' work in the engine's range.
    #
    # The engine is the exception: its releases up to and including 1.2.3 are
    # bare `v<version>` tags, so a `lattice/v*` glob alone would find none of
    # them and summarise the whole repository instead of one release.
    #
    # The two shapes are searched in order, never together: `--sort=-v:refname`
    # compares the whole ref, and `v` sorts above `l`, so a combined list puts
    # `v1.2.3` ahead of `lattice/v1.4.0` and every release after 1.3.0 would
    # summarise 1.2.3's range again (#1934 review).
    # Only tags reachable from this release count, so a tag pushed out of order
    # cannot become the range's start.
    MERGED=()
    if git rev-parse --verify --quiet "$VERSION_TAG" >/dev/null 2>&1; then
        MERGED=(--merged "$VERSION_TAG")
    fi

    PACKAGE="${VERSION_TAG%%/*}"
    if [ "$PACKAGE" = "$VERSION_TAG" ]; then
        PREV_TAG=$(git tag -l 'v*' --sort=-v:refname "${MERGED[@]}" \
            | grep -v "^$VERSION_TAG$" | head -1)
    else
        PREV_TAG=$(git tag -l "$PACKAGE/v*" --sort=-v:refname "${MERGED[@]}" \
            | grep -v "^$VERSION_TAG$" | head -1)
        # Only the engine has a history in the older shape, and only until its
        # first `<package>/v*` tag exists.
        if [ -z "$PREV_TAG" ] && [ "$PACKAGE" = "lattice" ]; then
            PREV_TAG=$(git tag -l 'v*' --sort=-v:refname "${MERGED[@]}" \
                | grep -v "^$VERSION_TAG$" | head -1)
        fi
    fi

    if [ -z "$PREV_TAG" ]; then
        echo -e "${YELLOW}No previous tag found. Using the initial commit.${NC}"
        # The range is built from PREVIOUS_TAG, and this branch used to set only
        # PREV_TAG — so a first release measured `..<tag>`, which is empty. That
        # exited 0 quietly until #1939 made it fatal, at which point every first
        # release of a package would have failed the summary step.
        #
        # The root commit itself sits outside `root..tag`, so a first release is
        # summarised from the second commit onward. Worth knowing, not worth the
        # `${root}^` that does not exist.
        PREV_TAG=$(git rev-list --max-parents=0 HEAD)
    fi
    PREVIOUS_TAG="$PREV_TAG"
    echo -e "Previous ref: ${GREEN}$PREVIOUS_TAG${NC}"
else
    echo -e "Using provided previous tag: ${GREEN}$PREVIOUS_TAG${NC}"
fi

# ============================================================================
# GATHER COMMIT DATA
# ============================================================================

echo ""
echo -e "Gathering commits between $PREVIOUS_TAG and $VERSION_TAG..."

# Get commit range
if git rev-parse "$VERSION_TAG" >/dev/null 2>&1; then
    COMMIT_RANGE="$PREVIOUS_TAG..$VERSION_TAG"
else
    # If version tag doesn't exist yet, use HEAD
    COMMIT_RANGE="$PREVIOUS_TAG..HEAD"
fi

# Extract commits with format: <type>(<scope>): <subject>
COMMITS=$(git log "$COMMIT_RANGE" --format="%s" --no-merges 2>/dev/null || echo "")

if [ -z "$COMMITS" ]; then
    echo -e "${RED}No commits found in range $COMMIT_RANGE${NC}"
    echo -e "${YELLOW}That means the previous ref is wrong, not that the release was quiet.${NC}"
    echo -e "${YELLOW}Check it exists: git rev-parse $PREVIOUS_TAG${NC}"
    exit 1
fi

COMMIT_COUNT=$(echo "$COMMITS" | wc -l | tr -d ' ')
echo -e "Found ${GREEN}$COMMIT_COUNT${NC} commits"

# ============================================================================
# ANALYZE COMMIT TYPES
# ============================================================================

echo -e "Analyzing commit types..."

# Count by type (using grep | wc -l to avoid grep's exit code 1 on no matches)
FEAT_COUNT=$(echo "$COMMITS" | grep "^feat" | wc -l | tr -d ' ')
FIX_COUNT=$(echo "$COMMITS" | grep "^fix" | wc -l | tr -d ' ')
REFACTOR_COUNT=$(echo "$COMMITS" | grep "^refactor" | wc -l | tr -d ' ')
DOCS_COUNT=$(echo "$COMMITS" | grep "^docs" | wc -l | tr -d ' ')
CHORE_COUNT=$(echo "$COMMITS" | grep "^chore" | wc -l | tr -d ' ')
TEST_COUNT=$(echo "$COMMITS" | grep "^test" | wc -l | tr -d ' ')
PERF_COUNT=$(echo "$COMMITS" | grep "^perf" | wc -l | tr -d ' ')

echo -e "  Features:    ${GREEN}$FEAT_COUNT${NC}"
echo -e "  Fixes:       ${GREEN}$FIX_COUNT${NC}"
echo -e "  Refactoring: ${GREEN}$REFACTOR_COUNT${NC}"
echo -e "  Docs:        ${GREEN}$DOCS_COUNT${NC}"
echo -e "  Tests:       ${GREEN}$TEST_COUNT${NC}"
echo -e "  Performance: ${GREEN}$PERF_COUNT${NC}"

# Extract architecturally significant chore commits by scope.
# Done here (before LLM) so ARCH_CHORES is available for the prompt.
# These are chore: commits that represent structural, infra, or platform work —
# the kind of change that matters to anyone following Grove's development even
# though conventional commits labels them as routine maintenance.
ARCH_SCOPES_PATTERN="infra|arch|engine|ci|migration|worker|loom|prism|billing|build|deploy|deps|durable|db|tooling|aspen|lattice"
ARCH_CHORES=$(echo "$COMMITS" | grep "^chore(" | grep -E "^chore\((${ARCH_SCOPES_PATTERN})[,):]" | tac | head -10 | sed 's/^[^:]*: //' || echo "")
ARCH_CHORE_COUNT=$(echo "$COMMITS" | grep "^chore(" | grep -E "^chore\((${ARCH_SCOPES_PATTERN})[,):]" | wc -l | tr -d ' ')
echo -e "  Arch chores: ${GREEN}$ARCH_CHORE_COUNT${NC}"

# ============================================================================
# GENERATE SUMMARY WITH LLM
# ============================================================================

echo ""
echo -e "Generating summary with LLM..."

# Check for API key
if [ -z "$OPENROUTER_API_KEY" ]; then
    echo -e "${RED}Error: OPENROUTER_API_KEY environment variable not set${NC}"
    echo -e "${YELLOW}Skipping LLM summary generation${NC}"

    # No key is the same outcome as a failed call, and strict has to cover it: a
    # renamed or unset secret would otherwise quietly replace a real summary with
    # a generated sentence, which is the one thing --strict is for.
    if [ "$STRICT" = "true" ]; then
        echo -e "${RED}--strict: refusing to write a fallback summary${NC}"
        exit 1
    fi

    # Create basic summary without LLM
    SUMMARY="Version $VERSION_TAG includes $FEAT_COUNT new features, $FIX_COUNT bug fixes, and $REFACTOR_COUNT refactoring changes."
    MODEL_ID=""
else
    # The cap used to be 100 "to avoid token limits", which was true for the model
    # this was written for and is not for the registry's (a million-token window).
    # It was also throwing away the *oldest* commits, so a release covering months
    # of work described the last few weeks of it.
    #
    # A range wider than the cap is sampled evenly rather than truncated: the newest
    # 400 of 740 commits is a summary of the last few months wearing the label of a
    # release that covers six.
    COMMIT_TOTAL=$(echo "$COMMITS" | wc -l | tr -d ' ')
    if [ "$COMMIT_TOTAL" -gt 400 ]; then
        SAMPLE_STEP=$(( (COMMIT_TOTAL + 399) / 400 ))
        COMMIT_LIST=$(echo "$COMMITS" | awk -v step="$SAMPLE_STEP" 'NR % step == 1')
        echo -e "  Sampling ${GREEN}$(echo "$COMMIT_LIST" | wc -l | tr -d ' ')${NC} of $COMMIT_TOTAL commits (every ${SAMPLE_STEP}th)"
    else
        COMMIT_LIST="$COMMITS"
    fi

    # Prepare architecturally significant chore commits for the prompt
    ARCH_CHORE_PROMPT=""
    if [ -n "$ARCH_CHORES" ]; then
        ARCH_CHORE_PROMPT="

The following commits are labeled chore: but represent architecturally significant work — infra migrations, platform splits, structural rewrites, dependency overhauls. Do NOT ignore these. Mention them if they explain why something works differently or better now:

$ARCH_CHORES"
    fi

    # Create prompt for LLM
    read -r -d '' PROMPT <<EOF || true
You are writing a release summary for Grove — a blogging platform built by a queer indie developer for friends, writers, and people who want their own corner of the internet.

These are the git commits for version $VERSION_TAG:

$COMMIT_LIST
$ARCH_CHORE_PROMPT

Write a 2-4 sentence summary for the public roadmap page. This is the developer talking directly to the people who use Grove.

VOICE RULES:
- Sound like a person, not a product. You're telling a friend what you built this week over tea.
- Be specific about what actually changed. Name the features. Don't generalize into "powerful new tools" or "significant improvements."
- Understated confidence. You built something good — you don't need to sell it.
- Skip the exclamation marks. Skip "exciting." Skip "we're thrilled." Skip "it's all about making X better." None of that.
- Technical specifics are fine when they matter (people who use Grove understand what a Durable Object is).
- If a release is mostly infrastructure or bug fixes, just say that honestly. Not every release needs to sound momentous.

ANTI-EXAMPLES (never write like this):
- "This release brings powerful new tools for creators and developers!"
- "We've made significant strides in security and stability."
- "It's all about giving you more control and a smoother experience."
- "Overall, this update focuses on building a more robust platform."

GOOD EXAMPLES:
- "Loom finally has proper rate limiting, and the auto-save actually syncs to the server now instead of just pretending to. Also rewired how Meadow handles feeds — it pulls from the community timeline instead of polling each site individually."
- "Mostly an infrastructure release. Migrated four workers to the new Infra SDK, which means they all get proper error handling and observability for free. Fixed a layout bug on mobile that's been bothering me for weeks."
- "Added Shelves — a way to collect and organize links on your site. Think bookmarks, but prettier and public. Also rebuilt Glimpse from scratch so content suggestions actually make sense now."

Respond with ONLY the summary text. No labels, no markdown formatting.
EOF

    # The model comes from the registry, never from here. Grove's standing
    # decision is that the registry owns model choice, prices and fallbacks, and
    # a hardcoded id in a shell script rots silently — this one was still naming
    # deepseek-v3.2 long after the timeline had moved to v4.1 (#1938).
    #
    # The fallback is the same id, so a missing registry file degrades to a
    # pinned model rather than to no summary at all.
    MODEL_ID=$(jq -r '.models.DEEPSEEK_V4_1_FLASH_1017.id // empty' \
        "$PROJECT_ROOT/libs/lumen-registry/src/data/models.json" 2>/dev/null || true)
    if [ -z "$MODEL_ID" ]; then
        MODEL_ID="deepseek/deepseek-v4.1-flash-1017"
        echo -e "${YELLOW}Registry unreadable; falling back to $MODEL_ID${NC}"
    fi
    echo -e "  Model: ${GREEN}$MODEL_ID${NC}"

    # The body goes to a file and the status to a variable: a request that returns
    # nothing usable used to report "Unknown error", which says nothing about
    # whether the key was wrong, the payload was rejected, or the network failed.
    #
    # One attempt is not enough. On 2026-12-04 two runs came back HTTP 200 with an
    # empty body, and a third came back with a summary cut off mid-word at 291
    # characters — the same truncation, further along. Neither is a wrong key or a
    # bad payload, so the answer is to ask again rather than report a failure
    # nobody can act on. An error the API actually names is not retried.
    ATTEMPT=1
    MAX_ATTEMPTS=3
    SUMMARY=""
    HTTP_STATUS=""
    RESPONSE=""
    while [ "$ATTEMPT" -le "$MAX_ATTEMPTS" ]; do
        RESPONSE_FILE=$(mktemp)
        HTTP_STATUS=$(curl -s -o "$RESPONSE_FILE" -w '%{http_code}' --max-time 180 \
            https://openrouter.ai/api/v1/chat/completions \
            -H "Content-Type: application/json" \
            -H "Authorization: Bearer $OPENROUTER_API_KEY" \
            -H "HTTP-Referer: https://grove.place" \
            -H "X-Title: Grove Release Summary Generator" \
            -d "{
                \"model\": \"$MODEL_ID\",
                \"messages\": [
                    {
                        \"role\": \"user\",
                        \"content\": $(echo "$PROMPT" | jq -Rs .)
                    }
                ],
                \"temperature\": 0.5,
                \"max_tokens\": 900
            }" || true)
        RESPONSE=$(cat "$RESPONSE_FILE" 2>/dev/null || true)
        rm -f "$RESPONSE_FILE"

        SUMMARY=$(printf '%s' "$RESPONSE" | jq -r '.choices[0].message.content // empty' 2>/dev/null || true)
        ERROR_MESSAGE=$(printf '%s' "$RESPONSE" | jq -r '.error.message // empty' 2>/dev/null || true)
        FINISH_REASON=$(printf '%s' "$RESPONSE" | jq -r '.choices[0].finish_reason // empty' 2>/dev/null || true)

        # A named error will say the same thing however many times we ask.
        if [ -n "$ERROR_MESSAGE" ]; then break; fi

        # `finish_reason` is the provider's own answer to "did this finish", so it
        # is believed first: `length` means it hit a cap and the text is cut, and
        # anything else it names means it is done. Judgment only takes over when
        # the provider gave no signal at all, and then narrowly — text ending on a
        # word character stopped mid-word, while prose ends on punctuation, a
        # bracket, or an emoji (#1941 review: the earlier check rejected valid
        # summaries that ended in `)`, `*` or `…`).
        if [ -n "$SUMMARY" ] && [ "$SUMMARY" != "null" ]; then
            if [ "$FINISH_REASON" = "length" ]; then
                : # hit the cap; ask again
            elif [ -n "$FINISH_REASON" ]; then
                break
            else
                case "$SUMMARY" in
                    *[a-zA-Z0-9]) : ;; # ends mid-word, with nothing else to go on
                    *) break ;;
                esac
            fi
        fi

        ATTEMPT=$((ATTEMPT + 1))
        if [ "$ATTEMPT" -le "$MAX_ATTEMPTS" ]; then
            echo -e "${YELLOW}Attempt $((ATTEMPT - 1))/$MAX_ATTEMPTS came back incomplete (HTTP $HTTP_STATUS); asking again${NC}"
            SUMMARY=""
            sleep 5
        fi
    done

    # Every attempt came back cut off. The last one is still in SUMMARY, and
    # leaving it there counted as success — so --strict would have accepted half
    # a sentence, and a release page would have shown one. Nothing whole is the
    # same as nothing.
    # Same rule as the loop, applied to whatever the last attempt left behind, so
    # an exhausted run cannot hand half a sentence to strict (or to a page).
    if [ -n "$SUMMARY" ]; then
        if [ "$FINISH_REASON" = "length" ]; then
            SUMMARY=""
        elif [ -z "$FINISH_REASON" ]; then
            case "$SUMMARY" in
                *[a-zA-Z0-9]) SUMMARY="" ;;
            esac
        fi
    fi

    if [ -z "$SUMMARY" ] || [ "$SUMMARY" = "null" ]; then
        echo -e "${RED}Error: Failed to generate summary${NC}"

        # Extract only error message (avoid logging sensitive data)
        echo -e "${YELLOW}HTTP $HTTP_STATUS${NC}"
        ERROR_MSG=$(echo "$RESPONSE" | jq -r '.error.message // empty' 2>/dev/null || true)
        if [ -n "$ERROR_MSG" ]; then
            echo -e "${YELLOW}OpenRouter: $ERROR_MSG${NC}"
        else
            # Not JSON, or JSON we cannot read. The first few hundred bytes are
            # what turns "Unknown error" into an answer.
            echo -e "${YELLOW}Body: $(printf '%s' "$RESPONSE" | head -c 400)${NC}"
        fi

        # Fallback to basic summary. Nothing answered, so the record must not
        # credit the model that was asked — a summary attributed to a model that
        # never wrote it is worse than one attributed to nothing.
        SUMMARY="Version $VERSION_TAG includes $FEAT_COUNT new features, $FIX_COUNT bug fixes, and $REFACTOR_COUNT refactoring changes."
        MODEL_ID=""
        # The release run tolerates a fallback (a release page with a plain
        # sentence beats a failed release). A regeneration does not: it would be
        # replacing a real summary with a worse one and committing that.
        if [ "$STRICT" = "true" ]; then
            echo -e "${RED}--strict: refusing to write a fallback summary${NC}"
            exit 1
        fi
    else
        echo -e "${GREEN}✓ Summary generated${NC}"
    fi
fi

# ============================================================================
# EXTRACT KEY CHANGES
# ============================================================================

echo -e "Extracting key changes..."

# Extract commits by type, REVERSED (oldest first = foundational work first).
# Preserves scope from conventional commits: "feat(engine): add X" → "add X"
# but also extracts scope separately for structured data.

# Helper: extract commit messages for a type, oldest-first, with limit
extract_type() {
    local type="$1"
    local limit="${2:-15}"
    echo "$COMMITS" | grep "^${type}" | tac | head -"$limit" | sed 's/^[^:]*: //' || echo ""
}

# Helper: extract unique scopes for a type
extract_scopes() {
    local type="$1"
    echo "$COMMITS" | grep "^${type}(" | sed 's/^[^(]*(\([^)]*\)).*/\1/' | sort -u || echo ""
}

FEATURES=$(extract_type "feat" 15)
FIXES=$(extract_type "fix" 15)
REFACTORS=$(extract_type "refactor" 10)
DOCS=$(extract_type "docs" 10)
PERF=$(extract_type "perf" 10)
TESTS=$(extract_type "test" 10)
CHORES=$(extract_type "chore" 10)

# Extract scopes to show where work happened
ALL_SCOPES=$(echo "$COMMITS" | grep '(' | sed 's/^[^(]*(\([^)]*\)).*/\1/' | sort | uniq -c | sort -rn | head -10 | awk '{print $2}' || echo "")

# ============================================================================
# GET METADATA
# ============================================================================

# Get commit date
if git rev-parse "$VERSION_TAG" >/dev/null 2>&1; then
    COMMIT_DATE=$(git log -1 --format=%cd --date=iso "$VERSION_TAG")
else
    COMMIT_DATE=$(git log -1 --format=%cd --date=iso HEAD)
fi

# Get commit hash
if git rev-parse "$VERSION_TAG" >/dev/null 2>&1; then
    COMMIT_HASH=$(git rev-parse --short "$VERSION_TAG")
else
    COMMIT_HASH=$(git rev-parse --short HEAD)
fi

# ============================================================================
# CREATE JSON OUTPUT
# ============================================================================

echo -e "Creating JSON summary..."

OUTPUT_FILE="$SUMMARIES_DIR/${LABEL}.json"

# `null` when nothing answered, the id when something did. An empty string would
# read as "a model with no name wrote this", which is not what happened.
if [ -n "${MODEL_ID:-}" ]; then
    MODEL_JSON=$(printf '%s' "$MODEL_ID" | jq -Rs .)
else
    MODEL_JSON=null
fi

# Build JSON arrays for each type
to_json_array() {
    local input="$1"
    if [ -n "$input" ]; then
        echo "$input" | jq -R . | jq -s .
    else
        echo "[]"
    fi
}

FEATURES_JSON=$(to_json_array "$FEATURES")
FIXES_JSON=$(to_json_array "$FIXES")
REFACTORS_JSON=$(to_json_array "$REFACTORS")
DOCS_JSON=$(to_json_array "$DOCS")
PERF_JSON=$(to_json_array "$PERF")
TESTS_JSON=$(to_json_array "$TESTS")
CHORES_JSON=$(to_json_array "$CHORES")
ARCH_CHORES_JSON=$(to_json_array "$ARCH_CHORES")
SCOPES_JSON=$(to_json_array "$ALL_SCOPES")

# Create JSON structure
cat > "$OUTPUT_FILE" <<EOF
{
  "version": "${LABEL}",
  "model": ${MODEL_JSON},
  "date": "${COMMIT_DATE}",
  "commitHash": "${COMMIT_HASH}",
  "summary": $(echo "$SUMMARY" | jq -Rs .),
  "stats": {
    "totalCommits": ${COMMIT_COUNT},
    "features": ${FEAT_COUNT},
    "fixes": ${FIX_COUNT},
    "refactoring": ${REFACTOR_COUNT},
    "docs": ${DOCS_COUNT},
    "tests": ${TEST_COUNT},
    "performance": ${PERF_COUNT}
  },
  "scopes": ${SCOPES_JSON},
  "highlights": {
    "features": ${FEATURES_JSON},
    "fixes": ${FIXES_JSON},
    "refactoring": ${REFACTORS_JSON},
    "docs": ${DOCS_JSON},
    "performance": ${PERF_JSON},
    "tests": ${TESTS_JSON},
    "chores": ${CHORES_JSON},
    "architecture": ${ARCH_CHORES_JSON}
  }
}
EOF

echo -e "${GREEN}✓ Summary saved to: $OUTPUT_FILE${NC}"
echo ""

# ============================================================================
# DISPLAY SUMMARY
# ============================================================================

echo -e "${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}Release Summary for $VERSION_TAG${NC}"
echo -e "${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""
echo -e "$SUMMARY"
echo ""
echo -e "${CYAN}Stats:${NC} $COMMIT_COUNT commits ($FEAT_COUNT feat, $FIX_COUNT fix, $REFACTOR_COUNT refactor, $DOCS_COUNT docs, $PERF_COUNT perf, $TEST_COUNT test)"
if [ -n "$ALL_SCOPES" ]; then
    echo -e "${CYAN}Scopes:${NC} $(echo "$ALL_SCOPES" | paste -sd ', ' -)"
fi
echo ""

exit 0
