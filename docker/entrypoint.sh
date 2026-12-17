#!/bin/sh
set -e

# Set environment variables
export NEXT_PUBLIC_DASHPUBTITLE=$DASHPUB_TITLE
export NEXT_PUBLIC_DASHPUBSCREENSHOTDIR=$DASHPUB_SCREENSHOT_DIR
export NEXT_PUBLIC_DASHPUBSCREENSHOTEXT=$DASHPUB_SCREENSHOT_EXT
export NEXT_PUBLIC_DASHPUBSCREENSHOTS=$DASHPUB_SCREENSHOTS
export NEXT_PUBLIC_HOMETHEME=$DASHPUB_THEME
export NEXT_PUBLIC_DASHPUBHOSTEDBY=$DASHPUB_HOSTEDBY_NAME
export NEXT_PUBLIC_DASHPUBHOSTEDURL=$DASHPUB_HOSTEDBY_URL
export NEXT_PUBLIC_DASHPUBFOOTER=$DASHPUB_FOOTER
export NEXT_PUBLIC_DASHPUBREPO=$DASHPUB_REPO
export NEXT_PUBLIC_URL=$VERCEL_URL

# Set CLI environment variables (required for dashpub init to work)
export DASHPUB_FOLDERNAME=$DASHPUB_FOLDERNAME
export DASHPUB_PROJECTNAME=$DASHPUB_PROJECTNAME
export DASHPUB_APP=$DASHPUB_APP
export DASHPUB_DASHBOARDS=$DASHPUB_DASHBOARDS
export DASHPUB_VERCEL=$DASHPUB_VERCEL
export DASHPUB_CUSTOM_VIZ_PATH=$DASHPUB_CUSTOM_VIZ_PATH
export DASHPUB_CUSTOM_DEPS=$DASHPUB_CUSTOM_DEPS
export DASHPUB_CUSTOM_HOME_PATH=$DASHPUB_CUSTOM_HOME_PATH
export DASHPUB_CONFIGFILE=$DASHPUB_CONFIGFILE
export DASHPUB_BUILD_ID=$DASHPUB_BUILD_ID
export DASHPUB_DEFAULT_TTL=$DASHPUB_DEFAULT_TTL
export DASHPUB_FQDN=$DASHPUB_FQDN

export ENV_MODE="${ENV_MODE:-production}"
export NODE_ENV="${NODE_ENV:-production}"

git config --global user.email "dashpub@yourdomain.com"
git config --global user.name "Splunk DashPub"

# Ensure PATH includes standard locations (appended, so an existing PATH keeps its order)
export PATH="$PATH:/usr/local/bin:/usr/bin:/bin"

# Where `dashpub init` runs; the app it generates is $DASHPUB_HOME/app.
DASHPUB_HOME="${DASHPUB_HOME:-/home/nodejs}"
APP_DIR="$DASHPUB_HOME/app"
BUILT_MARKER="${DASHPUB_BUILT_MARKER:-/tmp/hasBuilt}"

# Outage resilience (see docker/README.md, "Surviving a Splunk outage at start"):
# - `dashpub init` needs Splunk. It is retried DASHPUB_INIT_RETRIES times, the wait
#   doubling from DASHPUB_INIT_RETRY_DELAY seconds (defaults: 5 tries, about 2 min).
# - With DASHPUB_STATE_DIR set, the last good app (definitions + build) is saved
#   there. If init still fails, the container starts from that saved app. If init
#   succeeds and the generated app is unchanged (hash), the saved build is reused
#   instead of running `npm run build` again.
INIT_RETRIES="${DASHPUB_INIT_RETRIES:-5}"
INIT_RETRY_DELAY="${DASHPUB_INIT_RETRY_DELAY:-8}"
STATE_DIR="${DASHPUB_STATE_DIR:-}"
STATE_TAR="$STATE_DIR/app.tar.gz"

echo "Starting DashPub container..."
echo "User: $(id)"
echo "Working directory: $(pwd)"
echo "Environment mode: $ENV_MODE"
echo "Current PATH: $PATH"

# Handle DASHPUB_BRANCH installation with proper permissions
if [ "${DASHPUB_BRANCH}" ]; then
  echo "Using dashpub from branch $DASHPUB_BRANCH"
  # Ensure we have proper permissions for global installation
  if [ "$(id -u)" = "0" ]; then
    # Running as root, install globally
    echo "Installing dashpub globally as root..."
    npm i -g https://github.com/livehybrid/dashpub/tarball/$DASHPUB_BRANCH  
  else
    # Not running as root, install to user directory
    echo "Installing dashpub to user directory..."
    npm i -g https://github.com/livehybrid/dashpub/tarball/$DASHPUB_BRANCH --prefix /home/nodejs/.npm-global
    export PATH="/home/nodejs/.npm-global/bin:$PATH"
    echo "Updated PATH: $PATH"
  fi
  echo "DashPub installation completed"
fi

