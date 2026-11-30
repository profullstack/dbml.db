#!/bin/sh
# Deploy dbml.db to c0mpute Apps. Accounts and Ask history live in /data
# (SQLite), snapshotted every 30 s and restored on redeploy or failover.
# Deploy (run on a box with the c0mpute CLI and the
# owner key, e.g. dev2). Stateless app: two copies, primary on vienna2 with
# dev2 allowed as a second holder. The Moshpit name dbml.db points at the app id.
#
#   sh deploy/deploy.sh            # build + deploy the checkout
#
# Secrets (only for the paid tier; the free tier needs none) come from the
# logicsrc vault profullstack/dbml-db--prod and are sealed to each holder:
#   c0mpute apps secrets set dbml-db COINPAY_X402_KEY=... CRAWL_PAY_TO=...
# (by app NAME: secrets set under the app id are never sealed by a deploy)
set -eu
cd "$(dirname "$0")/.."

DEV2=12D3KooWSFxwveBjrGy4n1Djg3vpQD5aHPCXYCQHZWruffig7P4J
VIENNA2=12D3KooWS4GCJ6c46n3yN6vKTAmQ2Faqx1Yufvkhob6bJxgFtvuX

exec c0mpute apps deploy . \
  --name dbml-db \
  --port 8080 \
  --health /health \
  --memory-mb 256 \
  --cpus 0.5 \
  --replicas 2 \
  --state /data \
  --snapshot-secs 30 \
  --wait-secs 240 \
  --host "$VIENNA2" \
  --host "$DEV2"
