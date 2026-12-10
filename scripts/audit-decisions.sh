#!/usr/bin/env bash
# Read-only audit helper for Auto Permissions diagnostics.
#
# It never writes to the diagnostics file and never calls a model. It filters
# the privacy-minimized decision records for a time window and prints either a
# table, raw JSONL, or an aggregate summary that can be reviewed directly or
# handed to an AI for interpretation.
set -euo pipefail

DEFAULT_PATH="${XDG_STATE_HOME:-$HOME/.local/state}/opencode/auto-permissions/decisions.jsonl"
FILE="$DEFAULT_PATH"
DAYS=30
MODE="table"
EVENT="decision"

usage() {
  cat <<'EOF'
Usage: audit-decisions.sh [options]

  --path <file>    Diagnostics JSONL path (default: $XDG_STATE_HOME/opencode/auto-permissions/decisions.jsonl)
  --days <n>       Time window in days (default: 30)
  --event <name>   Filter by event for table/raw output (default: decision; use --all to disable)
  --all            Do not filter by event
  --summary        Print aggregated counts for the window
  --raw            Print the filtered raw JSONL instead of a TSV table
  -h, --help       Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --path) FILE="${2:?missing value}"; shift 2 ;;
    --days) DAYS="${2:?missing value}"; shift 2 ;;
    --event) EVENT="${2:?missing value}"; shift 2 ;;
    --all) EVENT=""; shift ;;
    --summary) MODE="summary"; shift ;;
    --raw) MODE="raw"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

if [[ ! -f "$FILE" ]]; then
  echo "no diagnostics file at: $FILE" >&2
  echo "enable the plugin's debug option and run a few sessions first." >&2
  exit 0
fi

CUTOFF=$(( $(date +%s) - DAYS * 86400 ))
EPOCH_DEF='def epoch: (.timestamp // "" | sub("\\.[0-9]+";"") | try fromdateiso8601 catch null);'

case "$MODE" in
  raw)
    if [[ -n "$EVENT" ]]; then
      jq -c --argjson cutoff "$CUTOFF" --arg event "$EVENT" \
        "$EPOCH_DEF"' select((.event // "") == $event) | select((epoch) as $t | $t != null and $t >= $cutoff)' \
        "$FILE"
    else
      jq -c --argjson cutoff "$CUTOFF" \
        "$EPOCH_DEF"' select((epoch) as $t | $t != null and $t >= $cutoff)' \
        "$FILE"
    fi
    ;;
  summary)
    jq -s --argjson cutoff "$CUTOFF" --argjson days "$DAYS" "$EPOCH_DEF"'
      map(select((epoch) as $t | $t != null and $t >= $cutoff))
      | . as $all
      | {
          windowDays: $days,
          total: ($all | length),
          byEvent: ($all | group_by(.event) | map({key: (.[0].event // "?"), value: length}) | from_entries),
          decisions: ($all | map(select(.event == "decision")) | group_by(.decision) | map({key: (.[0].decision // "?"), value: length}) | from_entries),
          sources: ($all | map(select(.event == "decision")) | group_by(.source) | map({key: (.[0].source // "?"), value: length}) | from_entries),
          reasonCodes: ($all | map(select(.event == "decision")) | group_by(.reasonCode) | map({key: (.[0].reasonCode // "?"), value: length}) | from_entries),
          actions: ($all | map(select(.event == "decision")) | group_by(.action) | map({key: (.[0].action // "?"), value: length}) | from_entries),
          failures: ($all | map(select(.event == "failure" or .event == "model_failure")) | length),
          failureCategories: ($all | map(select(.failureCategory)) | group_by(.failureCategory) | map({key: .[0].failureCategory, value: length}) | from_entries)
        }
    ' "$FILE"
    ;;
  table)
    if [[ -n "$EVENT" ]]; then
      EV_FILTER='select((.event // "") == $event) | '
      printf 'timestamp\tdecision\tsource\taction\treasonCode\tshadow\tapprovalScope\treplyResult\n'
      jq -r --argjson cutoff "$CUTOFF" --arg event "$EVENT" \
        "$EPOCH_DEF$EV_FILTER"' select((epoch) as $t | $t != null and $t >= $cutoff) | [.timestamp, (.decision // ""), (.source // ""), (.action // ""), (.reasonCode // ""), (.shadow // false), (.approvalScope // ""), (.replyResult // "")] | @tsv' \
        "$FILE"
    else
      printf 'timestamp\tevent\tdecision\tsource\taction\treasonCode\n'
      jq -r --argjson cutoff "$CUTOFF" \
        "$EPOCH_DEF"' select((epoch) as $t | $t != null and $t >= $cutoff) | [.timestamp, (.event // ""), (.decision // ""), (.source // ""), (.action // ""), (.reasonCode // "")] | @tsv' \
        "$FILE"
    fi
    ;;
esac
