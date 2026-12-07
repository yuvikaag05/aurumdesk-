# Copies the data in your PC's database (applications, customers, photos, bills, signatures, messages, audit)
# to the AWS server. Run on your PC from the project folder:
#   powershell -NoProfile -ExecutionPolicy Bypass -File aws\migrate-to-server.ps1
# Rows that already exist on the server are kept. Staff logins, sessions and one-time codes are not copied.
param(
  [string]$Ip = '13.236.128.30',
  [string]$Key = 'C:\aws\aurumdesk-key.pem'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$line = Get-Content (Join-Path $root '.env') | Where-Object { $_ -like 'DATABASE_URL=*' } | Select-Object -Last 1
if (-not $line) { throw 'DATABASE_URL was not found in .env' }
$url = ($line -replace '^DATABASE_URL=', '').Trim().Trim('"')
# split at the last @, because a password may itself contain @ (pg_dump cannot read such a URL)
if ($url -notmatch '^postgres(?:ql)?://([^:/@]+)(?::(.*))?@([^@/:]+)(?::(\d+))?/([^?]+)') { throw 'DATABASE_URL is not in the form postgres://user:password@host:port/database' }
$conn = @('-h', $Matches[3], '-p', $(if ($Matches[4]) { $Matches[4] } else { '5432' }), '-U', $Matches[1], '-d', $Matches[5])
$pass = [Uri]::UnescapeDataString([string]$Matches[2])
$dump = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_dump.exe' | Sort-Object FullName | Select-Object -Last 1
if (-not $dump) { throw 'pg_dump.exe was not found. Is PostgreSQL installed on this PC?' }
if (-not (Test-Path $Key)) { throw "Key file not found: $Key" }

Write-Host "This copies the personal data in your PC's database (ID photos, phone numbers, bills) to the public server $Ip." -ForegroundColor Yellow
if ((Read-Host 'Type COPY to continue') -cne 'COPY') { Write-Host 'Nothing was copied.'; return }

$file = Join-Path $env:TEMP ('aurum-move-' + [Guid]::NewGuid().ToString('N') + '.sql')
$ssh = @('-i', $Key, '-o', 'StrictHostKeyChecking=accept-new'); $target = "ec2-user@$Ip"
try {
  $env:PGPASSWORD = $pass
  & $dump.FullName --data-only --inserts --on-conflict-do-nothing --exclude-table-data=staff --exclude-table-data=sessions --exclude-table-data=otps --exclude-table-data=sms_verifs --exclude-table-data=email_links -f $file @conn
  if ($LASTEXITCODE -ne 0) { throw 'Reading the local database failed.' }
  & scp @ssh $file "${target}:aurum-move.sql"
  if ($LASTEXITCODE -ne 0) { throw 'Upload failed.' }
} finally { $env:PGPASSWORD = $null; Remove-Item $file -Force -ErrorAction SilentlyContinue }

# no double quotes inside: Windows PowerShell mangles them when passing arguments to ssh
# single-quoted on purpose: PowerShell must not expand the dollar signs
$run = 'cd aurumdesk && bash aws/backup.sh && docker compose stop app && docker compose exec -T db psql -q -U aurum aurumdesk < ~/aurum-move.sql >/dev/null; ' +
       'echo ''SELECT setval($$docs_clock$$, (SELECT COALESCE(max(u),0)+1 FROM docs)); SELECT setval($$audit_id_seq$$, (SELECT COALESCE(max(id),0)+1 FROM audit)); SELECT k, count(*) FROM docs WHERE j IS NOT NULL GROUP BY k ORDER BY k;'' | docker compose exec -T db psql -U aurum aurumdesk; ' +
       'rm -f ~/aurum-move.sql; docker compose start app'
& ssh @ssh $target $run
if ($LASTEXITCODE -ne 0) { throw 'The import on the server failed. Scroll up for the message.' }
Write-Host 'Done. The table above shows how many records the server now holds.' -ForegroundColor Green
