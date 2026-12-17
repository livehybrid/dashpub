#!/bin/sh
# Drive docker/entrypoint.sh with a fake `dashpub init` (Splunk up, flaky or down),
# a fake npm (build writes dist/ with a unique build id) and a fake node server,
# and check: init is retried with backoff; the saved app is used when init keeps
# failing; the build is reused when the definitions hash is unchanged and redone
# when it changes; no credential reaches the state directory.
#
# Usage: docker/tests/entrypoint/run.sh      (POSIX sh: dash, bash or BusyBox ash)
set -u

here="$(cd "$(dirname "$0")" && pwd)"
entrypoint="$(cd "$here/../.." && pwd)/entrypoint.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/dashpub-entrypoint-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT
chmod +x "$here"/fakebin/* 2>/dev/null || true  # executable in git already; the mount may be read-only

state="$work/state"
secret="tok-$$-do-not-save"
failed=0
passed=0

ok()   { passed=$((passed + 1)); echo "  ok   $*"; }
bad()  { failed=$((failed + 1)); echo "  FAIL $*"; }
check() { # check <description> <command...>
  d="$1"; shift
  if "$@"; then ok "$d"; else bad "$d"; fi
}
count() { grep -c -xF "$2" "$1" 2>/dev/null || true; }

# run_case <name> <init fails: N|always> <definitions> [use state: yes|no] [fresh container: yes|no]
# Each case is a new container (fresh home, no build marker) unless told otherwise;
# the state directory persists across cases, as a mounted volume does.
run_case() {
  name="$1"; fails="$2"; defs="$3"; use_state="${4:-yes}"; fresh="${5:-yes}"
  echo "=== $name"
  logs="$work/logs-$name"
  rm -rf "$logs"; mkdir -p "$logs"
  if [ "$fresh" = yes ]; then
    rm -rf "$work/home" "$work/marker"
    mkdir -p "$work/home"
  fi
  (
    cd "$work/home" || exit 1
    env -i \
      PATH="$here/fakebin:/usr/local/bin:/usr/bin:/bin" \
      HOME="$work/home" \
      TMPDIR="${TMPDIR:-/tmp}" \
      DASHPUB_HOME="$work/home" \
      DASHPUB_BUILT_MARKER="$work/marker" \
      DASHPUB_APP=testapp \
      DASHPUB_INIT_RETRY_DELAY=3 \
      $( [ "$use_state" = yes ] && echo "DASHPUB_STATE_DIR=$state" ) \
      FAKE_LOG_DIR="$logs" FAKE_INIT_FAILS="$fails" FAKE_DEFS="$defs" FAKE_SECRET="$secret" \
      sh "$entrypoint"
  ) > "$logs/out" 2>&1
  echo $? > "$logs/rc"
  L="$logs"
}

served() { sed -n "s/^$1=//p" "$L/served" 2>/dev/null; }
rc() { cat "$L/rc"; }
inits() { count "$L/calls.log" "dashpub init"; }
builds() { count "$L/calls.log" "npm run build"; }
sleeps() { tr '\n' ' ' < "$L/sleeps.log" 2>/dev/null | sed 's/ $//'; }

# 1. Splunk flaky at start, no state dir: init retried with a doubling wait, then a normal build.
run_case flaky 2 v1 no
check "exit 0"                          [ "$(rc)" = 0 ]
check "init ran 3 times"                [ "$(inits)" = 3 ]
check "waits doubled: 3 6"              [ "$(sleeps)" = "3 6" ]
check "built once"                      [ "$(builds)" = 1 ]
check "server served v1"                [ "$(served defs)" = v1 ]

# 2. Splunk down, no state dir: bounded retries, then exit 1 as before.
run_case down-no-state always v1 no
check "exit non-zero"                   [ "$(rc)" != 0 ]
check "init ran 5 times"                [ "$(inits)" = 5 ]
check "waits: 3 6 12 24 (about 45 s)"   [ "$(sleeps)" = "3 6 12 24" ]
check "server not started"              [ ! -f "$L/served" ]
check "no state dir created"            [ ! -e "$state" ]

# 3. First good start with a state dir: build, then save it.
run_case first-save 0 v1
check "exit 0"                          [ "$(rc)" = 0 ]
check "built once"                      [ "$(builds)" = 1 ]
check "state saved"                     [ -s "$state/app.tar.gz" ]
check "server served v1"                [ "$(served defs)" = v1 ]
build_v1="$(served build)"
check "state has no credential"         sh -c "! tar -xzOf '$state/app.tar.gz' | grep -qF '$secret'"
check "state has no .env"               sh -c "! tar -tzf '$state/app.tar.gz' | grep -qxE '(\./)?\.env'"
check "state keeps non-secret settings" sh -c "tar -xzOf '$state/app.tar.gz' .env.dashpub-state | grep -qx 'SPLUNKD_URL=https://splunk.example:8089'"

# 4. New container, same definitions: no rebuild, the saved build is served.
run_case unchanged 0 v1
check "exit 0"                          [ "$(rc)" = 0 ]
check "init ran"                        [ "$(inits)" = 1 ]
check "no rebuild"                      [ "$(builds)" = 0 ]
check "served the saved build"          [ "$(served build)" = "$build_v1" ]
check "served v1"                       [ "$(served defs)" = v1 ]

# 5. New container, changed definitions: rebuild and save the new state.
run_case changed 0 v2
check "exit 0"                          [ "$(rc)" = 0 ]
check "rebuilt"                         [ "$(builds)" = 1 ]
check "served v2"                       [ "$(served defs)" = v2 ]
build_v2="$(served build)"
check "a new build"                     [ "$build_v2" != "$build_v1" ]

# 6. New container while Splunk is down: retries, then start from the saved app.
run_case down-with-state always v3
check "exit 0"                          [ "$(rc)" = 0 ]
check "init ran 5 times"                [ "$(inits)" = 5 ]
check "no rebuild"                      [ "$(builds)" = 0 ]
check "served the last saved build"     [ "$(served build)" = "$build_v2" ]
check "served v2"                       [ "$(served defs)" = v2 ]
check "server started in the app dir"   [ "$(served cwd)" = "$work/home/app" ]
check "loud warning logged"             grep -q "Starting from the SAVED app" "$L/out"
check "restored .env has no credential" sh -c "! grep -qF '$secret' '$work/home/app/.env'"
check "restored .env has the URL"       grep -qx 'SPLUNKD_URL=https://splunk.example:8089' "$work/home/app/.env"
check "no build marker (restart retries init)" [ ! -f "$work/marker" ]

# 7. Same container restarted after a good start: init skipped, build reused.
run_case first-again 0 v2
run_case restart 0 v2 yes no
check "exit 0"                          [ "$(rc)" = 0 ]
check "init skipped"                    [ "$(inits)" = 0 ]
check "no rebuild"                      [ "$(builds)" = 0 ]
check "served v2"                       [ "$(served defs)" = v2 ]

echo
echo "$passed passed, $failed failed"
if [ "$failed" -ne 0 ]; then
  echo "Last case output:"; tail -n 30 "$L/out"
  exit 1
fi
