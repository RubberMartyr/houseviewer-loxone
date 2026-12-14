#!/bin/bash
set -euo pipefail

PDIR=$3
PLUGIN_BIN="$LBPBIN/$PDIR/houseviewer-loxone"
if ! "$PLUGIN_BIN/install-runtime.sh" "$PDIR"; then
    echo "<ERROR> Could not install the verified Node.js runtime."
    exit 2
fi
if ! "$PLUGIN_BIN/start.sh" "$PDIR"; then
    echo "<ERROR> Could not restart the HouseViewer Loxone simulator."
    exit 2
fi
exit 0
