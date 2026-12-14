#!/bin/bash
set -euo pipefail

PDIR=$3
PLUGIN_BIN="$LBPBIN/$PDIR/houseviewer-loxone"

mkdir -p "$LBPDATA/$PDIR" "$LBPLOG/$PDIR"
chmod 755 "$PLUGIN_BIN"/*.sh

if ! "$PLUGIN_BIN/install-runtime.sh" "$PDIR"; then
    echo "<ERROR> Could not install the verified Node.js runtime."
    exit 2
fi
if ! "$PLUGIN_BIN/start.sh" "$PDIR"; then
    echo "<ERROR> Could not start the HouseViewer Loxone simulator."
    exit 2
fi

echo "<OK> HouseViewer Loxone simulator plugin is installed."
echo "<INFO> Open it from the LoxBerry Plugin Management page."
