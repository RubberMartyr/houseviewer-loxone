#!/bin/bash
set -euo pipefail

PDIR=$3
if ! sudo -u loxberry env \
    LBPBIN="$LBPBIN" \
    LBPDATA="$LBPDATA" \
    LBPLOG="$LBPLOG" \
    "$LBPBIN/$PDIR/houseviewer-loxone/stop.sh" "$PDIR"; then
    echo "<WARNING> The simulator could not be stopped safely."
    exit 1
fi

echo "<INFO> The LoxBerry Plugin Manager removes the plugin data and bundled Node runtime."
exit 0
