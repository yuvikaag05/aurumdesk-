# AurumDesk Finance: Gold Loan portal (PostgreSQL + Node backend + web frontend)

| Part | What it is | File |
|---|---|---|
| Frontend | The customer and staff web pages | `public/index.html` |
| Backend | Logins, access rules, OTP, API | `server.js` |
| Database | PostgreSQL tables | `schema.sql` (created automatically on first start) |

## What is built in
- Server-side **logins**: customers (mobile OTP + 4-digit PIN), staff (employee ID + password, 8+ characters)
- Passwords and PINs stored with **scrypt hashes**; accounts lock after 5 wrong tries
- **Access rules on the server**: a customer sees only their own data; KYC, appraiser and admin roles can change only their own parts of a loan; every denied attempt is logged
- ID numbers checked for duplicates using **keyed hashes**, and stored masked (last 4 digits only) in the customer record
- **Audit log** table (logins, failed logins, every application change, staff changes)
- OTP stored hashed, expires in 5 minutes, 30-second resend gap, rate-limited. SMS via **Twilio Verify** (recommended; Twilio generates and checks the code, we track status/attempts in the `sms_verifs` table), plain Twilio, or MSG91
- Email verification by **single-use link** (30-minute expiry, token stored hashed, 30-second resend gap). Email via Resend or any SMTP server (Gmail, Outlook, Zoho)
- **Aadhaar / PAN photo reading**: the browser sends the photo to the backend, which calls the Gemini (or Claude) API with the key kept on the server. Aadhaar numbers are checked with the Verhoeff checksum; photos are never stored by the server
- Security headers, HttpOnly + SameSite cookies, cross-site request blocking
- Tested with 38 automatic security checks (`test/security-test.js`) plus full loan flows

## Still NOT included (see the list at the end before real customers)

---
# PART A. Run it on your own computer

## A1. Install the tools (once)
1. **Node.js 22 or newer**: https://nodejs.org (LTS). Check: open a new terminal and run `node -v`.
2. **PostgreSQL 16**: https://www.postgresql.org/download/windows/ and run the installer.
   - It asks for a password for the user `postgres`. Choose one and **write it down**.
   - Keep the port `5432`. Keep pgAdmin ticked.
3. **VS Code** (you have it).

## A2. Create the database
1. Open **pgAdmin** from the Start menu and enter your password.
2. Right-click **Databases → Create → Database**. Name it `aurumdesk`. Save.

## A3. Install and start
In the VS Code terminal, inside this folder (the one with `server.js`):
```
npm install
```
Then set the settings for this terminal window (PowerShell). Replace `YOURPASSWORD`:
```
$env:DATABASE_URL="postgres://postgres:YOURPASSWORD@localhost:5432/aurumdesk"
$env:ADMIN_PASSWORD="ChooseAStrongPassword1"
$env:ALLOW_DEV_OTP="1"
npm start
```
(In Command Prompt use `set NAME=value` instead of `$env:NAME="value"`.)

You should see `First admin created: ADM-0001` and `AurumDesk running on http://localhost:3000`.
`ALLOW_DEV_OTP=1` shows the OTP on screen as "Demo OTP" so you can test without an SMS service.

## A4. Use it
- Open http://localhost:3000
- **Staff login** link (top menu): ID `ADM-0001`, password = your `ADMIN_PASSWORD`.
- In **Staff & access**, create staff accounts for your KYC officer and appraiser, each with their own 8+ character password.
- Customers apply from the home page.
- A customer and a staff member cannot both be signed in in the **same browser** at the same time. Use two browsers (or a private window) to test both.

## A5. Optional: load demo staff for testing
`$env:DEMO_SEED="1"` before `npm start` on an **empty** database creates `KYC-0142 / 1111`, `APR-0217 / 2222`, `ADM-0001 / 9999`. Never do this on a real server (the server refuses when `NODE_ENV=production`).

---
# PART B. Put it online (free): Render + Neon

Render runs the website. Neon holds the PostgreSQL database. Both have free plans; check their current limits before relying on them. On Render's free plan the site sleeps after 15 minutes of no visits and takes about a minute to wake up. That is fine for testing. The data is safe because it lives in Neon, not on Render.

## B1. Create the database on Neon
1. Go to https://neon.tech and sign up (no card needed).
2. Create a project: name `aurumdesk`, choose the **Singapore** region (closest to India).
3. On the project page, click **Connect**, and copy the **connection string**. It looks like `postgresql://user:password@ep-xxxx.aws.neon.tech/neondb?sslmode=require`. Keep it private.

