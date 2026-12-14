#!/bin/bash
set -euo pipefail

PDIR=${1:?Plugin folder is required}
DATA_DIR="$LBPDATA/$PDIR"
RUNTIME_DIR="$DATA_DIR/runtime"
NODE_VERSION=24.11.0
NODE_RELEASE="v$NODE_VERSION"

case "$(uname -m)" in
    aarch64) NODE_ARCH=arm64 ;;
    x86_64) NODE_ARCH=x64 ;;
    *)
        echo "<ERROR> Unsupported processor architecture: $(uname -m)"
        exit 2
        ;;
esac

NODE_BIN="$RUNTIME_DIR/node"
if [ -x "$NODE_BIN" ] && [ "$("$NODE_BIN" --version)" = "v$NODE_VERSION" ]; then
    exit 0
fi

ARCHIVE="node-${NODE_RELEASE}-linux-${NODE_ARCH}.tar.xz"
BASE_URL="https://nodejs.org/dist/${NODE_RELEASE}"
DOWNLOAD_DIR=$(mktemp -d "$DATA_DIR/.node-download.XXXXXX")
trap 'rm -rf -- "$DOWNLOAD_DIR"' EXIT

echo "<INFO> Downloading the official Node.js $NODE_VERSION runtime for $NODE_ARCH."
curl --fail --location --silent --show-error "$BASE_URL/$ARCHIVE" -o "$DOWNLOAD_DIR/$ARCHIVE"
curl --fail --location --silent --show-error "$BASE_URL/SHASUMS256.txt" -o "$DOWNLOAD_DIR/SHASUMS256.txt"

CHECKSUM_LINE=$(grep -F "  $ARCHIVE" "$DOWNLOAD_DIR/SHASUMS256.txt" || true)
if [ -z "$CHECKSUM_LINE" ]; then
    echo "<ERROR> Node.js release checksum was not found."
    exit 2
fi
printf '%s\n' "$CHECKSUM_LINE" | (cd "$DOWNLOAD_DIR" && sha256sum --check --status)

tar -xJf "$DOWNLOAD_DIR/$ARCHIVE" -C "$DOWNLOAD_DIR"
mkdir -p "$RUNTIME_DIR"
install -m 755 "$DOWNLOAD_DIR/node-${NODE_RELEASE}-linux-${NODE_ARCH}/bin/node" "$NODE_BIN"
install -m 644 "$DOWNLOAD_DIR/node-${NODE_RELEASE}-linux-${NODE_ARCH}/LICENSE" "$RUNTIME_DIR/LICENSE"

if [ "$("$NODE_BIN" --version)" != "v$NODE_VERSION" ]; then
    echo "<ERROR> Installed Node.js runtime did not report the expected version."
    exit 2
fi

echo "<OK> Installed the verified Node.js $NODE_VERSION runtime."
