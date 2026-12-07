# Starts AurumDesk locally. Settings come from the .env file next to this script (not committed).
Set-Location $PSScriptRoot

# Clear leftovers from earlier terminal sessions so .env is the only source
Remove-Item Env:RESEND_KEY, Env:SMS_PROVIDER, Env:TWILIO_SID, Env:TWILIO_TOKEN, Env:TWILIO_FROM, Env:TWILIO_VERIFY_SID, Env:FAST2SMS_KEY -ErrorAction SilentlyContinue

# Free port 3000 if an old server is still running
Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force }

$envFile = Join-Path $PSScriptRoot '.env'
if (-not (Test-Path $envFile)) { Write-Error ".env not found. Copy .env.example to .env and fill it in."; exit 1 }
Get-Content $envFile | ForEach-Object {
  $line = $_.Trim()
  if ($line -eq '' -or $line.StartsWith('#')) { return }
  $i = $line.IndexOf('=')
  if ($i -lt 1) { return }
  $name = $line.Substring(0, $i).Trim()
  $value = $line.Substring($i + 1).Trim().Trim('"').Trim("'")
  Set-Item -Path "Env:$name" -Value $value
}

npm start
