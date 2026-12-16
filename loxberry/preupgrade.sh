#!/bin/bash
set -euo pipefail
trap 'echo "<ERROR> Could not preserve plugin data; upgrade cancelled."; exit 2' ERR

PDIR=$3
if ! "$LBPBIN/$PDIR/houseviewer-loxone/stop.sh" "$PDIR"; then
    echo "<ERROR> Could not safely stop the HouseViewer Loxone bridge."
    exit 2
fi

BACKUP="$6/houseviewer-preserved-data"
mkdir -m 700 "$BACKUP"
for file in gateway-state.json miniserver-bridge.json architectural-house.json.bak; do
    if [ -f "$LBPDATA/$PDIR/$file" ]; then
        install -m 600 "$LBPDATA/$PDIR/$file" "$BACKUP/$file"
    fi
done
exit 0
