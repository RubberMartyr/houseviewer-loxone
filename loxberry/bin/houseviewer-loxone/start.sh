#!/bin/bash
set -euo pipefail

PDIR=${1:?Plugin folder is required}
DATA_DIR="$LBPDATA/$PDIR"
APP_DIR="$LBPBIN/$PDIR/houseviewer-loxone"
NODE_BIN="$DATA_DIR/runtime/node"
SUPERVISOR="$APP_DIR/supervisor.mjs"
PID_FILE="$DATA_DIR/supervisor.pid"
LOG_DIR="$LBPLOG/$PDIR"

if [ ! -x "$NODE_BIN" ] || [ ! -f "$SUPERVISOR" ]; then
    echo "<ERROR> Plugin runtime is not installed. Run the plugin installer again."
    exit 1
fi

if [ -f "$PID_FILE" ]; then
    PID=$(cat "$PID_FILE")
    if [[ "$PID" =~ ^[0-9]+$ ]] && kill -0 "$PID" 2>/dev/null; then
        COMMAND_LINE=$(tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null || true)
        if [[ "$COMMAND_LINE" == *"$SUPERVISOR"* ]]; then
            exit 0
        fi
    fi
    rm -f "$PID_FILE"
fi

mkdir -p "$LOG_DIR"
if [ -f "$LOG_DIR/houseviewer-loxone.log" ] && [ "$(wc -c < "$LOG_DIR/houseviewer-loxone.log")" -gt 2097152 ]; then
    tail -n 2000 "$LOG_DIR/houseviewer-loxone.log" > "$LOG_DIR/houseviewer-loxone.log.tmp"
    mv "$LOG_DIR/houseviewer-loxone.log.tmp" "$LOG_DIR/houseviewer-loxone.log"
fi

NODE_ENV=development \
BRIDGE_MODE=miniserver \
DATA_DIR="$DATA_DIR" \
DEMO_PROJECT_ID=fixture-house \
DEMO_AUTH=true \
GATEWAY_PORT=5180 \
BRIDGE_PORT=5181 \
nohup "$NODE_BIN" "$SUPERVISOR" >> "$LOG_DIR/houseviewer-loxone.log" 2>&1 </dev/null &
PID=$!
printf '%s\n' "$PID" > "$PID_FILE"
chmod 600 "$PID_FILE"

sleep 1
if ! kill -0 "$PID" 2>/dev/null; then
    rm -f "$PID_FILE"
    echo "<ERROR> HouseViewer Loxone bridge failed to start. Check the plugin log."
    exit 1
fi

echo "<OK> HouseViewer Loxone bridge started."
