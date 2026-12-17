#!/bin/bash
set -euo pipefail
trap 'echo "<ERROR> Could not restore or start the plugin."; exit 2' ERR

PDIR=$3
PLUGIN_BIN="$LBPBIN/$PDIR/houseviewer-loxone"

mkdir -p "$LBPDATA/$PDIR" "$LBPLOG/$PDIR"
chmod 755 "$PLUGIN_BIN"/*.sh

BACKUP="${6:-}/houseviewer-preserved-data"
if [ -n "${6:-}" ] && [ -d "$BACKUP" ]; then
    for file in gateway-state.json miniserver-bridge.json architectural-house.json.bak; do
        if [ -f "$BACKUP/$file" ]; then
            install -m 600 "$BACKUP/$file" "$LBPDATA/$PDIR/$file"
        fi
    done
fi

if ! "$PLUGIN_BIN/install-runtime.sh" "$PDIR"; then
    echo "<ERROR> Could not install the verified Node.js runtime."
    exit 2
fi
if ! "$PLUGIN_BIN/start.sh" "$PDIR"; then
    echo "<ERROR> Could not start the HouseViewer Loxone bridge."
    exit 2
fi

echo "<OK> HouseViewer Loxone plugin is installed."
echo "<INFO> Open it from the LoxBerry Plugin Management page."
