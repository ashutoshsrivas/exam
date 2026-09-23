#!/usr/bin/env bash
# Build locally and ship to production without dropping requests.
#   bash deploy/deploy.sh [server-ip]        (default: current prod IP)
# The server is too small to run `next build`, so the frontend is built here.
set -euo pipefail
HOST=${1:-3.110.55.173}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SSH="ssh -i $ROOT/exam-slot.pem -o BatchMode=yes -o StrictHostKeyChecking=accept-new"
DEST=ubuntu@$HOST:/home/ubuntu/exam-next

cd "$ROOT/frontend"
rm -rf .next
NEXT_PUBLIC_API_URL=https://exam-slot.geu.ac.in \
NEXT_PUBLIC_ORG_NAME="Graphic Era University" \
NEXT_PUBLIC_ORG_UNIT="Examination Cell" \
  npx next build >/dev/null
echo "built $(cat .next/BUILD_ID)"

cd "$ROOT"
rsync -az -e "$SSH" ecosystem.config.cjs deploy "$DEST/"
rsync -az -e "$SSH" --exclude node_modules --exclude .env backend/ "$DEST/backend/"
rsync -az -e "$SSH" --exclude node_modules --exclude .next --exclude '.env*' --exclude '*.tsbuildinfo' frontend/ "$DEST/frontend/"
# Upload the new build beside the live one, then swap directories in one step,
# so the running frontend never reads a half-copied .next.
rsync -az --delete -e "$SSH" --exclude cache frontend/.next/ "$DEST/frontend/.next-new/"

$SSH ubuntu@$HOST '
set -e
cd ~/exam-next/backend && npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1 || npm install --omit=dev --no-audit --no-fund >/dev/null
cd ~/exam-next/frontend && npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1
rm -rf node_modules/@next/swc-linux-x64-musl
rm -rf .next-old && { [ -d .next ] && mv .next .next-old || true; } && mv .next-new .next
cd ~/exam-next
pm2 startOrReload ecosystem.config.cjs --update-env >/dev/null   # backend: rolling, one instance at a time
pm2 save >/dev/null
rm -rf frontend/.next-old
sleep 4
pm2 ls
curl -fs http://127.0.0.1:4000/health && echo "  <- backend"
curl -s -o /dev/null -w "frontend /login -> %{http_code}\n" http://127.0.0.1:3000/login
'
echo "deployed $(cat frontend/.next/BUILD_ID) to $HOST"
