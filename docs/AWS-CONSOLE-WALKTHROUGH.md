# AurumDesk on AWS: complete click-by-click walkthrough

Written for: someone deploying for the first time, on a Windows PC, using an AWS free-plan account. Follow it in order. Every step says where to click and what you should see.

**Note on screens:** AWS changes button names and layouts now and then. If a label differs slightly, look for the closest match. Prices and free-plan terms change too, so trust your own Billing page over this document.

---

## Part 0: What you will build

```
Your browser --HTTPS--> one EC2 server in Mumbai
                           |- Caddy       (gets the certificate, serves HTTPS)
                           |- AurumDesk   (the app, from our Dockerfile)
                           |- PostgreSQL  (the database, on the server's disk)
```

Time needed: about 90 minutes. Cost: paid from AWS free-plan credits, if your account qualifies (Part 1).

## Part 0.1: Checklist of what to have ready

| Item | Where to get it |
|---|---|
| A credit/debit card (for AWS sign-up checks) | yours |
| A mobile phone number for AWS verification | yours |
| An authenticator app (Google/Microsoft Authenticator) | phone app store |
| Twilio **Account SID**, **Auth Token**, **Verify Service SID** (starts with VA) | console.twilio.com. Create **new** ones; the old ones were used in testing |
| Gmail **App Password** (16 characters) | myaccount.google.com > Security > 2-Step Verification > App passwords |
| Gemini API key | aistudio.google.com |
| (Optional) a domain name | any registrar |
| The file `dist\aurumdesk-aws.zip` | built in Part 5 |

Keep a notepad open. You will write down: AWS account ID, instance IP, site name, admin password.

---

## Part 1: Create the AWS account

1. Open **https://aws.amazon.com** and click **Create an AWS Account**.
2. Enter your email, choose an account name (for example `aurumdesk-demo`), click **Verify email address**, and enter the code mailed to you.
3. Choose a strong root password and save it in a password manager.
4. Choose account type **Personal** (or Business if it is for a company) and fill in name, phone and address.
5. Enter your card. AWS may charge a small amount (about 1 USD or INR equivalent) and refund it to check the card.
6. Verify your phone by SMS or voice call.
7. When asked for a plan, choose the **Free plan** (not Paid). Free means you cannot be billed beyond the credits; when credits run out or 6 months pass the account is closed or must be upgraded. Read the screen: it states your credits and end date.
8. Choose **Basic support - Free**. Click **Complete sign up**.
9. Wait for the confirmation email (can take a few minutes), then click **Sign in to the console** and sign in as **Root user**.

> If you are offered only a paid plan, your account is probably not eligible for credits (only new AWS customers qualify). Then costs are real: a t3.small server costs roughly 15 to 20 USD a month. Decide before continuing.

### 1.1 Protect the root user with MFA

1. Top right, click your account name > **Security credentials**.
2. Under **Multi-factor authentication (MFA)** click **Assign MFA device**.
3. Name it `phone`, choose **Authenticator app**, click **Next**.
4. Scan the QR code with your authenticator app, enter two consecutive codes, click **Add MFA**.

### 1.2 See your credits and set a budget alert

1. In the search bar at the top type **Billing** and open **Billing and Cost Management**.
2. In the left menu open **Credits**. Note the amount and **expiry date** in your notepad.
3. Left menu > **Budgets** > **Create budget**.
4. Choose **Use a template (simplified)** > **Monthly cost budget**.
5. Name `alert`, amount `5` (USD), enter your email, click **Create budget**.

### 1.3 Choose the region

Top right, click the region name (maybe "N. Virginia") and select **Asia Pacific (Mumbai) ap-south-1**. Check this every time you open the console; the wrong region will show an empty EC2 list.

---

## Part 2: Create the server (EC2)

### 2.1 Create a key pair (your server login file)

1. Search bar: **EC2** > open it. Confirm region is Mumbai.
2. Left menu > **Network & Security** > **Key Pairs** > **Create key pair**.
3. Name: `aurumdesk-key`. Type **RSA**. Format **.pem**. Click **Create key pair**.
4. A file `aurumdesk-key.pem` downloads. Move it to a safe folder, for example `C:\aws\aurumdesk-key.pem`. You cannot download it again. Never share or upload it.

