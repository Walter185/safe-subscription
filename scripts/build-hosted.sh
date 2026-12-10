#!/usr/bin/env bash
set -euo pipefail

case "$(uname -m)" in
  x86_64) architecture=x86_64 ;;
  aarch64|arm64) architecture=aarch64 ;;
  *) echo "Unsupported architecture for the Aiken build." >&2; exit 1 ;;
esac

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
asset="aiken-$architecture-unknown-linux-musl.tar.gz"
release="https://github.com/aiken-lang/aiken/releases/download/v1.1.24"
(
  cd "$workdir"
  curl --fail --silent --show-error --location --remote-name "$release/$asset"
  curl --fail --silent --show-error --location --remote-name "$release/$asset.sha256"
  printf '%s  %s\n' "$(cut -d ' ' -f1 "$asset.sha256")" "$asset" | sha256sum --check -
  tar -xzf "$asset"
)
(
  cd on-chain
  "$workdir/${asset%.tar.gz}/aiken" build
)
cp on-chain/plutus.json blueprint/plutus.json
npm --prefix off-chain run build

mkdir -p dist
cp frontend/index.html frontend/styles.css frontend/app.js frontend/address.js frontend/preprod.js dist/
