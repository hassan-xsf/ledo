#!/usr/bin/env bash
# Nightly on the VM (crontab: 15 3 * * * bash ~/ledo/scripts/backup.sh): dump the ledo DB to ~/backups (14 days
# kept) and drop form screenshots older than 14 days. A failed dump sends an hNotis alert.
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
  pass=$(grep '^HNOTIS_PASSWORD=' ~/ledo/.env | cut -d= -f2-)
  curl -s -m 10 -X POST https://noti.ihassn.com/api/noti/hit -H "Authorization: Bearer $pass" \
    -d '{"title":"Ledo backup failed","message":"pg_dump on the VM failed; check ~/backups and the DB."}' >/dev/null
  exit 1
fi
find "$dir" -name 'ledo-*.sql.gz' -mtime +14 -delete
find ~/ledo/screenshots -name '*.png' -mtime +14 -delete 2>/dev/null || true
