# Deploying AurumDesk Finance on AWS

## Target setup

```
Customer / staff browser
        | HTTPS
Application Load Balancer  (certificate from AWS Certificate Manager)
        |
Elastic Beanstalk, Docker on Amazon Linux 2023  (exactly 1 instance)
        |  TLS, port 5432
Amazon RDS for PostgreSQL  (private, encrypted)

Outbound from the app: Twilio (SMS codes), SMTP or Amazon SES (email), Google Gemini (photo reading)
```

Region: **Asia Pacific (Mumbai), ap-south-1**, so customer data stays in India.

AWS App Runner is not used because it closed to new customers on 30 April 2026. Amazon ECS Express Mode can run the same `Dockerfile` if you prefer containers on ECS.

**Keep one instance.** Request rate limits are held in the server's memory.

## Files

```
aurumdesk/
  server.js              backend                      (deployed)
  schema.sql             database tables              (deployed)
  public/index.html      the whole website            (deployed)
  package.json           dependencies                 (deployed)
  package-lock.json                                   (deployed)
  Dockerfile             how AWS builds the app       (deployed)
  .dockerignore                                       (deployed)
  .platform/nginx/conf.d/uploads.conf  allows photo uploads  (deployed)
  aws/make-bundle.ps1    builds the upload zip
  dist/aurumdesk-aws.zip the file you upload
  docs/                  this guide and the data model
  test/                  security test
  .env                   local secrets - never upload
  start.ps1, render.yaml, README.md   local run and other hosting
```

## Before you start

1. An AWS account with billing alerts turned on. The load balancer, instance and database are all chargeable.
2. A domain name you control. HTTPS is required: the server refuses to send email without it.
3. **New secrets.** Replace the Twilio token, email app password and Gemini key that have been used on your computer.
4. Paid accounts for real customers: a Twilio trial only texts verified numbers.

## Step 1. Build the upload file

In PowerShell, in the project folder:

```powershell
powershell -ExecutionPolicy Bypass -File aws\make-bundle.ps1
```

This creates `dist\aurumdesk-aws.zip`.

## Step 2. Security groups (EC2 console, Security groups, default VPC)

1. Create `aurum-app` with no inbound rules.
2. Create `aurum-db` with one inbound rule: PostgreSQL (5432), source = `aurum-app`.

## Step 3. Database (RDS console, Create database)

| Setting | Value |
|---|---|
| Engine | PostgreSQL, latest version offered |
| DB identifier | `aurumdesk-db` |
| Initial database name (under Additional configuration) | `aurumdesk` |
| Master username | `aurum` |
| Password | long, letters and digits only (so it needs no encoding in the address) |
| Public access | **No** |
| Security group | `aurum-db` |
| Encryption | on |
| Automated backups | 7 days or more |
| Deletion protection | on |

When it is ready, copy the **endpoint**.

## Step 4. Certificate (Certificate Manager, region ap-south-1)

Request a public certificate for your address, for example `loans.example.com`, choose DNS validation, add the record it shows at your DNS provider, and wait for **Issued**.

## Step 5. Application (Elastic Beanstalk console, Create application)

1. Environment tier: **Web server**. Platform: **Docker**, on 64-bit Amazon Linux 2023.
2. Application code: **Upload your code**, choose `dist\aurumdesk-aws.zip`.
3. Preset: **Custom configuration**.
4. Let the console create the service role and the EC2 instance profile if you have none.
5. Networking: default VPC, public IP for instances on.
6. Instances: add the security group `aurum-app`.
7. Capacity: **Load balanced**, minimum 1, maximum 1.
8. Load balancer: Application Load Balancer. Add a listener on **443, HTTPS**, with your certificate.
9. Default process: health check path `/health`.
10. Logs: turn on streaming to CloudWatch.
11. Environment properties: add the table below, then create the environment.

### Environment properties

| Name | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | `postgres://aurum:PASSWORD@ENDPOINT:5432/aurumdesk?sslmode=verify-full` |
| `SESSION_SECRET` | 32 or more random characters; set once and keep it |
| `ADMIN_PASSWORD` | 10 or more characters, for the first start |
| `PUBLIC_URL` | `https://loans.example.com` |
| `PROXY_HOPS` | `2` |
| `SMS_PROVIDER` | `twilio-verify` |
| `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_VERIFY_SID` | from Twilio |
| `EMAIL_PROVIDER` | `smtp` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | your mail service. Amazon SES in Mumbai: host `email-smtp.ap-south-1.amazonaws.com`, port `465`, SES SMTP credentials, verified domain, production access |
| `GEMINI_API_KEY` | for reading ID photos and bills |

Never set `ALLOW_DEV_OTP` or `DEMO_SEED` here. For secrets you can use AWS Secrets Manager references in place of typed values.

## Step 6. Point your domain

At your DNS provider, create a CNAME from `loans.example.com` to the environment's domain (in Route 53, an Alias record). Then, in the EC2 console under Load balancers, change the port 80 listener to **redirect to HTTPS 443**, and check it again after changing environment settings.

## Step 7. First start

1. Open `https://loans.example.com/health`. It should answer without an error.
2. Staff login: `ADM-0001` with your `ADMIN_PASSWORD`. Then remove `ADMIN_PASSWORD` from the environment properties.
3. Create the KYC and appraiser accounts, and check the LTV settings.
4. Run one full application with your own phone and email: OTP, upload, KYC, appraisal, sanction (PDF arrives), signature, countersign, disbursal.
5. Check client addresses: in the `audit` table the `ip` of your login should be your own public address. If it is a private address (10.x or 172.x), adjust `PROXY_HOPS`.

## Updating later

Rebuild the zip (step 1), then Elastic Beanstalk, your environment, **Upload and deploy**. Take an RDS snapshot first. With one instance, expect a short interruption.

## If something fails

| Symptom | Check |
|---|---|
| Environment is red after deploy | Logs, Request logs. A line starting `FATAL:` names the missing setting |
| Database timeout | `aurum-db` allows 5432 from `aurum-app`, and the instance has `aurum-app` |
| Certificate error from the database | `DATABASE_URL` ends with `?sslmode=verify-full` and uses the RDS endpoint name |
| Photo upload fails with 413 | `.platform` folder is inside the zip |
| Health check fails | Path is `/health` |
| Login does not stay | Use the HTTPS address, matching `PUBLIC_URL` |

## Not ready for real lending yet

Hosting it does not make these real: KYC verification against government sources, bank account linking and payout, and legal and regulatory review (the pages still say it is a fictional demo brand). Add a second login factor for staff, and consider moving photos to a private, encrypted S3 bucket.