## B2. Put the code on GitHub
1. Create a free account at https://github.com. Click **+ → New repository**, name `aurumdesk`, choose **Private**, leave everything else empty, click **Create**.
2. Install Git from https://git-scm.com/download/win. Then close and reopen VS Code.
3. In the VS Code terminal in this folder run, one at a time (use your own name, email and GitHub username):
```
git init
git config user.name "Your Name"
git config user.email "you@example.com"
git add .
git commit -m "first version"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/aurumdesk.git
git push -u origin main
```
Sign in through the browser window when it asks. `.env` and `node_modules` are not uploaded (the `.gitignore` file leaves them out).

## B3. Create the website on Render
1. Go to https://render.com and sign up with GitHub.
2. Click **New + → Web Service**, choose your `aurumdesk` repository.
3. Fill in:
   - **Region:** Singapore
   - **Runtime / Language:** Node
   - **Build Command:** `npm install --omit=dev`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
4. Under **Environment Variables** add:

| Key | Value |
|---|---|
| `NODE_VERSION` | `22` |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | the Neon connection string from B1 |
| `SESSION_SECRET` | type 30+ random letters and numbers |
| `ADMIN_PASSWORD` | a strong password, 10+ characters (this is your first admin's password) |
| `PUBLIC_URL` | your site address, for example `https://your-site.onrender.com` |
| `SMS_PROVIDER` and its keys | see B5. Without it customers cannot receive login codes |

Do not set `ALLOW_DEV_OTP` here: it shows login codes to anyone, so the server refuses to start with it in production.

5. Click **Create Web Service**. Wait for the build (a few minutes).
6. Open the `https://....onrender.com` link. Test:
   - Staff login `ADM-0001` with your `ADMIN_PASSWORD`.
   - Create a staff account in **Staff & access**.
   - Apply as a customer in a private window and follow the loan through.
7. Health check: `https://your-site.onrender.com/health` should show `{"ok":true}`.

## B4. Update the site later
```
git add .
git commit -m "what changed"
git push
```
Render redeploys by itself.

## B5. Real SMS and email
Add these in Render **Environment**:
- **SMS (Twilio Verify, simplest):** `SMS_PROVIDER=twilio-verify`, `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_VERIFY_SID` (a Twilio trial account only reaches numbers you have verified in Twilio)
- **SMS (India):** `SMS_PROVIDER=msg91`, `MSG91_AUTHKEY`, `MSG91_TEMPLATE_ID` (your sender name and OTP template must be DLT-registered first)
- **SMS (Twilio):** `SMS_PROVIDER=twilio`, `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM`
- **Email:** `EMAIL_PROVIDER=resend`, `RESEND_KEY`, `MAIL_FROM` (verify your domain in Resend first)

## B6. Your own domain
Render → your service → **Settings → Custom Domains → Add**. Add the DNS record it shows at your domain seller. HTTPS is automatic.

## B7. Backups
Neon's free plan keeps a short history for restoring. Also export your data regularly: in Neon use **Connect** to get the connection string, then run
`pg_dump "YOUR_CONNECTION_STRING" > backup.sql` (needs the PostgreSQL tools from A1).

---
# What is still missing before real customers and real money

These are honest gaps. Do not take real customer data until the first group is done.

**Must do**
1. **Second factor for staff** (authenticator app or SMS code). Right now staff use a password only.
2. **Real identity checks.** Aadhaar, PAN, GST and bank-account checks are still simulated. Use licensed providers (for example Digio, Signzy, Karza, Setu). ID **photos and full Aadhaar/PAN numbers are still saved inside the loan record**. Real KYC must not keep the full Aadhaar number.
3. **Email and ID-verification OTP screens** still show demo codes. Only the mobile OTP at registration and login uses the real server flow. (The server already has `/api/otp/send` and `/api/otp/verify` with `channel: "email"` ready.)
4. **Photo storage**: move photos from the database into private file storage (for example AWS S3 in Mumbai) and keep only the file link in the database.
5. **Bank payout and bank linking** are simulated (FinLink screens, "disbursed" is just a status). Connect a real payout API and an RBI-licensed Account Aggregator, and require a bank reference number before marking a loan disbursed.
6. **Legal**: RBI/NBFC registration, digital-lending rules, privacy policy and consent records, a lawyer-reviewed loan agreement. The sanction letter text is a sample.
7. **Paid database with automatic backups** and a tested restore, and an always-on server (the free tiers sleep and have no guarantees).

**Good to do**
- Move customer PIN login to OTP-only login, or use longer PINs.
- Add alerts (UptimeRobot, Sentry) and a third-party security review.
- Passwords are shown to admins only when they are set, never stored in readable form; remember to tell each new staff member to keep theirs private.

## Run the automatic security checks
With the server running on an **empty** database with `DEMO_SEED=1`, `ALLOW_DEV_OTP=1` and `ID_CHECKS=off` on port 3100 (this changes the database, so never run it against real data):
```
node test/security-test.js
```
