#!/usr/bin/env bash
# Shared local PostgreSQL 17 cluster for Shark Fitness v2 (dev/test only, never production).
#   eval "$(bash shark-db.sh env <checkout>)"   start the cluster if needed, create this checkout's databases, print exports
#   bash shark-db.sh stop                         stop the cluster
# Cluster: data /workspace/shark-pgdata, 127.0.0.1:55800, user shark / password local-only (trust, localhost only).
# Databases per checkout: shark_<slug>_dev and shark_<slug>_test (slug = checkout dir name, e.g. S02).
set -uo pipefail
SRV=/usr/lib/postgresql/17/bin; [ -x "$SRV/pg_ctl" ] || SRV=/home/box/opt/pg17/usr/lib/postgresql/17/bin
PGBIN=/usr/lib/postgresql/17/bin   # client tools (psql, createdb)
D=/workspace/shark-pgdata; PORT=55800; LOG=/workspace/shark-fitness-orchestration/logs/postgres.log
mkdir -p "$(dirname "$LOG")"
start() {
  if [ ! -f "$D/PG_VERSION" ]; then
    "$SRV/initdb" -D "$D" -U postgres --auth-host=trust --auth-local=trust -E UTF8 --locale=C.UTF-8 >>"$LOG" 2>&1 || return 1
    cat >>"$D/postgresql.conf" <<CONF
listen_addresses = '127.0.0.1'
port = $PORT
unix_socket_directories = '/tmp'
shared_buffers = 64MB
max_connections = 60
fsync = off
synchronous_commit = off
full_page_writes = off
CONF
  fi
  "$SRV/pg_ctl" -D "$D" status >/dev/null 2>&1 || "$SRV/pg_ctl" -D "$D" -l "$LOG" -w -t 60 start >>"$LOG" 2>&1 9>&- || return 1   # 9>&-: postgres must not inherit the lock fd
  "$PGBIN/psql" -h 127.0.0.1 -p $PORT -U postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='shark'" | grep -q 1 ||
    "$PGBIN/psql" -h 127.0.0.1 -p $PORT -U postgres -qc "CREATE ROLE shark LOGIN SUPERUSER PASSWORD 'local-only'" >>"$LOG" 2>&1
}
case "${1:-}" in
  env)
    CO=$(cd "${2:-.}" 2>/dev/null && pwd -P) || { echo "echo 'shark-db: checkout ${2:-.} does not exist' >&2; false"; exit 1; }; S=$(basename "$CO" | tr -c 'A-Za-z0-9\n' '_' | tr 'A-Z' 'a-z')
    exec 9>/tmp/shark-db.lock; flock -w 120 9
    start || { echo "echo 'shark-db: postgres failed to start, see $LOG' >&2"; exit 1; }
    for db in "shark_${S}_dev" "shark_${S}_test"; do
      "$PGBIN/psql" -h 127.0.0.1 -p $PORT -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 ||
        "$PGBIN/createdb" -h 127.0.0.1 -p $PORT -U postgres -O shark "$db"
    done
    cat <<OUT
export PATH="$PGBIN:\$PATH" PGHOST=127.0.0.1 PGPORT=$PORT PGUSER=shark PGPASSWORD=local-only
export DATABASE_URL="postgresql://shark:local-only@127.0.0.1:$PORT/shark_${S}_dev"
export TEST_DATABASE_URL="postgresql://shark:local-only@127.0.0.1:$PORT/shark_${S}_test"
OUT
    ;;
  stop) "$SRV/pg_ctl" -D "$D" -m fast stop ;;
  *) echo "usage: shark-db.sh env <checkout> | stop" >&2; exit 2 ;;
esac
