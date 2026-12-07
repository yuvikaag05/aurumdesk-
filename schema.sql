-- AurumDesk Finance: PostgreSQL schema (safe to run repeatedly)
CREATE SEQUENCE IF NOT EXISTS docs_clock;

-- Application data (customers' profiles, loan applications, drafts, roles, messages).
-- j holds the exact JSON text; owner/status are filled in by the server for fast, access-controlled lookups.
CREATE TABLE IF NOT EXISTS docs(
  k text NOT NULL, id text NOT NULL, j text, u bigint NOT NULL,
  owner text, status text, PRIMARY KEY(k,id));
CREATE INDEX IF NOT EXISTS docs_u ON docs(u);
CREATE INDEX IF NOT EXISTS docs_owner ON docs(k,owner);
CREATE INDEX IF NOT EXISTS docs_status ON docs(k,status);

-- Logins
CREATE TABLE IF NOT EXISTS customers(
  mobile text PRIMARY KEY, pin_hash text NOT NULL,
  fails int NOT NULL DEFAULT 0, locked_until timestamptz,
  created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff(
  id text PRIMARY KEY, name text NOT NULL, role text NOT NULL, pw_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  fails int NOT NULL DEFAULT 0, locked_until timestamptz,
  created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS sessions(
  h text PRIMARY KEY, kind text NOT NULL, sub text NOT NULL, role text,
  exp timestamptz NOT NULL, created timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS sessions_exp ON sessions(exp);

-- One-time codes (stored hashed) and ID-number uniqueness (stored as keyed hashes only)
CREATE TABLE IF NOT EXISTS otps(target text PRIMARY KEY, h text NOT NULL, exp bigint NOT NULL, tries int NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS idreg(h text PRIMARY KEY, mobile text NOT NULL);

-- Identity screening: which ID numbers were confirmed by OTP, and the result for each exact set of submitted documents
CREATE TABLE IF NOT EXISTS id_otps(mobile text NOT NULL, h text NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(mobile,h));
CREATE TABLE IF NOT EXISTS id_checks(mobile text NOT NULL, h text NOT NULL, result text NOT NULL, passed boolean NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(mobile,h));

-- Tamper-evident trail of who did what
CREATE TABLE IF NOT EXISTS audit(
  id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(),
  actor text, action text NOT NULL, target text, ip text, meta text);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);

-- Email verification by single-use link (token stored only as a hash)
CREATE TABLE IF NOT EXISTS email_links(
  h text PRIMARY KEY, email text NOT NULL, mobile text NOT NULL,
  exp bigint NOT NULL, used boolean NOT NULL DEFAULT false, created timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS email_links_pair ON email_links(mobile,email);
CREATE TABLE IF NOT EXISTS email_verified(
  email text NOT NULL, mobile text NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(email,mobile));

-- SMS OTP status when Twilio Verify is used (Twilio holds the code itself; we track status, cooldown and attempts)
CREATE TABLE IF NOT EXISTS sms_verifs(
  target text PRIMARY KEY, sent_at bigint NOT NULL, tries int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending', sends int NOT NULL DEFAULT 1, verified_at bigint);

-- Branch-wise access: staff belong to a branch (empty = head office / all branches), and each application row
-- carries its branch and assigned KYC officer. The trigger fills them whoever writes the record.
ALTER TABLE staff ADD COLUMN IF NOT EXISTS branch text;
ALTER TABLE docs ADD COLUMN IF NOT EXISTS branch text;
ALTER TABLE docs ADD COLUMN IF NOT EXISTS assignee text;
CREATE OR REPLACE FUNCTION docs_scope() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.k = 'aurum_apps' AND NEW.j IS NOT NULL THEN
    NEW.branch := NEW.j::jsonb -> 'c' ->> 'branchId';
    NEW.assignee := NEW.j::jsonb ->> 'assignedTo';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS docs_scope ON docs;
CREATE TRIGGER docs_scope BEFORE INSERT OR UPDATE ON docs FOR EACH ROW EXECUTE FUNCTION docs_scope();
UPDATE docs SET branch = j::jsonb -> 'c' ->> 'branchId' WHERE k = 'aurum_apps' AND j IS NOT NULL AND branch IS NULL;
CREATE INDEX IF NOT EXISTS docs_branch ON docs(k,branch);
CREATE INDEX IF NOT EXISTS docs_assignee ON docs(k,assignee);
