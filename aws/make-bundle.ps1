# Builds dist\aurumdesk-aws.zip: only the files the server needs. No .env, tests or node_modules.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
$zip = Join-Path $dist 'aurumdesk-aws.zip'
if (Test-Path $zip) { Remove-Item $zip }
$files = 'Dockerfile', '.dockerignore', '.platform', 'package.json', 'package-lock.json', 'server.js', 'schema.sql', 'public', 'docker-compose.yml', 'Caddyfile', '.env.production.example', 'aws/setup-server.sh', 'aws/backup.sh'
# Windows tar writes forward slashes, which Linux needs (Compress-Archive in PowerShell 5.1 does not)
& "$env:SystemRoot\System32\tar.exe" -a -c -f $zip -C $root $files
if ($LASTEXITCODE -ne 0) { throw 'tar failed' }
Write-Output "Created $zip"
& "$env:SystemRoot\System32\tar.exe" -t -f $zip
