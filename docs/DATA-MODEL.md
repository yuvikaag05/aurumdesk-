# AurumDesk Finance: data model

PostgreSQL. The schema is in [schema.sql](../schema.sql) and is applied automatically when the server starts.

## Idea

Business records (applications, customer profiles, drafts) are JSON documents in one table, `docs`.
Logins, sessions, one-time codes, identity checks and the audit trail are ordinary tables.
There are no foreign keys: records are linked by **mobile number**, **application ID** and **staff ID**.

## Diagram

```mermaid
erDiagram
  customers ||--o| docs_profile : "mobile"
  customers ||--o{ docs_application : "owner = mobile"
  customers ||--o| docs_draft : "mobile"
  customers ||--o{ sessions : "sub"
  staff ||--o{ sessions : "sub"
  customers ||--o{ idreg : "mobile"
  customers ||--o{ id_otps : "mobile"
  customers ||--o{ id_checks : "mobile"
  customers ||--o{ email_links : "mobile"
  customers ||--o{ email_verified : "mobile"
  docs_application ||--o{ audit : "target"
```

`docs_profile`, `docs_application` and `docs_draft` are rows of the single `docs` table.

## Tables

| Table | Key | Main columns | Holds |
|---|---|---|---|
| `docs` | (`k`, `id`) | `j` JSON text, `u` change number, `owner`, `status`, `branch`, `assignee` | All business records |
| `customers` | `mobile` | `pin_hash`, `fails`, `locked_until`, `created` | Customer login |
| `staff` | `id` (e.g. KYC-0142) | `name`, `role`, `branch` (empty = all branches), `pw_hash`, `active`, `fails`, `locked_until` | Staff login |
| `sessions` | `h` (token hash) | `kind`, `sub`, `role`, `exp` | Signed-in sessions |
| `otps` | `target` | `h`, `exp`, `tries` | One-time codes, hashed |
| `sms_verifs` | `target` | `sent_at`, `tries`, `status`, `sends`, `verified_at` | Twilio Verify status |
| `idreg` | `h` (keyed hash of an ID number) | `mobile` | One ID number, one customer |
| `id_otps` | (`mobile`, `h`) | `at` | ID numbers confirmed by code |
| `id_checks` | (`mobile`, `h`) | `result`, `passed`, `at` | Identity screening results |
| `email_links` | `h` (token hash) | `email`, `mobile`, `exp`, `used` | Verification links |
| `email_verified` | (`email`, `mobile`) | `at` | Verified addresses |
| `audit` | `id` | `at`, `actor`, `action`, `target`, `ip`, `meta` | Who did what |

`docs.u` comes from the sequence `docs_clock`; the browser asks only for rows changed since the last number it saw.
A deleted record stays as a row with `j = NULL` so that open browsers remove it too.

## Document types in `docs`

| `k` | `id` | Content |
|---|---|---|
| `aurum_apps` | application ID (AG + digits) | Loan application, see below. `owner` = mobile, `status` = current status, `branch` = `c.branchId` and `assignee` = `assignedTo` (both filled by a database trigger) |
| `aurum_cust` | mobile | Profile: name, masked ID numbers, list of application IDs |
| `aurum_drafts` | mobile | Unfinished application form |
| `aurum_roles` | `_` | Custom staff roles |
| `aurum_staff` | `_` | Public copy of the staff list (no passwords), written by the server |
| `aurum_msgs` | reference (GR/CC + digits) | Grievance and contact messages |
| `aurum_ltv` | `_` | Lending percentages, e.g. `[85,80,75]` |

## The loan application document

| Field | Written by | Content |
|---|---|---|
| `id`, `status`, `created` | system | Identity and current state |
| `c` | customer | `mobile`, `name`, `dob`, `pin`, `email`, `items[]` (type, grams, karat), `grams`, `karat`, `amount`, `requested`, `branchId`, `bank` |
| `docs` | customer | `ids[]` (type, masked number, photo), `photo`, `ph[]` (one array of 1–4 gold photos per item, same order as `c.items`), `orn[]` (older applications only), `bill[]`, `noBill`, `gst` |
| `kyc` | KYC officer | `by`, `at` |
| `apprDraft`, `appr` | appraiser | `net`, `value`, `max`, `rate24`, `items[]`, `test`, `bill`, `seal`, `by`, `at` |
| `offer` | appraiser, customer | Revised amount when the gold supports less than requested |
| `vfy` | system, customer, appraiser | Details confirmation: `sentAt`, `confirmedAt`, `mode`, `strokes`, `dispute` |
| `hold` | appraiser, system | `kind`, `reason`, `by`, `at`; blocks sanction |
| `goldChanged` | system | The earlier gold and amount after a customer change |
| `sanc` | loan manager | `amount`, `rate`, `tenure`, `fee`, `gst`, `net`, `by`, `at`, `accepted` (customer signature), `adminSig`, `offlineReq` |
| `payout` | customer | Chosen disbursal account |
| `disb` | admin | `mode`, `acct` (masked), `ref`, `receipt`, `vault`, `by`, `at` |
| `assignedTo`, `assignedAt` | Head office admin (`/api/staff/assign`) | Staff ID of the KYC officer; cannot be set by saving the application |
| `rejected`, `note` | staff or customer | Reason for rejection, or request for more documents |
| `notifs[]`, `log[]` | all | Customer notices and the timeline shown on screen |

## Status flow

```mermaid
stateDiagram-v2
  [*] --> submitted
  submitted --> docs_requested
  docs_requested --> submitted
  submitted --> kyc_verified
  kyc_verified --> appraised
  kyc_verified --> appr_review : gold supports less
  appr_review --> appraised : customer agrees
  appraised --> kyc_verified : gold changed or appraisal reopened
  appraised --> sanctioned : confirmed and not on hold
  sanctioned --> accepted : customer signs
  accepted --> disbursed : admin countersigns and pays
```

An application can also end as `rejected` (by staff) or `withdrawn` (by the customer).

## Who may change what

Every write to an application is compared with the stored copy by `appPolicy()` in [server.js](../server.js), field by field, according to whether the writer is the customer or which staff tabs the writer holds.

## Sensitive data

- PINs and passwords: scrypt hashes. Session and link tokens: hashes only.
- ID numbers: stored masked; uniqueness uses a hash keyed with `SESSION_SECRET`. **Changing that secret breaks the uniqueness and ID-check matching.**
- ID photos, gold photos and signatures are stored **inside the application document**. Encrypt the database and restrict access to it.
