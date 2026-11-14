#!/usr/bin/env bash
# Nightly on the VM (crontab: 15 3 * * * bash ~/ledo/scripts/backup.sh): dump the ledo DB to ~/backups (14 days
# kept) and drop form screenshots older than 14 days. A failed dump just exits 1.
# ponytail: backups sit on the same VM; copy them off-box (R2, another host) if the VM itself is the risk.
set -uo pipefail
set -a; . ~/ledo.prod.env; set +a
dir=~/backups
mkdir -p "$dir"
file="$dir/ledo-$(date +%F).sql.gz"
if pg_dump --no-owner "$DATABASE_URL" | gzip > "$file.tmp" && [ -s "$file.tmp" ]; then
  mv "$file.tmp" "$file"
else
  rm -f "$file.tmp"
  exit 1
fi
find "$dir" -name 'ledo-*.sql.gz' -mtime +14 -delete
find ~/ledo/screenshots -name '*.png' -mtime +14 -delete 2>/dev/null || true
