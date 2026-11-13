#!/usr/bin/env bash
# Deploy on the VM: ssh ... 'bash ~/ledo/scripts/deploy.sh'
# Stops before restarting anything if install, checks, build or migrations fail, so a bad commit never goes live.
set -euo pipefail
cd ~/ledo
git pull --ff-only
npm ci --no-audit --no-fund
npm run check
npm run build
(set -a; . ~/ledo.prod.env; set +a; npm run db:migrate)
sudo systemctl restart ledo-web ledo-worker
for _ in $(seq 1 30); do
  if curl -s -m 5 http://127.0.0.1:3010/api/health | grep -q '"db":"ok"' && systemctl is-active --quiet ledo-worker; then
    echo "deploy ok: $(git log --oneline -1)"
    exit 0
  fi
  sleep 2
done
echo "not healthy after restart"
journalctl -u ledo-web -u ledo-worker -n 40 --no-pager
exit 1