### 2.2 Create the firewall (security group)

1. EC2 left menu > **Network & Security** > **Security Groups** > **Create security group**.
2. Name `aurumdesk-sg`, description `AurumDesk web and ssh`. VPC: leave the default.
3. **Inbound rules** > **Add rule** three times:

| Type | Port | Source |
|---|---|---|
| SSH | 22 | **My IP** (choose it from the dropdown) |
| HTTP | 80 | Anywhere-IPv4 (0.0.0.0/0) |
| HTTPS | 443 | Anywhere-IPv4 (0.0.0.0/0) |

4. Leave **Outbound** as is. Click **Create security group**.

> If your home IP changes later and SSH stops working, edit the SSH rule and choose My IP again.

### 2.3 Launch the instance

1. EC2 left menu > **Instances** > **Launch instances**.
2. **Name:** `aurumdesk`.
3. **Application and OS Images:** choose **Amazon Linux**; select **Amazon Linux 2023 AMI** (free tier eligible label).
4. **Instance type:** open the dropdown and pick **t3.small**. Check it says free tier eligible. If it does not, pick another type from the free-eligible list shown in your console (t3.micro is too small for building the app).
5. **Key pair:** select `aurumdesk-key`.
6. **Network settings** > **Edit**:
   - Auto-assign public IP: **Enable**
   - Firewall: **Select existing security group** > `aurumdesk-sg`
7. **Configure storage:** change **8** to **20** GiB, type **gp3**.
8. Leave the rest as default. Click **Launch instance**.
9. Click the instance ID in the green banner (or EC2 > Instances). Wait until **Instance state = Running** and **Status check = 2/2 checks passed** (2 to 3 minutes).

### 2.4 Give the server a permanent address (Elastic IP)

Without this, the IP changes whenever the server restarts.

1. EC2 left menu > **Network & Security** > **Elastic IPs** > **Allocate Elastic IP address**.
2. Leave defaults, click **Allocate**.
3. Select the new IP > **Actions** > **Associate Elastic IP address**.
4. Resource type **Instance**, pick `aurumdesk`, click **Associate**.
5. Write the IP in your notepad (example used below: `13.233.1.2`).

> Cost warning: an Elastic IP that is **not** attached to a running instance is billed. If you stop using the server, release it (Part 11).

---

## Part 3: Give the site a name

HTTPS needs a name, not a bare IP.

### Option A: your own domain (best)

1. At your domain registrar's DNS page, add an **A record**:
   - Name/host: `loans` (gives `loans.yourdomain.com`)
   - Value: your Elastic IP
   - TTL: 300
2. Your site name is then `loans.yourdomain.com`.

### Option B: free test name with sslip.io

Replace the dots of the IP with dashes and add `.sslip.io`.
IP `13.233.1.2` gives the name `13-233-1-2.sslip.io`. No setup is needed.

### Check the name works

On your PC open PowerShell and run (use your name):

```
nslookup 13-233-1-2.sslip.io
```

The answer must show your Elastic IP. For your own domain it can take up to an hour. Do not continue to Part 7 until it is correct.

---

## Part 4: Check the bundle on your PC

1. Open PowerShell in the project folder: `c:\Users\Yuvika Agarwal\Downloads\aurumdesk-postgres\aurumdesk`.
2. Build the upload bundle:

```
powershell -NoProfile -ExecutionPolicy Bypass -File aws/make-bundle.ps1
```

