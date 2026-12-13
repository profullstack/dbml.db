#!/bin/sh
# Deploy dbml.db to c0mpute Apps. Accounts and Ask history live in /data
# (SQLite), snapshotted every 30 s and restored on redeploy or failover.
# Deploy (run on a box with the c0mpute CLI and the
# owner key, e.g. dev2). Three copies on any apps node that accepts the owner
# (vienna2, vienna, dev2 when it has room); no host pin, so a full node never
# leaves it with one copy (2026-12-02). The Moshpit name dbml.db points at the app id.
#
#   sh deploy/deploy.sh            # build + deploy the checkout
#
# Secrets (only for the paid tier; the free tier needs none) come from the
# logicsrc vault profullstack/dbml-db--prod and are sealed to each holder:
#   c0mpute apps secrets set dbml-db COINPAY_X402_KEY=... CRAWL_PAY_TO=...
# (by app NAME: secrets set under the app id are never sealed by a deploy)
set -eu
cd "$(dirname "$0")/.."

set --
if [ -n "${DBML_RELEASE_SHA:-}" ]; then
  set -- --env "DBML_RELEASE_SHA=$DBML_RELEASE_SHA"
fi

exec c0mpute apps deploy . \
  --name dbml-db \
  --port 8080 \
  --health /health \
  --memory-mb 256 \
  --cpus 0.5 \
  --replicas 3 \
  --state /data \
  --snapshot-secs 30 \
  --wait-secs 240 \
  "$@"
