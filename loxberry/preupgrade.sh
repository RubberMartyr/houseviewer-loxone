#!/bin/bash
set -euo pipefail

PDIR=$3
if ! "$LBPBIN/$PDIR/houseviewer-loxone/stop.sh" "$PDIR"; then
    echo "<ERROR> Could not safely stop the HouseViewer Loxone simulator."
    exit 2
fi
exit 0
