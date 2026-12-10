#!/usr/bin/env bash
set -euo pipefail

cp off-chain/blueprints/preprod.json blueprint/plutus.json
npm --prefix off-chain run build

mkdir -p dist
cp frontend/index.html frontend/styles.css frontend/app.js frontend/address.js frontend/preprod.js dist/
