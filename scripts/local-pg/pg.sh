#!/usr/bin/env bash
# Throwaway local Postgres 15 for IFF real-SQL tests. Never points at Supabase.
# Usage: scripts/local-pg/pg.sh start|stop|destroy   (port LOCAL_PG_PORT, default 55491; only 55491-55499 allowed)
set -euo pipefail
BIN=/opt/homebrew/opt/postgresql@15/bin
# macOS: without a valid locale the postmaster aborts ("became multithreaded during startup")
export LC_ALL="${LC_ALL:-en_US.UTF-8}"
PORT="${LOCAL_PG_PORT:-55491}"
[[ "$PORT" =~ ^5549[1-9]$ ]] || { echo "LOCAL_PG_PORT must be 55491-55499" >&2; exit 2; }
DIR="${LOCAL_PG_DIR:-${TMPDIR:-/tmp}/iff-local-pg-$PORT}"
case "${1:-}" in
  start)
    if [ -f "$DIR/data/postmaster.pid" ] && "$BIN/pg_ctl" -D "$DIR/data" status >/dev/null 2>&1; then
      echo "already running ($DIR)"
      exit 0
    fi
    if [ ! -d "$DIR/data" ]; then
      mkdir -p "$DIR"
      "$BIN/initdb" -D "$DIR/data" -U postgres --auth=trust -E UTF8 >/dev/null
    fi
    "$BIN/pg_ctl" -D "$DIR/data" -o "-p $PORT -k '' -c listen_addresses=127.0.0.1" -l "$DIR/log.txt" -w start
    ;;
  stop)
    "$BIN/pg_ctl" -D "$DIR/data" -m fast -w stop
    ;;
  destroy)
    "$BIN/pg_ctl" -D "$DIR/data" -m fast -w stop 2>/dev/null || true
    rm -rf "$DIR"
    ;;
  *)
    echo "usage: [LOCAL_PG_PORT=5549x] $0 start|stop|destroy" >&2
    exit 2
    ;;
esac