# Function to run dashpub command
run_dashpub() {
  local cmd="$1"
  shift
  local args="$@"
  
  echo "Attempting to run dashpub $cmd with args: $args"
  
  # Try to find dashpub command
  if command -v dashpub >/dev/null 2>&1; then
    echo "Using global dashpub command: $(which dashpub)"
    dashpub $cmd $args
  elif [ -f "/usr/local/bin/dashpub" ]; then
    echo "Using dashpub from /usr/local/bin"
    /usr/local/bin/dashpub $cmd $args
  elif [ -f "/home/nodejs/.npm-global/bin/dashpub" ]; then
    echo "Using dashpub from user npm global"
    /home/nodejs/.npm-global/bin/dashpub $cmd $args
  elif [ -f "/build/cli/cli.js" ]; then
    echo "Using dashpub from build directory CLI"
    node /build/cli/cli.js $cmd $args
  else
    echo "ERROR: dashpub command not found anywhere!"
    echo "Available commands in /usr/local/bin:"
    ls -la /usr/local/bin/ || echo "No /usr/local/bin directory"
    echo "Available commands in /home/nodejs/.npm-global/bin:"
    ls -la /home/nodejs/.npm-global/bin/ 2>/dev/null || echo "No user npm global directory"
    echo "Checking for dashpub in common locations:"
    find /usr/local -name "dashpub" 2>/dev/null || echo "No dashpub found in /usr/local"
    find /home/nodejs -name "dashpub" 2>/dev/null || echo "No dashpub found in /home/nodejs"
    echo "Checking npm global list:"
    npm list -g --depth=0 2>/dev/null || echo "npm global list failed"
    echo "Checking if CLI file exists:"
    ls -la /build/cli/ 2>/dev/null || echo "No /build/cli directory"
    echo "Checking package.json bin field:"
    if [ -f "/build/package.json" ]; then
      echo "Package.json bin field:"
      node -e "const pkg = require('/build/package.json'); console.log('bin:', pkg.bin); console.log('main:', pkg.main);" 2>/dev/null || echo "Failed to read package.json"
    else
      echo "No package.json found in /build"
    fi
    exit 1
  fi
}

echo "DashPub command resolution completed"

# ---------------------------------------------------------------------------
# Outage resilience helpers
# ---------------------------------------------------------------------------

banner() {
  echo "=================================================================="
  echo "$@"
  echo "=================================================================="
}

# `dashpub init`, retried with a doubling wait. A failed attempt can leave a
# half-written app behind, and init would then stop at its "Overwrite?" prompt,
# so that folder goes before the next try. The first try runs exactly as before.
init_with_retry() {
  attempt=1
  delay="$INIT_RETRY_DELAY"
  while :; do
    if (cd "$DASHPUB_HOME" && run_dashpub init); then
      return 0
    fi
    if [ "$attempt" -ge "$INIT_RETRIES" ]; then
      echo "dashpub init failed $attempt times, giving up"
      return 1
    fi
    echo "dashpub init failed (attempt $attempt of $INIT_RETRIES); Splunk may be unreachable. Retrying in ${delay}s"
    sleep "$delay"
    rm -rf "$APP_DIR"
    attempt=$((attempt + 1))
    delay=$((delay * 2))
  done
}

# Hash of everything the build reads: the generated app minus build output,
# dependencies, logs and the state files themselves. package-lock.json is left
# out because `npm install` rewrites it.
build_hash() {
  (
    cd "$1" || exit 1
    echo "dashpub-state-v1"
    find . \( -path ./node_modules -o -path ./dist -o -path ./logs \) -prune -o -type f -print \
      | grep -vxE '\./(package-lock\.json|\.dashpub-build-hash|\.env\.dashpub-state)' \
      | LC_ALL=C sort \
      | while IFS= read -r f; do sha256sum "$f"; done
    env | grep '^VITE_' | LC_ALL=C sort || true
  ) | sha256sum | cut -d' ' -f1
}

# The hash recorded inside the saved app, or nothing.
saved_hash() {
  [ -n "$STATE_DIR" ] && [ -f "$STATE_TAR" ] || return 0
  tar -xzOf "$STATE_TAR" .dashpub-build-hash 2>/dev/null || true
}

# Unpack the saved app into a new folder next to $APP_DIR; print its path.
unpack_state() {
  tmp="$DASHPUB_HOME/.dashpub-restore.$$"
  rm -rf "$tmp"
  mkdir -p "$tmp"
  if tar -xzf "$STATE_TAR" -C "$tmp" && [ -d "$tmp/dist" ]; then
    echo "$tmp"
  else
    rm -rf "$tmp"
    return 1
  fi
}