3. You should see `Created ...\dist\aurumdesk-aws.zip` followed by a list including `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `server.js`, `public/index.html`, `aws/setup-server.sh`. The zip must **not** contain `.env`.

---

## Part 5: Connect to the server from Windows

### 5.1 Fix the key file permissions (Windows will refuse a too-open key)

In PowerShell (adjust the path):

```
$key = "C:\aws\aurumdesk-key.pem"
icacls $key /inheritance:r
icacls $key /grant:r "$($env:USERNAME):(R)"
```

### 5.2 Test the connection

```
ssh -i C:\aws\aurumdesk-key.pem ec2-user@13.233.1.2
```

- First time it asks `Are you sure you want to continue connecting?` Type `yes`.
- Success looks like a prompt `[ec2-user@ip-... ~]$`.
- If it hangs: the security group SSH rule does not match your current IP (Part 2.2), or the instance is not running.
- If you see "Permissions ... too open": repeat 5.1.
- If `ssh` is not recognised: Windows Settings > Apps > Optional features > add **OpenSSH Client**.

Type `exit` to come back to your PC.

### 5.3 Upload the bundle

From your PC (project folder):

```
scp -i C:\aws\aurumdesk-key.pem dist\aurumdesk-aws.zip ec2-user@13.233.1.2:~
```

You should see a progress line ending at 100%.

---

## Part 6: Prepare the server

Connect again:

```
ssh -i C:\aws\aurumdesk-key.pem ec2-user@13.233.1.2
```

On the server, run these one at a time:

```
sudo dnf install -y unzip
mkdir -p aurumdesk
cd aurumdesk
unzip -o ../aurumdesk-aws.zip
ls -a
```

`ls -a` must show `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `.env.production.example`, `server.js`, `public`, `aws`.

Now run the setup script with your site name:

```
bash aws/setup-server.sh 13-233-1-2.sslip.io
```

It takes 1 to 3 minutes. At the end it prints **Done**. It has installed Docker, added swap memory, and created two files:
- `.env` (database password and site name for docker compose)
- `.env.production` (app settings, with random session secret and admin password)

---

## Part 7: Enter your keys

Still on the server:

```
nano .env.production
```

Use the arrow keys to move. Fill in these lines (no spaces around `=`, no quotes except where shown):

```
SESSION_SECRET=            (already filled by the script)
ADMIN_PASSWORD=            (already filled; copy it into your notepad now)
PUBLIC_URL=https://13-233-1-2.sslip.io      (check it matches your site name exactly)

SMS_PROVIDER=twilio-verify
TWILIO_SID=ACxxxxxxxx
TWILIO_TOKEN=your_new_auth_token
TWILIO_VERIFY_SID=VAxxxxxxxx

EMAIL_PROVIDER=smtp
MAIL_FROM="AurumDesk <yourgmail@gmail.com>"
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=yourgmail@gmail.com
SMTP_PASS=your16characterapppassword

GEMINI_API_KEY=your_key
```

Save and exit nano: press **Ctrl+O**, **Enter**, then **Ctrl+X**.

Check the file for mistakes (this hides secret values):

```
sed 's/=.*/=.../' .env.production
```

---

## Part 8: Start the application

1. Log out and back in so the Docker permission applies:

```
exit
```

```
ssh -i C:\aws\aurumdesk-key.pem ec2-user@13.233.1.2
cd aurumdesk
```

2. Build and start:

```
docker compose up -d --build
```

The first run downloads images and builds; allow 3 to 8 minutes.

3. Check that all three are running:

```
docker compose ps
```

You want `app`, `db` and `caddy` with status **Up** (db shows **healthy**).

4. Watch the app log:

```
docker compose logs --tail 30 app
```

You want a line like `AurumDesk running on http://localhost:3000`. Press nothing more; the command ends by itself.

5. Check Caddy got the certificate:

```
docker compose logs --tail 30 caddy
```

Look for `certificate obtained successfully`. If you see errors about challenges, the name does not point to your IP yet, or ports 80/443 are closed (see Troubleshooting).

---

## Part 9: Test the website

1. In your browser open `https://13-233-1-2.sslip.io/health`. It should show a healthy answer (HTTP 200) and a padlock.
2. Open `https://13-233-1-2.sslip.io`. The home page appears.
3. Click **Staff login**, use ID `ADM-0001` and the `ADMIN_PASSWORD` from your notepad.
4. In the admin area create the staff accounts you need (KYC, Appraiser, Loan manager, Disbursal) with strong passwords.
5. Customer test: apply as a customer using a phone number you verified in Twilio. A Twilio **trial** account only sends SMS to numbers verified in its console (Twilio Console > Phone Numbers > Verified Caller IDs).
6. Upload test photos of gold: each ornament needs at least one photo before you can continue.

