#!/usr/bin/env bash
set -euo pipefail

cp off-chain/blueprints/preprod.json blueprint/plutus.json
npm --prefix off-chain run build

mkdir -p dist/vendor
cp frontend/safe-subscription-demo.mp4 frontend/demo-poster.jpg dist/
cp frontend/index.html frontend/styles.css frontend/app.js frontend/address.js frontend/balance-alert.js frontend/preprod.js frontend/balance-risk.js frontend/subscription-cards.css dist/
cp frontend/node_modules/sweetalert2/dist/sweetalert2.all.min.js dist/vendor/
cp frontend/node_modules/sweetalert2/LICENSE dist/vendor/sweetalert2-LICENSE.txt