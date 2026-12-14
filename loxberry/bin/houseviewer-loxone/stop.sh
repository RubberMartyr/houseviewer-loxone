#!/bin/bash
set -euo pipefail

PDIR=${1:?Plugin folder is required}
DATA_DIR="$LBPDATA/$PDIR"
APP_DIR="$LBPBIN/$PDIR/houseviewer-loxone"
SUPERVISOR="$APP_DIR/supervisor.mjs"
PID_FILE="$DATA_DIR/supervisor.pid"

if [ ! -f "$PID_FILE" ]; then
    exit 0
fi

PID=$(cat "$PID_FILE")
if [[ ! "$PID" =~ ^[0-9]+$ ]] || ! kill -0 "$PID" 2>/dev/null; then
    rm -f "$PID_FILE"
    exit 0
fi

PROCESS_OWNER=$(stat -c '%U' "/proc/$PID" 2>/dev/null || true)
COMMAND_LINE=$(tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null || true)
if [ "$PROCESS_OWNER" != "loxberry" ] || [[ "$COMMAND_LINE" != *"$SUPERVISOR"* ]]; then
    echo "<WARNING> Refusing to stop a process that is not this plugin's LoxBerry service."
    rm -f "$PID_FILE"
    exit 1
fi

kill -TERM "$PID"
for _ in $(seq 1 10); do
    if ! kill -0 "$PID" 2>/dev/null; then
        rm -f "$PID_FILE"
        echo "<OK> HouseViewer Loxone simulator stopped."
        exit 0
    fi
    sleep 1
done

echo "<WARNING> HouseViewer Loxone simulator is still shutting down."
exit 1
