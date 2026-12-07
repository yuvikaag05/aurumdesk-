#!/bin/bash
# Nightly database copy: add with  crontab -e  ->  0 2 * * * cd ~/aurumdesk && bash aws/backup.sh
set -euo pipefail
mkdir -p backups
docker compose exec -T db pg_dump -U aurum aurumdesk | gzip > "backups/aurum-$(date +%F).sql.gz"
find backups -name 'aurum-*.sql.gz' -mtime +14 -delete