# Save the built app to $STATE_DIR. Never fatal: a missing or full state volume
# must not stop a site that has just built successfully.
# Credentials stay out of it: the app's .env is replaced by a copy without any
# *PASSWORD*, *TOKEN*, *SECRET*, *KEY* or *AUTH* line (they come from the
# container environment, which is where `dashpub init` read them from).
save_state() {
  hash="$1"
  [ -n "$STATE_DIR" ] || return 0
  if ! mkdir -p "$STATE_DIR" 2>/dev/null; then
    echo "WARNING: cannot create DASHPUB_STATE_DIR $STATE_DIR; this build is not saved"
    return 0
  fi
  echo "$hash" > "$APP_DIR/.dashpub-build-hash"
  rm -f "$APP_DIR/.env.dashpub-state"
  if [ -f "$APP_DIR/.env" ]; then
    grep -viE '^[[:space:]]*(export[[:space:]]+)?[A-Za-z0-9_]*(PASSWORD|PASSWD|PASS|TOKEN|SECRET|KEY|AUTH|CREDENTIAL)[A-Za-z0-9_]*[[:space:]]*=' \
      "$APP_DIR/.env" > "$APP_DIR/.env.dashpub-state" || true
  fi
  tmp_tar="$STATE_DIR/.app.tar.gz.$(hostname 2>/dev/null || echo host).$$"
  # Top-level names only, so this works with BusyBox tar as well as GNU tar.
  entries="$(cd "$APP_DIR" && ls -A | grep -vxE 'node_modules|logs|\.env' || true)"
  # shellcheck disable=SC2086 # entries is a list of plain top-level names
  if (cd "$APP_DIR" && tar -czf "$tmp_tar" $entries) && mv -f "$tmp_tar" "$STATE_TAR"; then
    echo "Saved this build to $STATE_TAR (hash $hash)"
  else
    rm -f "$tmp_tar"
    echo "WARNING: could not save this build to $STATE_DIR"
  fi
  return 0
}

# Replace $APP_DIR with the saved app (init failed and Splunk is unreachable).
restore_state() {
  [ -n "$STATE_DIR" ] && [ -f "$STATE_TAR" ] || return 1
  unpacked="$(unpack_state)" || return 1
  rm -rf "$APP_DIR"
  mv "$unpacked" "$APP_DIR"
  if [ ! -f "$APP_DIR/.env" ] && [ -f "$APP_DIR/.env.dashpub-state" ]; then
    cp "$APP_DIR/.env.dashpub-state" "$APP_DIR/.env"
  fi
  return 0
}

# Put the saved build output (dist) into $APP_DIR when its hash matches.
reuse_saved_build() {
  hash="$1"
  [ -n "$STATE_DIR" ] || return 1
  saved="$(saved_hash)"
  if [ -z "$saved" ]; then
    echo "No saved build in $STATE_DIR yet"
    return 1
  fi
  if [ "$saved" != "$hash" ]; then
    echo "Dashboard definitions or template changed since the saved build (saved $saved, now $hash): rebuilding"
    return 1
  fi
  unpacked="$(unpack_state)" || { echo "WARNING: saved build in $STATE_TAR is unreadable: rebuilding"; return 1; }
  rm -rf "$APP_DIR/dist"
  mv "$unpacked/dist" "$APP_DIR/dist"
  rm -rf "$unpacked"
  return 0
}

# ---------------------------------------------------------------------------
# Configure (dashpub init), build, start
# ---------------------------------------------------------------------------

RESTORED=""

if [ ! -f "$BUILT_MARKER" ];
then
  if [ "${DASHPUB_APP}" ] || [ -n "${DASHPUB_CONFIGFILE}" ];
  then
    if [ "${DASHPUB_APP}" ]; then
      echo "Configuring dashpub with Env variables"
    else
      echo "Configuring dashpub"
    fi
    if init_with_retry; then
      cd "$APP_DIR"
      if [ "${DASHPUB_APP}" ] && [ "${DASHPUB_CUSTOM_HOME_PATH}" ];
      then
        /usr/local/bin/install-custom-home.sh "$DASHPUB_CUSTOM_HOME_PATH" src/components
      fi
      touch "$BUILT_MARKER"
    elif restore_state; then
      RESTORED=1
      banner "WARNING: dashpub init failed after $INIT_RETRIES tries (Splunk unreachable?)." \
        "Starting from the SAVED app in $STATE_TAR (hash $(saved_hash))." \
        "Dashboard definitions may be out of date. Restart the container once Splunk is back."
      # No $BUILT_MARKER: a restart of this container tries init again.
    else
      echo "ERROR: dashpub init failed and there is no saved app to start from${STATE_DIR:+ in $STATE_DIR}"
      exit 1
    fi
  else
    echo "Not using config file"
  fi
fi
while [ ! -f "$BUILT_MARKER" ] && [ -z "$RESTORED" ]
do
  echo "Waiting for app to be built - Please configure and build to continue..."
  sleep 5
done
cd "$APP_DIR"
if [ -n "$RESTORED" ]; then
  npm install
  echo "Using the saved build; not rebuilding"
else
  BUILD_HASH="$(build_hash "$APP_DIR")"
  npm install
  if reuse_saved_build "$BUILD_HASH"; then
    echo "Dashboard definitions unchanged (hash $BUILD_HASH): reusing the saved build from $STATE_TAR"
  else
    NODE_OPTIONS="--max-old-space-size=4096" npm run build
    save_state "$BUILD_HASH"
  fi
fi
if [ "$ENV_MODE" = "dev" ]; then
  echo "Starting in development mode..."
  npm run dev:full
else
  echo "Starting in production mode on port 3000..."
  export PORT=3000
  node server.js
fi
