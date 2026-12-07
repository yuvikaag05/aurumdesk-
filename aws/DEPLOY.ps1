<#
  AurumDesk: one-file deployment to an AWS EC2 server, run from your Windows PC.

  DO THESE THREE THINGS IN THE AWS CONSOLE FIRST (a script cannot sign up for you):
    1. Create the AWS account, choose the Free plan, turn on MFA, set a budget alert, pick region Mumbai.
    2. EC2 > Key Pairs > Create key pair "aurumdesk-key" (.pem) and save it, e.g. C:\aws\aurumdesk-key.pem
       EC2 > Security Groups: allow SSH 22 from My IP, HTTP 80 and HTTPS 443 from anywhere.
       EC2 > Launch instance: Amazon Linux 2023, t3.small, that key pair and security group, 20 GB disk.
       EC2 > Elastic IPs > Allocate, then Associate with the instance. Note the IP.
    3. Decide the site name: your own domain with an A record to the IP, or  1-2-3-4.sslip.io  (IP with dashes).
       (Details with screenshots-in-words: docs\AWS-CONSOLE-WALKTHROUGH.md, Parts 1-3)

  THEN RUN THIS FILE from the project folder:
    powershell -NoProfile -ExecutionPolicy Bypass -File aws\DEPLOY.ps1

  It asks for the server IP, key file, site name and your Twilio / Gmail / Gemini values, then:
  builds the zip, uploads it, installs Docker on the server, writes the settings file there,
  starts the app and checks it. Your keys are sent only to your server over SSH, never stored on this PC
  (except a temporary file that is deleted at the end).
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Ask($q, $default) { $a = Read-Host ($q + $(if ($default) { " [$default]" } else { '' })); if (-not $a) { $a = $default }; $a }
function Secret($q) { $s = Read-Host $q -AsSecureString; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) }
function Rand($n) { -join ((1..$n) | ForEach-Object { '0123456789abcdef'[(Get-Random -Maximum 16)] }) }
function Step($t) { Write-Host ''; Write-Host "== $t" -ForegroundColor Cyan }

foreach ($tool in 'ssh', 'scp') { if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool not found. Windows Settings > Apps > Optional features > add 'OpenSSH Client', then run again." } }

Step 'Your server'
$ip = Ask 'Elastic IP of the server (e.g. 13.233.1.2)'
if ($ip -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'That does not look like an IP address.' }
$key = Ask 'Path of your .pem key file' 'C:\aws\aurumdesk-key.pem'
if (-not (Test-Path $key)) { throw "Key file not found: $key" }
$site = Ask 'Site name (domain, or IP with dashes + .sslip.io)' (($ip -replace '\.', '-') + '.sslip.io')

Step 'Your keys (typing is hidden for secrets; leave blank to skip a feature)'
$twSid = Ask 'Twilio Account SID'
$twTok = if ($twSid) { Secret 'Twilio Auth Token' } else { '' }
$twVer = if ($twSid) { Ask 'Twilio Verify Service SID (starts with VA)' } else { '' }
$gmail = Ask 'Gmail address used to send email'
$gpass = if ($gmail) { (Secret 'Gmail app password (16 characters)') -replace '\s', '' } else { '' }
$gem = Secret 'Gemini API key (reads the ID photos)'

Step 'Fixing key file permissions'
icacls $key /inheritance:r | Out-Null
icacls $key /grant:r "$($env:USERNAME):(R)" | Out-Null

$sshOpt = @('-i', $key, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ServerAliveInterval=30')
$target = "ec2-user@$ip"

Step 'Testing the connection'
& ssh @sshOpt $target 'echo connected'
if ($LASTEXITCODE -ne 0) { throw 'Cannot connect. Check: instance is Running, the IP is right, and the SSH rule in the security group allows YOUR current IP.' }

Step 'Building the upload bundle'
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'make-bundle.ps1') | Select-Object -First 1
if ($LASTEXITCODE -ne 0) { throw 'Bundle build failed.' }
$zip = Join-Path $root 'dist\aurumdesk-aws.zip'

Step 'Writing the settings file (temporary, deleted at the end)'
$adminPw = (-join ((1..16) | ForEach-Object { 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[(Get-Random -Maximum 57)] }))
$lines = @(
  'SESSION_SECRET=' + (Rand 64),
  'ADMIN_PASSWORD=' + $adminPw,
  'PUBLIC_URL=https://' + $site,
  'SMS_PROVIDER=' + $(if ($twSid) { 'twilio-verify' } else { 'none' }),
  'TWILIO_SID=' + $twSid, 'TWILIO_TOKEN=' + $twTok, 'TWILIO_VERIFY_SID=' + $twVer,
  'EMAIL_PROVIDER=' + $(if ($gmail) { 'smtp' } else { 'none' }),
  ('MAIL_FROM="AurumDesk <' + $gmail + '>"'),
  'SMTP_HOST=smtp.gmail.com', 'SMTP_PORT=465', 'SMTP_USER=' + $gmail, 'SMTP_PASS=' + $gpass,
  'GEMINI_API_KEY=' + $gem
)
$tmp = Join-Path $env:TEMP ('aurum-env-' + (Rand 6) + '.txt')
[IO.File]::WriteAllText($tmp, (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding($false)))

try {
  Step 'Uploading to the server'
  & scp @sshOpt $zip "${target}:aurumdesk-aws.zip"
  if ($LASTEXITCODE -ne 0) { throw 'Upload of the zip failed.' }
  & scp @sshOpt $tmp "${target}:aurum-env.tmp"
  if ($LASTEXITCODE -ne 0) { throw 'Upload of the settings failed.' }
} finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }

Step 'Installing Docker and preparing the server (1-3 minutes)'
$prep = "set -e; sudo dnf install -y unzip >/dev/null; mkdir -p aurumdesk; cd aurumdesk; unzip -o ../aurumdesk-aws.zip >/dev/null; " +
        "if [ ! -f .env.production ]; then install -m 600 ../aurum-env.tmp .env.production; fi; rm -f ../aurum-env.tmp; " +
        "bash aws/setup-server.sh $site"
& ssh @sshOpt $target $prep
if ($LASTEXITCODE -ne 0) { throw 'Server preparation failed. Scroll up for the message.' }

Step 'Building and starting the application (3-8 minutes)'
& ssh @sshOpt $target 'cd aurumdesk && docker compose up -d --build && docker compose ps'
if ($LASTEXITCODE -ne 0) { throw 'docker compose failed. Run:  ssh -i KEY ec2-user@IP "cd aurumdesk && docker compose logs --tail 50 app"' }

Step 'Checking the website (certificate can take up to a minute)'
$ok = $false
foreach ($i in 1..12) {
  try { $r = Invoke-WebRequest "https://$site/health" -UseBasicParsing -TimeoutSec 10; if ($r.StatusCode -eq 200) { $ok = $true; break } } catch { }
  Start-Sleep 10
}
Write-Host ''
if ($ok) { Write-Host "LIVE:  https://$site" -ForegroundColor Green }
else { Write-Host "Not reachable yet. Check that $site points to $ip (nslookup $site) and ports 80/443 are open, then run:" -ForegroundColor Yellow
       Write-Host "  ssh -i $key $target `"cd aurumdesk && docker compose logs --tail 40 caddy`"" }
Write-Host ''
Write-Host "Staff login:  ADM-0001   password: $adminPw" -ForegroundColor Green
Write-Host 'Write the password down now; it is also in ~/aurumdesk/.env.production on the server.'
Write-Host 'Next: log in, create staff accounts, and set up the nightly backup (see docs\AWS-CONSOLE-WALKTHROUGH.md Part 10).'
