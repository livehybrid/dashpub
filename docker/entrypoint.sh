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

# Ensure PATH includes standard locations (appended, so an earlier PATH entry still wins)
export PATH="$PATH:/usr/local/bin:/usr/bin:/bin"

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

# Where init generates the app, and the marker that says it is ready to build.
APP_DIR="${DASHPUB_APP_DIR:-/home/nodejs/app}"
BUILT_MARKER="${DASHPUB_BUILT_MARKER:-/tmp/hasBuilt}"

# init downloads the dashboards from Splunk, so retry it with backoff.
INIT_TRIES="${DASHPUB_INIT_TRIES:-5}"
INIT_RETRY_DELAY="${DASHPUB_INIT_RETRY_DELAY:-15}"
INIT_RETRY_MAX_DELAY="${DASHPUB_INIT_RETRY_MAX_DELAY:-120}"

# Optional persistent directory (a mounted volume per site). When set, the last good
# build is kept in $DASHPUB_STATE_DIR/app and the init output it was built from in
# $DASHPUB_STATE_DIR/source. Unset: nothing is saved or reused.
STATE_DIR="${DASHPUB_STATE_DIR:-}"
START_FROM_SAVED=""

has_saved_build() {
  [ -n "$STATE_DIR" ] && [ -f "$STATE_DIR/app/server.js" ]
}

run_init_with_retries() {
  attempt=1
  delay="$INIT_RETRY_DELAY"
  app_existed=""
  [ -e "$APP_DIR" ] && app_existed=1
  while true; do
    if run_dashpub init; then
      return 0
    fi
    if [ "$attempt" -ge "$INIT_TRIES" ]; then
      echo "dashpub init failed after $attempt attempts"
      return 1
    fi
    echo "dashpub init failed (attempt $attempt of $INIT_TRIES), retrying in ${delay}s..."
    # A half-written app folder would make the next init stop and ask to overwrite it.
    [ -z "$app_existed" ] && rm -rf "$APP_DIR"
    sleep "$delay"
    delay=$((delay * 2))
    [ "$delay" -gt "$INIT_RETRY_MAX_DELAY" ] && delay="$INIT_RETRY_MAX_DELAY"
    attempt=$((attempt + 1))
  done
}

init_or_fall_back() {
  if run_init_with_retries; then
    return 0
  fi
  if has_saved_build; then
    echo "################################################################"
    echo "WARNING: dashpub init failed, Splunk may be unreachable."
    echo "WARNING: SERVING THE LAST GOOD BUILD from $STATE_DIR/app"
    echo "WARNING: dashboards will not update until a restart succeeds."
    echo "################################################################"
    START_FROM_SAVED=1
    return 0
  fi
  echo "ERROR: dashpub init failed and there is no saved build to fall back to"
  exit 1
}

if [ ! -f "$BUILT_MARKER" ];
then
  if [ "${DASHPUB_APP}" ];
  then
    echo "Configuring dashpub with Env variables"
    init_or_fall_back
    if [ -z "$START_FROM_SAVED" ]; then
      cd "$APP_DIR"
      if [ "${DASHPUB_CUSTOM_HOME_PATH}" ];
        then
        /usr/local/bin/install-custom-home.sh "$DASHPUB_CUSTOM_HOME_PATH" src/components
      fi
    fi
    # yarn add typescript
    # yarn add --dev typescript @typescript-eslint/parser @typescript-eslint/eslint-plugin @next/eslint-plugin-next
    # yarn build
    touch "$BUILT_MARKER"
  elif [ -z "${DASHPUB_CONFIGFILE}" ];
  then
    echo "Not using config file"
  else
    echo "Configuring dashpub"
    init_or_fall_back
    touch "$BUILT_MARKER"
  fi
fi
while [ ! -f "$BUILT_MARKER" ]
do
  echo "Waiting for app to be built - Please configure and build to continue..."
  sleep 5
done

restore_saved_build() {
  rm -rf "$APP_DIR"
  cp -a "$STATE_DIR/app" "$APP_DIR"
}

# Keeps the build and the init output it came from, replacing the old pair.
save_build() {
  rm -rf "$STATE_DIR/app.new" &&
  cp -a "$APP_DIR" "$STATE_DIR/app.new" &&
  rm -rf "$STATE_DIR/app" "$STATE_DIR/source" &&
  mv "$STATE_DIR/app.new" "$STATE_DIR/app" &&
  mv "$STATE_DIR/source.new" "$STATE_DIR/source"
}

if [ -n "$START_FROM_SAVED" ]; then
  restore_saved_build
  cd "$APP_DIR"
elif has_saved_build && [ -d "$STATE_DIR/source" ] && diff -r -q "$STATE_DIR/source" "$APP_DIR" >/dev/null 2>&1; then
  echo "Dashboard definitions unchanged since the saved build, reusing it (no rebuild)"
  restore_saved_build
  cd "$APP_DIR"
else
  if [ -n "$STATE_DIR" ]; then
    # Snapshot the init output (definitions included) before npm install and the build change the tree.
    mkdir -p "$STATE_DIR"
    rm -rf "$STATE_DIR/source.new"
    cp -a "$APP_DIR" "$STATE_DIR/source.new"
  fi
  cd "$APP_DIR"
  npm install
  NODE_OPTIONS="--max-old-space-size=4096" npm run build
  if [ -n "$STATE_DIR" ]; then
    if save_build; then
      echo "Saved this build to $STATE_DIR"
    else
      echo "WARNING: could not save the build to $STATE_DIR"
    fi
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
