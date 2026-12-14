#!/bin/bash
set -euo pipefail

case "$(uname -m)" in
    aarch64|x86_64) ;;
    *)
        echo "<ERROR> This plugin requires a 64-bit ARM or x86_64 LoxBerry host."
        exit 2
        ;;
esac

exit 0
