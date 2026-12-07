# Managing the data on the AWS server

Written for: whoever runs the deployed server. Commands run **on the server** in `~/aurumdesk` unless marked "on your PC". The database is PostgreSQL in the `db` container; it has no public port.

## Look at the data

```
docker compose exec db psql -U aurum aurumdesk
```

Inside `psql` (leave with `\q`):

```sql
SELECT id, role, active FROM staff;
SELECT status, count(*) FROM docs WHERE k='aurum_apps' AND j IS NOT NULL GROUP BY status;
SELECT at, actor, action, target FROM audit ORDER BY id DESC LIMIT 20;
```

Do not edit rows by hand; use the staff portal, so the audit trail stays complete.

## Staff cannot sign in

```
docker compose exec -T app node - ADM-0001 < aws/reset-staff.js
```

Lists the staff accounts, sets a new random password for the one named (shown once), unlocks it and records the reset in the audit trail. `ADMIN_PASSWORD` in `.env.production` is only used the very first time the app starts; changing it later does nothing.

## Dummy records

```
docker compose exec -T app node - < aws/seed-demo.js              # add 12
docker compose exec -T app node - --remove < aws/seed-demo.js     # remove them
```

Twelve made-up customers (mobiles 6000000001 to 6000000012, application numbers AG90000001 to AG90000012), one or two at each stage. No SMS or email is sent and they cannot sign in. Remove them before showing real figures: they count in the overview totals.

## Back up

```
bash aws/backup.sh
```

On your PC, copy the backups off the server:

```
scp -i C:\aws\aurumdesk-key.pem -r ec2-user@13.236.128.30:~/aurumdesk/backups C:\aws\backups
```

## Restore a backup (replaces everything now in the database)

```
bash aws/backup.sh                       # note: overwrites today's file, so copy older ones away first
docker compose stop app
docker compose exec -T db psql -U aurum -d postgres -c "DROP DATABASE aurumdesk WITH (FORCE)" -c "CREATE DATABASE aurumdesk"
gunzip -c backups/aurum-YYYY-MM-DD.sql.gz | docker compose exec -T db psql -U aurum aurumdesk
docker compose start app
```

Restore from an **older** file than today's, or copy the file you want to another name before running the first line.

## Move your PC's data to the server (optional)

Your local database may hold real ID photos and phone numbers, and the server is public. Move it only if you need it; otherwise use the dummy records. These steps have not been run end to end.

Staff accounts, sessions and pending codes are deliberately left out, so weak local passwords do not reach the server. Customer PINs keep working. The "this ID is already registered" check will not recognise moved ID numbers unless the server uses the same `SESSION_SECRET` as your PC.

On your PC, in the project folder:

```
$u = (Get-Content .env | Where-Object { $_ -like 'DATABASE_URL=*' }) -replace '^DATABASE_URL=', ''
& "C:\Program Files\PostgreSQL\19\bin\pg_dump.exe" --data-only --inserts --on-conflict-do-nothing --exclude-table-data=staff --exclude-table-data=sessions --exclude-table-data=otps --exclude-table-data=sms_verifs --exclude-table-data=email_links -f C:\aws\local-data.sql $u
scp -i C:\aws\aurumdesk-key.pem C:\aws\local-data.sql ec2-user@13.236.128.30:~
```

On the server:

```
bash aws/backup.sh
docker compose stop app
docker compose exec -T db psql -U aurum aurumdesk < ~/local-data.sql
docker compose exec -T db psql -U aurum aurumdesk -c "SELECT setval('docs_clock', (SELECT max(u) FROM docs) + 1)" -c "SELECT setval('audit_id_seq', (SELECT max(id) FROM audit) + 1)"
docker compose start app
rm ~/local-data.sql
```

Then delete `C:\aws\local-data.sql` on your PC. A newer `pg_dump` may print a warning about an unknown setting; check the row counts afterwards.