---

## Part 10: Backups, updates, daily care

### 10.1 Nightly backup

On the server:

```
chmod +x aws/backup.sh
bash aws/backup.sh
ls backups
```

A file `aurum-YYYY-MM-DD.sql.gz` should appear. Then schedule it:

```
crontab -e
```

Press `i`, paste this line, press `Esc`, type `:wq`, press Enter:

```
0 2 * * * cd ~/aurumdesk && bash aws/backup.sh
```

If `crontab` is missing: `sudo dnf install -y cronie && sudo systemctl enable --now crond`.

Copy backups to your PC regularly (from PowerShell on your PC):

```
scp -i C:\aws\aurumdesk-key.pem -r ec2-user@13.233.1.2:~/aurumdesk/backups C:\aws\backups
```

### 10.2 Restoring a backup

```
gunzip -c backups/aurum-2026-12-06.sql.gz | docker compose exec -T db psql -U aurum aurumdesk
```

### 10.3 Updating the app later

1. On your PC rebuild the zip (Part 4) and upload it (Part 5.3).
2. On the server:

```
cd ~/aurumdesk
unzip -o ../aurumdesk-aws.zip
docker compose up -d --build
```

Your `.env` and `.env.production` are not in the zip, so they are kept.

### 10.4 Useful commands

| Task | Command |
|---|---|
| Live app log | `docker compose logs -f app` (Ctrl+C to stop) |
| Restart the app | `docker compose restart app` |
| Stop everything | `docker compose down` (data is kept) |
| Disk space | `df -h` |
| Memory | `free -h` |

### 10.5 Weekly habits

- Billing > Credits: check remaining credit.
- Check `df -h` stays below 80 percent.
- Install updates now and then: `sudo dnf update -y` then `sudo reboot`. After reboot the containers start by themselves.

---

## Part 11: Shutting it all down (stop the spending)

Do these in order in the Mumbai region:

1. EC2 > **Instances** > select `aurumdesk` > **Instance state** > **Terminate instance**. (Copy `backups/` first if you need the data.)
2. EC2 > **Elastic IPs** > select the IP > **Actions** > **Release Elastic IP addresses**.
3. EC2 > **Volumes**: delete any volume left in state **available**.
4. EC2 > **Snapshots**: delete any you created.
5. Billing > **Bills**: confirm no active charges next day.

---

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `ssh` times out | Security group SSH source is not your current IP: edit the rule, choose **My IP**. |
| `Permissions are too open` | Repeat Part 5.1. |
| Browser: connection refused/timeout on the site | Ports 80/443 not open in `aurumdesk-sg`, or instance not running. |
| Browser: certificate warning | Caddy has not got a certificate: name does not point to the Elastic IP (`nslookup`), or `SITE_ADDRESS` in `.env` is wrong. After fixing: `docker compose restart caddy`. |
| `docker: permission denied` | You did not log out and in after setup (Part 8 step 1). |
| Build stops with "Killed" | Out of memory: check instance type is t3.small and `free -h` shows swap. |
| App exits at start | `docker compose logs app`. Messages starting `FATAL` say what is missing, for example `SESSION_SECRET` too short or `PUBLIC_URL` not https. |
| Email verification links do not work | `PUBLIC_URL` must be exactly the https site address, no trailing slash; restart the app. |
| No SMS arrives | Twilio trial: the number must be verified in Twilio. Check Twilio Console > Monitor > Logs. |
| Photo upload fails | Photos are large: the proxy limit is 40 MB per request; try smaller photos. |
| `unzip: command not found` | `sudo dnf install -y unzip`. |

---

## Security reminders

- The `.pem` key, `.env` and `.env.production` are secrets. Never email, commit or upload them.
- Keep SSH limited to your own IP.
- Rotate the Twilio token, Gmail app password and Gemini key that were used during local testing.
- This setup is for demo and testing: one server, one disk, simulated KYC/bank/payout, photos in the database. Moving to real customers needs a stronger layout (see `docs/DEPLOY-AWS.md`), legal review and real integrations.
