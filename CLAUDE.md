# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

AurumDesk Finance is a gold-loan portal: a single-file Node backend, a single-file vanilla-JS frontend, and PostgreSQL. `README.md` is a long beginner-oriented setup/deploy guide (local Windows setup, Render + Neon deploy, a list of what is still simulated); read it for deployment and env-var details rather than duplicating them here.

## Commands

- Install: `npm install` (deps are only `pg` and `nodemailer`; Node >= 22 required)
- Run: `npm start` (= `node server.js`, default port 3000). Requires `DATABASE_URL`; the schema in `schema.sql` is applied automatically on start.
- `start.ps1` is the local launcher (kills port 3000, loads `NAME=value` lines from the gitignored `.env` into the process env, runs `npm start`). All env vars are listed in `.env.example`.
- Local dev without real SMS: set `ALLOW_DEV_OTP=1` (OTP is returned in the API response as `dev`). `DEMO_SEED=1` on an empty DB creates demo staff (`KYC-0142/1111`, `APR-0217/2222`, `ADM-0001/9999`); refused when `NODE_ENV=production`.
- There is no lint or build step, and no test runner.
- Tests: `node test/security-test.js` is an integration script (not a framework). It hits a **running** server at `http://localhost:3100`, which must be on an **empty** DB started with `DEMO_SEED=1 ALLOW_DEV_OTP=1 ID_CHECKS=off PORT=3100`. It mutates the DB, so never point it at real data. It prints PASS/FAIL lines. There is no single-test option; edit or comment out checks in the file.
- `test/pgshim.js` is a test-only replacement for `pg` that shells out to `psql`. Use it via `PG_DRIVER=./test/pgshim.js` when `npm install pg` is not possible (`server.js` loads `process.env.PG_DRIVER || 'pg'`).

## Architecture

Three files do nearly everything: `server.js` (~465 lines, dense, no framework, raw `http`), `public/index.html` (~2450 lines, the whole SPA with inline CSS/JS), and `schema.sql`.

**Generic document store, not per-entity tables.** Application data (customers' profiles, loan applications, drafts, roles, staff list) lives in one `docs(k, id, j, u, owner, status)` table, where `k` is a namespace such as `aurum_apps`, `aurum_cust`, `aurum_drafts`, `aurum_roles` or `aurum_staff`, and `j` is the JSON text. `u` comes from the `docs_clock` sequence and drives incremental sync. The frontend talks to it through a localStorage-like API: `GET /api/sync?since=<u>` and `POST /api/kv/<key>` with `{set:{id:doc}, del:[ids]}`. `owner` and `status` columns are filled in by the server for access-controlled queries. Only keys in `WRITE_KEYS` are client-writable; `aurum_staff` is server-generated (`refreshStaffDoc`) from the `staff` table.

**Authorization lives in `appPolicy()` in `server.js`.** Every write to `aurum_apps` is diffed against the stored document, and the policy decides per field and per status transition who may change what:
- Customers: only their own application (matched by mobile), only allowed transitions (e.g. `docs_requested -> submitted`, `sanctioned -> accepted`, withdraw), and never `kyc`, `appr`, `disb` and similar.
- Staff: permissions are derived from the roles/tabs they hold (`kyc`, `appr`, `sanc`, `disb`, `staff`, `cust`); admin gets everything. Denials are audited.
- When adding a field or a status to the loan record, update `appPolicy` and the matching checks in `test/security-test.js`, or the field becomes uneditable or, worse, freely editable.

**Branch scope and KYC assignment.** `staff.branch` empty means all branches; there are three built-in roles (Admin, KYC Officer, Appraiser); only an `admin` without a branch sees the all-branches KYC dashboard and assigns officers ("head office" in code comments), and a role whose only tab is `kyc` shares one list of applications (its branch, or all branches), except those assigned to another officer; assigning is optional. Only head office creates or changes admin accounts. `scopeOf`/`appVisible`/`branchPolicy` in `server.js` enforce this in sync, writes, deletes, customer changes, `/api/appcheck` and `/api/app/letter`; any new staff endpoint that touches an application must check it too. `assignedTo` is set only by `POST /api/staff/assign`. The trigger `docs_scope` fills `docs.branch`/`assignee`. The page mirrors the rules in `myTabs`, but only the server is trusted.

**Auth model.** Customers log in with mobile OTP plus a 4-digit PIN (`customers` table); staff log in with an ID such as `KYC-0142` and a password (`staff` table). Both use scrypt hashes, a lockout after 5 failed tries, and server-side sessions in the `sessions` table (HttpOnly cookie, the token stored hashed). Mutating requests are rejected if `Origin` host differs from `Host`. An in-memory rate limiter `limited(key, max, windowMs)` guards the API. A browser can hold only one session (customer or staff) at a time.

**OTP and notification providers are env-switched.**
- SMS (`SMS_PROVIDER`): `twilio-verify` (Twilio holds the code; local state in `sms_verifs`), `twilio`, `msg91` or `none`. For the non-Verify providers the server generates the code and stores an HMAC in `otps`.
- Email (`EMAIL_PROVIDER`): `resend`, `smtp` (nodemailer) or `none`. Email verification uses single-use hashed links (`email_links`, `email_verified`).
- OCR: `POST /api/ocr` takes an ID photo from the browser and calls Gemini (or Claude if `ANTHROPIC_API_KEY`) with the key kept server-side. Results go through `cleanOcr`, including a Verhoeff checksum for Aadhaar. Photos are not stored by the server.

**Identity screening.** `POST /api/precheck` (`runChecks`) re-reads both ID photos server-side, requires an ID OTP (`id_otps`) and matching number, name and date of birth, and stores the result in `id_checks` keyed by a hash of those exact documents. A new customer application is rejected unless a passing row exists. The face comparison is advisory, shown only to KYC staff via `/api/appcheck`. Later document changes are not blocked; they show as "Not checked" to staff.

**Customer action notices.** `customerAction` (called on every `aurum_apps` write) opens the details-confirmation request when an application becomes `appraised`, and emails a link-verified address when the customer must confirm, decide or accept. Twilio Verify cannot send free-text SMS, so there is no SMS notice. A customer may change only `c.bank` after KYC, until the loan is signed.

**Application step order.** The wizard shows steps in ORDER=[1,2,4,3,5]: S.step 4 (identity) comes before 3 (gold). The numbers were kept so saved drafts still load. The loan manager sees a live draft of the sanction letter (draftLetter) and must tick it as checked before it is issued.

**Changing gold after submission.** Customers use `POST /api/app/gold` (`changeGold`), not the doc sync: until the loan is signed they may change gold items or the amount. New gold sends an appraised or sanctioned application back to `kyc_verified`; a new amount alone returns it to `appraised` for a fresh confirmation. The loan maths there (`maxLoan`, `FINE`, `RATE24`) duplicates the page's, so change both together. The appraiser can re-open an appraisal until sanction. On the page, `reviseAmount` moves the requested amount with the gold (same share of eligibility) in both the application form and the change window.

**Item photos.** Every gold item needs 1–4 photos, stored as `docs.ph[i]` aligned with `c.items` (older applications keep `docs.orn`). `photosOk` and `appPolicy` enforce this on submission and `changeGold` requires photos when gold changes. The page reads them through `ornAll`.

**Bill files.** Only `docs.bill` may hold PDF data URLs (1 MB each); render it through `thumb`/`zoom`, and the sanction letter skips PDFs. `/api/ocr` takes a PDF only for `kind: bill`.

**LTV.** The Branch Admin sets three lending percentages by loan size (staff tab "Loan settings (LTV)", `POST /api/staff/ltv`, stored as `docs` row `aurum_ltv`). They can only be lowered from the ceilings `LTV_MAX` (85/80/75). `/api/ping` and `/api/sync` deliver them to the page (`setLtv`).

**Hold and counter approval.** `hold` on an application blocks sanction; only staff with `appr` (or admin) change it. A customer's amount-only change after appraisal is saved as already confirmed and held for the appraiser. The appraiser may instead approve at the counter (`vfy.mode='counter'` with the customer's signature); that is the only way the `appr` tab may change `c.amount`.

