#!/bin/bash
set -euo pipefail

case "$(uname -m)" in
    armv7l|aarch64|x86_64) ;;
    *)
        echo "<ERROR> This plugin requires an ARMv7, 64-bit ARM, or x86_64 LoxBerry host."
        exit 2
        ;;
esac

exit 0
