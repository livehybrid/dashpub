#!/bin/sh
# Tests for docker/entrypoint.sh: Splunk-down fallback, saved builds and init retries.
# `dashpub init`, `npm` and `sleep` are fakes on PATH; node is real and runs the fake app's server.js.
# Run: sh docker/tests/entrypoint.test.sh   (ENTRYPOINT=path/to/other.sh to test another copy)

HERE=$(cd "$(dirname "$0")" && pwd)
ENTRYPOINT="${ENTRYPOINT:-$HERE/../entrypoint.sh}"
PASS=0
FAIL=0

# ---------------------------------------------------------------- fakes
setup() {
  T=$(mktemp -d)
  mkdir -p "$T/bin" "$T/home"
  CALLS="$T/calls"
  : > "$CALLS"

  cat > "$T/bin/dashpub" <<'FAKE'
#!/bin/sh
echo "init" >> "$CALLS"
mkdir -p "$DASHPUB_APP_DIR/src/dashboards/d1"
if [ "$FAKE_SPLUNK_DOWN" = 1 ]; then
  echo "fake dashpub: connect ECONNREFUSED splunk:8089" >&2
  exit 1
fi
printf '%s' "$FAKE_DEFINITION" > "$DASHPUB_APP_DIR/src/dashboards/d1/definition.json"
cat > "$DASHPUB_APP_DIR/server.js" <<'JS'
const fs = require('fs');
console.log('SERVING ' + fs.readFileSync(__dirname + '/dist/build.txt', 'utf8') + ' FROM ' + __dirname);
JS
FAKE

  cat > "$T/bin/npm" <<'FAKE'
#!/bin/sh
echo "npm $*" >> "$CALLS"
if [ "$1 $2" = "run build" ]; then
  mkdir -p dist
  printf 'built:%s' "$(cat src/dashboards/d1/definition.json)" > dist/build.txt
fi
FAKE

  cat > "$T/bin/sleep" <<'FAKE'
#!/bin/sh
echo "sleep $1" >> "$CALLS"
FAKE
  chmod +x "$T/bin/"*
}

# run_entrypoint [VAR=value ...]: runs the entrypoint in a clean environment, output in $OUT, status in $RC
run_entrypoint() {
  rm -rf "$T/app" "$T/hasBuilt"
  OUT=$(env -i PATH="$T/bin:$PATH" HOME="$T/home" CALLS="$CALLS" \
    DASHPUB_APP=search DASHPUB_APP_DIR="$T/app" DASHPUB_BUILT_MARKER="$T/hasBuilt" \
    FAKE_DEFINITION='{"v":1}' "$@" sh "$ENTRYPOINT" 2>&1)
  RC=$?
}

count() { grep -c "^$1" "$CALLS"; }

check() {
  if eval "$2"; then
    PASS=$((PASS + 1)); echo "ok   - $1"
  else
    FAIL=$((FAIL + 1)); echo "FAIL - $1"
    echo "$OUT" | tail -15 | sed 's/^/       | /'
    sed 's/^/       calls: /' "$CALLS"
  fi
}

# ---------------------------------------------------------------- cases
setup
run_entrypoint DASHPUB_STATE_DIR="$T/state"
check "first start with a state dir builds and saves the build" \
  '[ $RC -eq 0 ] && [ "$(count "npm run build")" = 1 ] && [ -f "$T/state/app/dist/build.txt" ] && [ -f "$T/state/source/src/dashboards/d1/definition.json" ] && [ ! -e "$T/state/source/dist" ]'
: > "$CALLS"
run_entrypoint DASHPUB_STATE_DIR="$T/state" FAKE_SPLUNK_DOWN=1
check "Splunk down + saved build: starts from the saved build, loudly" \
  '[ $RC -eq 0 ] && echo "$OUT" | grep -q "SERVING built:{\"v\":1} FROM $T/app" && echo "$OUT" | grep -q "SERVING THE LAST GOOD BUILD" && [ "$(count init)" = 5 ] && [ "$(count "npm")" = 0 ]'
check "init is retried with doubling backoff, capped" \
  '[ "$(grep "^sleep" "$CALLS" | tr "\n" " ")" = "sleep 15 sleep 30 sleep 60 sleep 120 " ]'
rm -rf "$T"

setup
run_entrypoint DASHPUB_STATE_DIR="$T/state" FAKE_SPLUNK_DOWN=1 DASHPUB_INIT_TRIES=3 DASHPUB_INIT_RETRY_DELAY=1
check "Splunk down + no saved build: non-zero exit after the retries" \
  '[ $RC -ne 0 ] && [ "$(count init)" = 3 ] && [ "$(grep -c "^sleep" "$CALLS")" = 2 ] && ! echo "$OUT" | grep -q SERVING && [ ! -e "$T/state/app" ]'
rm -rf "$T"

setup
run_entrypoint DASHPUB_STATE_DIR="$T/state"
: > "$CALLS"
run_entrypoint DASHPUB_STATE_DIR="$T/state"
check "unchanged definitions: no rebuild, saved build reused" \
  '[ $RC -eq 0 ] && [ "$(count init)" = 1 ] && [ "$(count npm)" = 0 ] && echo "$OUT" | grep -q "SERVING built:{\"v\":1} FROM $T/app"'
: > "$CALLS"
run_entrypoint DASHPUB_STATE_DIR="$T/state" FAKE_DEFINITION='{"v":2}'
check "changed definitions: rebuild, serve and save the new build" \
  '[ $RC -eq 0 ] && [ "$(count "npm run build")" = 1 ] && echo "$OUT" | grep -q "SERVING built:{\"v\":2}" && [ "$(cat "$T/state/app/dist/build.txt")" = "built:{\"v\":2}" ] && [ "$(cat "$T/state/source/src/dashboards/d1/definition.json")" = "{\"v\":2}" ]'
rm -rf "$T"

setup
run_entrypoint
run_entrypoint
check "DASHPUB_STATE_DIR unset: init + build + start every time, nothing saved" \
  '[ $RC -eq 0 ] && [ "$(count init)" = 2 ] && [ "$(count "npm install")" = 2 ] && [ "$(count "npm run build")" = 2 ] && echo "$OUT" | grep -q "SERVING built:{\"v\":1} FROM $T/app" && [ "$(ls -A "$T" | tr "\n" " ")" = "app bin calls hasBuilt home " ]'
: > "$CALLS"
run_entrypoint FAKE_SPLUNK_DOWN=1 DASHPUB_INIT_TRIES=2
check "DASHPUB_STATE_DIR unset + Splunk down: non-zero exit, no build" \
  '[ $RC -ne 0 ] && [ "$(count npm)" = 0 ] && [ "$(count init)" = 2 ]'
rm -rf "$T"

echo "# pass $PASS"
echo "# fail $FAIL"
[ "$FAIL" -eq 0 ]