**Sanction letter email.** The staff page draws the PDF and posts it to `/api/app/letter` (on sanction, on countersign, or by button); the server sends it only to the link-verified address.

**Menus.** A signed-in staff member can only reach `#staff` until signing out; a signed-in customer sees no staff login.

**Signing once.** `appPolicy` makes `sanc.accepted` final for everyone; only removing the sanction letter (sending the application back) clears it. Staff see it through `custSigCard`.

**Customer account page.** One column, and each detail appears once: `detailsCard` is the only list of details. It is hidden while the confirmation card is open, and its loan group is hidden while the sanction terms are shown for signing.

**ID privacy.** ID numbers are deduplicated across customers via keyed hashes in `idreg` and stored masked (`XXXXXXXX0123`) in the customer doc. The security test asserts this.

**Audit.** Logins, failures, application changes and staff changes go to the `audit` table via `audit()`.

**Styling.** One `<style>` block in `public/index.html`, built on the tokens in `:root`, grouped by screen area, with no `!important`. Motion lives in the `prefers-reduced-motion:no-preference` block. The header height is `--hdr-h`; sticky bars and section scroll margins depend on it. Phones hide the header icons, so anything added there also belongs in the drawer's `.drawer-more`.

**Hindi.** Text is translated in the DOM by exact English string (`HI_D`) or pattern (`HI_P`). `tx()` pins a `value` on `<option>`s that lack one, so the program keeps receiving English values.

**Production guards.** With `NODE_ENV=production` the server refuses `ALLOW_DEV_OTP=1`, and refuses to send email without a public https address (`PUBLIC_URL`, or `RENDER_EXTERNAL_URL`).

**Correcting customer details.** Staff with the `cust` tab can fix name or date of birth (`fixCustModal`) only before appraisal; a completed KYC check is reset.

Much of the KYC, bank-link and disbursement flow is simulated on the frontend; the README's "still missing" list is the source of truth for what is not real.

## Deployment

Cheapest AWS free-plan route (one EC2 server running `docker-compose.yml` with Caddy HTTPS): `docs/DEPLOY-AWS-FREE.md`. Production-style route (Elastic Beanstalk + RDS): `docs/DEPLOY-AWS.md` and the data model in `docs/DATA-MODEL.md`; update the latter when a stored field changes. `aws/make-bundle.ps1` builds `dist/aurumdesk-aws.zip`; a new runtime file must be added there and in the `Dockerfile`.

## Gotchas

- Local secrets live in `.env` (gitignored). They used to be hard-coded in `start.ps1` and should still be rotated. Never copy `.env` values elsewhere or commit the file.
- The project is a git repository with a private GitHub remote; the server updates with `git pull`.

## Server data

`docs/AWS-DATA.md` covers the deployed database. `aws/reset-staff.js` and `aws/seed-demo.js` (dummy records, flagged `demo:true`) are piped into the app container with `node -`, so they need no rebuild.
