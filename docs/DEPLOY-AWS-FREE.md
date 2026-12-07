# Deploying AurumDesk on the AWS free plan (one server)

Written for: the person who will put this demo online for testing. Estimated time: 60–90 minutes.

## What you get

```
Browser --HTTPS--> EC2 server (Mumbai)
                     |- Caddy      (certificate + HTTPS, ports 80/443)
                     |- app        (this project's Dockerfile)
                     |- PostgreSQL (Docker volume on the server's disk)
```

One small server is used on purpose: load balancers and managed databases use up free credits faster. This is a **test/demo setup**, not production (see the end).

## About the free plan (check these in your own account; AWS changes them)

- New AWS accounts get a **Free plan** with up to **$200 in credits** ($100 on sign-up, up to $100 more for trying services). It ends at the earlier of **6 months** or when credits run out, and the account then needs upgrading to keep running.
- Only **new** AWS customers qualify. For accounts created after 15 July 2025 the free-eligible EC2 types are t3.micro, t3.small, t4g.micro, t4g.small, c7i-flex.large and m7i-flex.large. **Use t3.small** (2 GB memory); t3.micro (1 GB) is too tight for building the image.
- Look in **Billing and Cost Management > Credits** for your exact expiry date, and create a **budget alert** (Billing > Budgets) at a low amount such as $5.
- Sources: aws.amazon.com/blogs/aws/aws-free-tier-update-new-customers-can-get-started-and-explore-aws-with-up-to-200-in-credits and docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-free-tier-usage.html

## Step 1: Create the account and secure it

1. Sign up at aws.amazon.com and choose the **Free plan**.
2. Turn on **MFA** for the root user. Do not use root for daily work: create an IAM user or use IAM Identity Center for yourself.
3. Set the region (top right) to **Asia Pacific (Mumbai) ap-south-1**.

## Step 2: Launch the server

EC2 > **Launch instance**

- Name: `aurumdesk`
- Image: **Amazon Linux 2023**
- Type: **t3.small** (marked free tier eligible)
- Key pair: create one (`.pem`), keep it safe
- Network: allow **SSH (22) from My IP only**, **HTTP (80)** and **HTTPS (443)** from anywhere
- Storage: **20 GB gp3**
- Launch. Then EC2 > **Elastic IPs** > Allocate > Associate with the instance. (An Elastic IP that is not attached costs money, so release it when you delete the server.)

## Step 3: A name for HTTPS

Browsers and the Secure cookie need HTTPS, so the site needs a name.

- Best: a domain you own. Add an **A record** pointing to the Elastic IP.
- No domain: use the free `sslip.io` trick. For IP `13.233.1.2` the name is `13-233-1-2.sslip.io`. It works for testing.

Wait a few minutes, and check the name resolves before Step 6 (Caddy cannot get a certificate otherwise).

## Step 4: Build the bundle on your PC

In PowerShell in the project folder:

```
powershell -NoProfile -ExecutionPolicy Bypass -File aws/make-bundle.ps1
```

This creates `dist\aurumdesk-aws.zip` (no `.env`, no tests).

## Step 5: Copy it to the server and set up

From your PC (replace the key path and IP):

```
scp -i C:\path\key.pem dist\aurumdesk-aws.zip ec2-user@13.233.1.2:~
ssh -i C:\path\key.pem ec2-user@13.233.1.2
```

On the server:

```
mkdir aurumdesk && cd aurumdesk
unzip -o ../aurumdesk-aws.zip   # if unzip is missing: sudo dnf install -y unzip
bash aws/setup-server.sh 13-233-1-2.sslip.io    # use your own name
```

The script installs Docker, adds swap, and creates `.env` (database password, site name) and `.env.production` (random session secret and admin password, PUBLIC_URL).

## Step 6: Add your keys and start

```
nano .env.production
```

Fill in: Twilio (`TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_VERIFY_SID`), email (`SMTP_USER`, `SMTP_PASS` = Gmail app password, `MAIL_FROM`), `GEMINI_API_KEY`. Note the generated `ADMIN_PASSWORD`. Use **new** keys, not the old ones used in local testing (rotate those).

Log out and back in (so Docker permissions apply), then:

```
cd aurumdesk
docker compose up -d --build
docker compose ps
docker compose logs -f app     # Ctrl+C to leave
```

The first build takes a few minutes. Open `https://your-name` and check `https://your-name/health`.

## Step 7: First sign-in

Staff sign in with `ADM-0001` and the `ADMIN_PASSWORD` from `.env.production`. Create staff accounts in the admin area and change anything default.

Twilio **trial** accounts can only text numbers you verified in Twilio. Email links need `PUBLIC_URL` to be exactly the https address.

## Running it

| Task | Command (in `~/aurumdesk`) |
|---|---|
| Logs | `docker compose logs -f app` |
| Restart | `docker compose restart app` |
| Update after a new bundle | unzip over the folder, then `docker compose up -d --build` |
| Database backup | `bash aws/backup.sh` (daily: `crontab -e` and add `0 2 * * * cd ~/aurumdesk && bash aws/backup.sh`) |
| Restore | `gunzip -c backups/aurum-DATE.sql.gz \| docker compose exec -T db psql -U aurum aurumdesk` |

Copy `backups/` off the server now and then (`scp`). The data lives on the server's disk only.

## Cost control and shutting down

- Watch **Billing > Credits** weekly; keep the budget alert.
- To stop spending: EC2 > terminate the instance, **release the Elastic IP**, delete leftover volumes and snapshots. Stopping an instance alone still bills for the disk and the IP.
- Before the free plan ends, either upgrade deliberately or delete everything.

## Not production-ready yet

Single server and single disk (no failover), photos stored in the database, simulated KYC/bank/payout, Twilio trial limits, no second factor for staff, and the app states it is a fictional demo. See `docs/DEPLOY-AWS.md` (Elastic Beanstalk + RDS) for the sturdier layout once you are ready to pay.
