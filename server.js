/* AurumDesk Finance - backend.  Node 22+, PostgreSQL (the only npm dependency is "pg").
   Serves the portal, handles logins, access control, OTP and the database. */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { Pool } = require(process.env.PG_DRIVER || 'pg');

const PROD = process.env.NODE_ENV === 'production';
const PORT = +process.env.PORT || 3000;
const SECRET = process.env.SESSION_SECRET || (PROD ? '' : 'dev-secret-change-me-dev-secret');
const SMS = (process.env.SMS_PROVIDER || 'none').toLowerCase();
const MAIL = (process.env.EMAIL_PROVIDER || 'none').toLowerCase();
const VERIFY = SMS === 'twilio-verify';   // real SMS OTPs through Twilio Verify (codes are generated, sent and checked by Twilio)
const DEV_OTP = !VERIFY && (process.env.ALLOW_DEV_OTP === '1' || (!PROD && SMS === 'none'));
if (VERIFY && !(process.env.TWILIO_SID && process.env.TWILIO_TOKEN && /^VA[0-9a-f]{32}$/.test(process.env.TWILIO_VERIFY_SID || ''))) { console.error('FATAL: SMS_PROVIDER=twilio-verify needs TWILIO_SID, TWILIO_TOKEN and TWILIO_VERIFY_SID (starts with VA).'); process.exit(1) }
const DEMO = process.env.DEMO_SEED === '1';
/* number of proxies in front of the app that append to X-Forwarded-For (AWS load balancer + instance nginx = 2). Unset: first entry. */
const PROXY_HOPS = +process.env.PROXY_HOPS || 0;
const clientIp = req => { const l = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean); return (PROXY_HOPS ? l[l.length - PROXY_HOPS] : l[0]) || req.socket.remoteAddress || '' };
const BASE_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
const LINK_TTL = 30 * 6e4;   // email verification links live 30 minutes
const RESEND_GAP = 30e3;    // minimum gap between two codes/links to the same target
if (PROD && SECRET.length < 24) { console.error('FATAL: set SESSION_SECRET (24+ random characters).'); process.exit(1) }
if (PROD && DEMO) { console.error('FATAL: DEMO_SEED must never be used in production.'); process.exit(1) }
if (PROD && process.env.ALLOW_DEV_OTP === '1') { console.error('FATAL: ALLOW_DEV_OTP shows login codes to anyone. Remove it and set an SMS_PROVIDER.'); process.exit(1) }
if (PROD && MAIL !== 'none' && !/^https:\/\/(?!localhost)/.test(BASE_URL)) { console.error('FATAL: set PUBLIC_URL to the public https address; email links use it.'); process.exit(1) }
if (!process.env.DATABASE_URL) { console.error('FATAL: set DATABASE_URL (postgres://user:pass@host/db).'); process.exit(1) }
if (PROD && SMS === 'none') console.warn('WARNING: SMS_PROVIDER is not set, so customers cannot receive login codes.');

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
const q = (t, p) => pool.query(t, p);

/* ---------- helpers ---------- */
const sha = s => crypto.createHash('sha256').update(s).digest('base64url');
const hmac = s => crypto.createHmac('sha256', SECRET).update(String(s)).digest('hex');
const scrypt = (pw, salt) => new Promise((res, rej) => crypto.scrypt(pw, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => e ? rej(e) : res(k)));
async function hashPw(pw) { const s = crypto.randomBytes(16), k = await scrypt(pw, s); return 's1$' + s.toString('base64') + '$' + k.toString('base64') }
async function checkPw(pw, st) { try { const [, s, h] = st.split('$'), k = await scrypt(pw, Buffer.from(s, 'base64')), e = Buffer.from(h, 'base64'); return k.length === e.length && crypto.timingSafeEqual(k, e) } catch (e) { return false } }
let DUMMY = ''; hashPw('dummy-password').then(h => DUMMY = h);
const hits = new Map();
function limited(key, max, ms) { const n = Date.now(), a = (hits.get(key) || []).filter(t => t > n - ms); if (a.length >= max) { hits.set(key, a); return true } a.push(n); hits.set(key, a); return false }
setInterval(() => { const n = Date.now(); for (const [k, a] of hits) if (!a.some(t => t > n - 36e5)) hits.delete(k) }, 6e5).unref();
const J = s => { try { return JSON.parse(s) } catch (e) { return null } };
const normId = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const mask = n => { n = normId(n); return n.length > 4 ? 'X'.repeat(n.length - 4) + n.slice(-4) : n };
async function audit(actor, action, target, ip, meta) { try { await q('INSERT INTO audit(actor,action,target,ip,meta) VALUES($1,$2,$3,$4,$5) RETURNING 1', [actor || '-', action, target || null, ip || null, meta ? String(meta).slice(0, 500) : null]) } catch (e) { console.error('audit failed', e.message) } }

/* ---------- roles ---------- */
const ROLE_TABS = { kyc: ['kyc'], lm: ['appr', 'sanc'], admin: ['over', 'kyc', 'appr', 'sanc', 'disb', 'cust', 'staff'] };
async function tabsOf(role) {
  if (ROLE_TABS[role]) return ROLE_TABS[role];
  const r = await q("SELECT j FROM docs WHERE k='aurum_roles' AND id='_'"); const l = r.rows[0] && J(r.rows[0].j);
  const x = Array.isArray(l) ? l.find(z => z.key === role) : null; return x && Array.isArray(x.tabs) ? x.tabs : [];
}

/* ---------- branch scope ----------
   A staff member with a branch sees only that branch. KYC officers share one list; an application assigned to one officer is hidden from the others.
   A head-office admin (admin without a branch) sees everything and is the one who assigns KYC officers. */
const BRANCH_ID = /^b\d{1,3}$/, OUTSIDE = 'This application is outside your branch or assigned to another officer.';
async function scopeOf(ses) {
  const r = (await q('SELECT branch,role FROM staff WHERE id=$1', [ses.sub])).rows[0] || {}, role = r.role || ses.role, tabs = await tabsOf(role);
  const branch = r.branch || null, central = role === 'admin' && !branch;
  return { id: ses.sub, role, tabs, branch, central, officer: !central && role !== 'admin' && tabs.length === 1 && tabs[0] === 'kyc' };
}
const canSee = (sc, branch, assignee) => (!sc.branch || branch === sc.branch) && (!sc.officer || !assignee || assignee === sc.id);
const appVisible = (sc, a) => !!(a && a.c) && canSee(sc, a.c.branchId, a.assignedTo);
/* a customer is visible when one of their applications is; a customer without any application yet may be set up by branch staff */
async function custAllowed(sc, mob) {
  if (!sc.branch && !sc.officer) return true;
  const rows = (await q("SELECT branch,assignee FROM docs WHERE k='aurum_apps' AND owner=$1 AND j IS NOT NULL", [mob])).rows;
  return rows.length ? rows.some(r => canSee(sc, r.branch, r.assignee)) : !sc.officer;
}

/* ---------- sessions ---------- */
function cookieOf(req, n) { const m = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(n + '=')); return m ? decodeURIComponent(m.slice(n.length + 1)) : '' }
const secure = req => PROD || req.headers['x-forwarded-proto'] === 'https';
async function startSession(req, res, kind, sub, role, ttlMs) {
  const t = crypto.randomBytes(32).toString('base64url');
  await q('INSERT INTO sessions(h,kind,sub,role,exp) VALUES($1,$2,$3,$4,$5) RETURNING 1', [sha(t), kind, sub, role || null, new Date(Date.now() + ttlMs).toISOString()]);
  res.setHeader('Set-Cookie', `aurum_sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(ttlMs / 1000)}${secure(req) ? '; Secure' : ''}`);
}
async function getSession(req) {
  const c = cookieOf(req, 'aurum_sid'); if (!c) return null;
  const r = await q('SELECT kind,sub,role FROM sessions WHERE h=$1 AND exp>now()', [sha(c)]); return r.rows[0] || null;
}
const H8 = 8 * 36e5, M30 = 30 * 6e4;

/* ---------- OTP ---------- */
async function sendSms(mobile, code) {
  const text = `${code} is your AurumDesk Finance OTP. Valid for 5 minutes. Do not share it with anyone.`;
  if (SMS === 'msg91') { const r = await fetch(`https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(process.env.MSG91_TEMPLATE_ID)}&mobile=91${mobile}&authkey=${encodeURIComponent(process.env.MSG91_AUTHKEY)}&otp=${code}`, { method: 'POST' }); if (!r.ok) throw new Error('MSG91 ' + r.status); return true }
  if (SMS === 'twilio') { const sid = process.env.TWILIO_SID; const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(sid + ':' + process.env.TWILIO_TOKEN).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ To: '+91' + mobile, From: process.env.TWILIO_FROM, Body: text }) }); if (!r.ok) { let d = {}; try { d = await r.json() } catch (e) {} throw new Error('Twilio ' + r.status + ' code ' + (d.code || '?') + ': ' + String(d.message || '').slice(0, 160)) } return true }
  return false;
}
let smtpT = null;
async function sendEmail(to, subject, text, html, files) { /* files: [{ filename, content: Buffer }] */
  const from = process.env.MAIL_FROM;
  if (MAIL === 'resend') { const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + process.env.RESEND_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to, subject, text, html, attachments: files && files.map(f => ({ filename: f.filename, content: f.content.toString('base64') })) }) }); if (!r.ok) { let d = {}; try { d = await r.json() } catch (e) {} throw new Error('Resend ' + r.status + ': ' + String(d.message || '').slice(0, 160)) } return true }
  if (MAIL === 'smtp') { /* Gmail (smtp.gmail.com:465 + app password), Outlook, Zoho, any SMTP host */
    smtpT = smtpT || require('nodemailer').createTransport({ host: process.env.SMTP_HOST, port: +process.env.SMTP_PORT || 465, secure: (+process.env.SMTP_PORT || 465) === 465, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
    await smtpT.sendMail({ from: from || process.env.SMTP_USER, to, subject, text, html, attachments: files }); return true }
  return false;
}
const sendMail = (to, code) => sendEmail(to, 'Your AurumDesk verification code', `${code} is your AurumDesk Finance verification code. It is valid for 5 minutes.`);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* Twilio Verify: Twilio generates, texts and checks the code. Our database tracks status, cooldown and attempts. */
const VBASE = (process.env.TWILIO_VERIFY_BASE || 'https://verify.twilio.com/v2').replace(/\/+$/, '');
const OTP_TTL = 5 * 6e4, MAX_TRIES = 5;
async function twVerify(path, params) {
  const r = await fetch(VBASE + '/Services/' + process.env.TWILIO_VERIFY_SID + path, { method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Basic ' + Buffer.from(process.env.TWILIO_SID + ':' + process.env.TWILIO_TOKEN).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
  let d = {}; try { d = await r.json() } catch (e) {} return { status: r.status, d };
}
async function verifySend(t) {
  const prev = (await q('SELECT sent_at FROM sms_verifs WHERE target=$1', [t])).rows[0], wait = prev ? Math.ceil((+prev.sent_at + RESEND_GAP - Date.now()) / 1000) : 0;
  if (wait > 0) return [429, { ok: false, error: `Please wait ${wait} seconds before requesting another code.`, retryAfter: wait }];
  let r; try { r = await twVerify('/Verifications', { To: '+91' + t, Channel: 'sms' }) } catch (e) { console.error('twilio verify send failed', e.message); return [502, { ok: false, error: 'Could not send the code. Please try again.' }] }
  if (r.status >= 400) {
    console.error('twilio verify send', r.status, r.d.code, String(r.d.message || '').slice(0, 200));
    if (r.status === 429 || r.d.code === 60203) return [429, { ok: false, error: 'Too many codes requested for this number. Try again later.' }];
    if (r.d.code === 60200 || r.d.code === 60205 || r.d.code === 21211 || r.d.code === 21614) return [400, { ok: false, error: 'This mobile number cannot receive text messages. Check the number.' }];
    if (r.d.code === 21608 || r.d.code === 60410 || r.d.code === 60606) return [502, { ok: false, error: 'SMS cannot be delivered to this number right now. Please contact the branch.' }];
    return [502, { ok: false, error: 'Could not send the code. Please try again.' }];
  }
  await q("INSERT INTO sms_verifs(target,sent_at,tries,status,sends) VALUES($1,$2,0,'pending',1) ON CONFLICT(target) DO UPDATE SET sent_at=EXCLUDED.sent_at,tries=0,status='pending',sends=sms_verifs.sends+1 RETURNING 1", [t, Date.now()]);
  return [200, { ok: true }];
}
async function verifyCheck(t, c) {
  if (!/^\d{4,10}$/.test(c)) return [400, { ok: false, error: 'Enter the 6-digit code.' }];
  const row = (await q('SELECT sent_at,tries,status FROM sms_verifs WHERE target=$1', [t])).rows[0];
  if (!row || row.status !== 'pending' || +row.sent_at + OTP_TTL < Date.now()) { if (row && row.status === 'pending') await q("UPDATE sms_verifs SET status='expired' WHERE target=$1 RETURNING 1", [t]); return [400, { ok: false, error: 'The code has expired. Request a new one.' }] }
  /* count the attempt first (atomic), so parallel guesses cannot exceed the limit */
  const a = (await q("UPDATE sms_verifs SET tries=tries+1 WHERE target=$1 AND status='pending' AND tries<$2 RETURNING tries", [t, MAX_TRIES])).rows[0];
  if (!a) { await q("UPDATE sms_verifs SET status='locked' WHERE target=$1 AND status='pending' RETURNING 1", [t]); return [429, { ok: false, error: 'Too many wrong attempts. Request a new code.' }] }
  let r; try { r = await twVerify('/VerificationCheck', { To: '+91' + t, Code: c }) } catch (e) { console.error('twilio verify check failed', e.message); return [502, { ok: false, error: 'Could not check the code. Please try again.' }] }
  if (r.status === 404) { await q("UPDATE sms_verifs SET status='expired' WHERE target=$1 RETURNING 1", [t]); return [400, { ok: false, error: 'The code has expired. Request a new one.' }] }
  if (r.status >= 400) { console.error('twilio verify check', r.status, r.d.code, String(r.d.message || '').slice(0, 200)); return [r.status === 429 ? 429 : 502, { ok: false, error: 'Could not check the code. Please try again.' }] }
  if (r.d.status === 'approved') { await q("UPDATE sms_verifs SET status='verified',verified_at=$2 WHERE target=$1 RETURNING 1", [t, Date.now()]); return [200, { ok: true }] }
  return [400, { ok: false, error: 'That code does not match. Try again.' }];
}
const codeHash = (t, c) => hmac('otp|' + t + '|' + c);
async function otpSend(b, ip) {
  const email = b.channel === 'email', t = String(b.target || '').trim().toLowerCase();
  if (email ? !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t) : !/^[6-9]\d{9}$/.test(t)) return [400, { ok: false, error: 'Enter a valid ' + (email ? 'email address.' : '10-digit mobile number.') }];
  if (!email && VERIFY) {
    if (limited('otp:' + t, 5, 36e5) || limited('otpip:' + ip, 40, 36e5)) return [429, { ok: false, error: 'Too many codes requested. Try again in an hour.' }];
    const out = await verifySend(t); await audit(t, out[0] === 200 ? 'sms.otp_sent' : 'sms.otp_send_failed', t, ip, String(out[0])); return out;
  }
  const prev = (await q('SELECT exp::float8 AS exp FROM otps WHERE target=$1', [t])).rows[0], wait = prev ? Math.ceil((prev.exp - 3e5 + RESEND_GAP - Date.now()) / 1000) : 0;
  if (wait > 0) return [429, { ok: false, error: `Please wait ${wait} seconds before requesting another code.`, retryAfter: wait }];
  if (limited('otp:' + t, 5, 36e5) || limited('otpip:' + ip, 40, 36e5)) return [429, { ok: false, error: 'Too many codes requested. Try again in an hour.' }];
  const code = String(crypto.randomInt(100000, 1000000)); let sent = false;
  try { sent = email ? await sendMail(t, code) : await sendSms(t, code) } catch (e) { console.error('send failed', e.message); if (!(DEV_OTP && !PROD)) return [502, { ok: false, error: 'Could not send the code. Please try again.' }] }
  if (!sent && !DEV_OTP) return [503, { ok: false, error: 'OTP delivery is not configured on the server.' }];
  await q('INSERT INTO otps(target,h,exp,tries) VALUES($1,$2,$3,0) ON CONFLICT(target) DO UPDATE SET h=EXCLUDED.h,exp=EXCLUDED.exp,tries=0 RETURNING 1', [t, codeHash(t, code), Date.now() + 3e5]);
  if (!sent) console.log('DEV OTP for', t, '=>', code);
  return [200, sent ? { ok: true } : { ok: true, dev: code }];
}
async function otpVerify(b) {
  if (b.channel !== 'email' && VERIFY) { const t = String(b.target || '').trim(), out = /^[6-9]\d{9}$/.test(t) ? await verifyCheck(t, String(b.code || '')) : [400, { ok: false, error: 'Enter a valid 10-digit mobile number.' }]; if (out[0] !== 200) await audit(t, 'sms.otp_check_failed', t, null, String(out[0])); return out }
  const t = String(b.target || '').trim().toLowerCase(), c = String(b.code || ''), row = (await q('SELECT h,exp::float8 AS exp,tries FROM otps WHERE target=$1', [t])).rows[0];
  if (!row || row.exp < Date.now()) return [400, { ok: false, error: 'The code has expired. Request a new one.' }];
  if (+row.tries >= 5) return [429, { ok: false, error: 'Too many wrong attempts. Request a new code.' }];
  const a = Buffer.from(row.h), z = Buffer.from(codeHash(t, c));
  if (a.length !== z.length || !crypto.timingSafeEqual(a, z)) { await q('UPDATE otps SET tries=tries+1 WHERE target=$1 RETURNING 1', [t]); return [400, { ok: false, error: 'That code does not match. Try again.' }] }
  await q('DELETE FROM otps WHERE target=$1 RETURNING 1', [t]); return [200, { ok: true }];
}

/* ---------- docs store ---------- */
const upsert = async (k, id, j, owner, status) => { const r = await upsertRow(k, id, j, owner, status); if (k === 'aurum_apps' && owner) await q("UPDATE docs SET u=nextval('docs_clock') WHERE k='aurum_cust' AND id=$1 AND j IS NOT NULL RETURNING 1", [owner]); return r };
const upsertRow = (k, id, j, owner, status) => q("INSERT INTO docs(k,id,j,u,owner,status) VALUES($1,$2,$3,nextval('docs_clock'),$4,$5) ON CONFLICT(k,id) DO UPDATE SET j=EXCLUDED.j,u=EXCLUDED.u,owner=EXCLUDED.owner,status=EXCLUDED.status RETURNING u::float8 AS u", [k, id, j, owner || null, status || null]);
async function refreshStaffDoc() { const r = await q('SELECT id,name,role,active,branch FROM staff ORDER BY created,id'); await upsert('aurum_staff', '_', JSON.stringify(r.rows), null, null) }

const pinOk = p => /^\d{4}$/.test(String(p || '')) && !/^(\d)\1{3}$/.test(p) && !['1234', '4321', '0123', '3210', '1212', '2580'].includes(p);
const pwOk = p => typeof p === 'string' && p.length >= 8 && p.length <= 100;

/* ---------- write policy: who may change what ---------- */
const same = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
const FINAL = ['disbursed', 'rejected', 'withdrawn'];
function appPolicy(ses, old, nw, tabs) {
  if (!nw || typeof nw !== 'object' || !nw.c || typeof nw.id !== 'string' || !/^AG\d{6,12}$/.test(nw.id)) return 'bad application';
  const mob = nw.c.mobile; if (!/^[6-9]\d{9}$/.test(mob || '')) return 'bad mobile';
  const chg = f => !same(old && old[f], nw[f]);
  /* the customer signs a sanction letter once: only sending the application back (which removes the letter) clears the signature */
  const signed = old && old.sanc && old.sanc.accepted;
  if (signed && (nw.sanc ? !same(signed, nw.sanc.accepted) : ses.kind === 'customer')) return 'the customer has already signed';
  if (ses.kind === 'customer') {
    if (mob !== ses.sub) return 'not your application';
    if (!old) { if (nw.status !== 'submitted') return 'new applications must start as submitted'; for (const f of ['kyc', 'apprDraft', 'appr', 'sanc', 'disb', 'rejected']) if (nw[f]) return 'not allowed: ' + f; if (Array.isArray(nw.c.items) && !photosOk((nw.docs || {}).ph, nw.c.items.length)) return 'add a photo of every gold item'; return null }
    if (old.c.mobile !== ses.sub) return 'not your application';
    for (const f of ['kyc', 'apprDraft', 'appr', 'disb', 'created', 'id', 'goldChanged', 'hold']) if (chg(f)) return 'not allowed: ' + f;
    /* "continue with the revised amount": only the loan amount may move, and only to what the appraiser offered */
    const bare = c => { const x = { ...c }; delete x.amount; delete x.requested; return x }, of = old.offer;
    const revised = old.status === 'appr_review' && nw.status === 'appraised' && !!of && nw.c.amount === of.amount && nw.c.requested === of.requested && same(bare(old.c), bare(nw.c)) && !chg('docs') && !!nw.offer && ['requested', 'amount', 'value', 'at'].every(k => same(of[k], nw.offer[k]));
    if (chg('offer') && !revised && !(chg('status') && nw.status === 'withdrawn')) return 'not allowed: offer';
    if (!revised && chg('status')) { const a = old.status, b = nw.status, ok = (a === 'docs_requested' && b === 'submitted') || (a === 'sanctioned' && b === 'accepted') || (b === 'withdrawn' && !FINAL.includes(a)); if (!ok) return 'status change not allowed' }
    if (!revised && (chg('c') || chg('docs'))) {
      const noBank = c => { const x = { ...c }; delete x.bank; return x };
      const bankOnly = !chg('docs') && same(noBank(old.c), noBank(nw.c)) && ![...FINAL, 'accepted'].includes(old.status); /* a bank account may be linked until the loan is signed */
      if (!bankOnly && !['submitted', 'docs_requested', 'withdrawn'].includes(old.status) && !(chg('status') && nw.status === 'withdrawn')) return 'application is locked' }
    if (old.docs && old.docs.ph && chg('docs') && !photosOk((nw.docs || {}).ph, (nw.c.items || []).length)) return 'add a photo of every gold item';
    if (chg('payout') && old.status !== 'sanctioned') return 'payout can only be chosen after sanction';
    if (chg('rejected') && nw.status !== 'withdrawn') return 'not allowed: rejected';
    if (chg('vfy')) { const o = old.vfy || {}, n = nw.vfy || {}; if (!o.sentAt || n.sentAt !== o.sentAt || n.by !== o.by) return 'not allowed: vfy' }
    if (chg('sanc')) { const o = old.sanc || {}, n = nw.sanc || {}; if (!old.sanc) return 'not allowed: sanc'; for (const k of new Set([...Object.keys(o), ...Object.keys(n)])) if (!['accepted', 'offlineReq'].includes(k) && !same(o[k], n[k])) return 'not allowed: sanc.' + k }
    return null;
  }
  if (ses.kind !== 'staff') return 'sign in first';
  const T = new Set(tabs), allowedStatus = new Set(), fields = new Set(['log', 'notifs', 'note', 'rejected']);
  if (T.has('kyc')) { fields.add('kyc'); ['docs_requested', 'kyc_verified', 'rejected'].forEach(s => allowedStatus.add(s)) }
  if (T.has('appr')) { fields.add('apprDraft'); fields.add('appr'); fields.add('vfy'); fields.add('hold'); ['appraised', 'appr_review', 'rejected'].forEach(s => allowedStatus.add(s)) }
  if (T.has('sanc')) { fields.add('sanc'); fields.add('vfy'); ['sanctioned', 'accepted', 'rejected', 'appraised'].forEach(s => allowedStatus.add(s)) }
  if (T.has('disb')) { fields.add('disb'); fields.add('sanc'); ['disbursed'].forEach(s => allowedStatus.add(s)) }
  if (T.has('staff') || ses.role === 'admin') { fields.add('kyc'); fields.add('appr'); fields.add('apprDraft'); fields.add('sanc'); fields.add('vfy'); fields.add('disb'); fields.add('hold'); ['submitted', 'docs_requested', 'kyc_verified', 'appraised', 'appr_review', 'sanctioned', 'accepted', 'disbursed', 'rejected'].forEach(s => allowedStatus.add(s)) }
  if (T.has('cust')) { fields.add('c'); fields.add('docs'); fields.add('payout') }
  if (!old) { if (!T.has('cust')) return 'your role cannot create applications'; if (nw.status !== 'submitted') return 'new applications must start as submitted'; return null }
  if (old.c.mobile !== mob) return 'the customer cannot be changed';
  for (const f of ['id', 'created']) if (chg(f)) return 'not allowed: ' + f;
  if (old.hold && nw.hold && (chg('sanc') || (chg('status') && nw.status === 'sanctioned'))) return 'the appraiser has put this application on hold';
  /* approval at the counter: the appraiser may move the loan amount to the offered figure, with the customer's signature on record */
  const noAmt = c => { const x = { ...c }; delete x.amount; delete x.requested; return x }, of = old.offer;
  const counter = T.has('appr') && old.status === 'appr_review' && nw.status === 'appraised' && !!of && nw.c.amount === of.amount && nw.c.requested === of.requested && same(noAmt(old.c), noAmt(nw.c)) && !!nw.vfy && nw.vfy.mode === 'counter' && Array.isArray(nw.vfy.strokes) && nw.vfy.strokes.length > 0;
  for (const f of ['c', 'docs', 'payout', 'kyc', 'apprDraft', 'appr', 'sanc', 'vfy', 'disb', 'rejected', 'note', 'hold']) if (chg(f) && !fields.has(f) && !(f === 'c' && counter)) return 'your role cannot change ' + f;
  const reopen = T.has('appr') && ['appraised', 'appr_review'].includes(old.status) && nw.status === 'kyc_verified' && !old.sanc && !nw.appr; /* the appraiser corrects an appraisal before sanction */
  if (chg('status') && !allowedStatus.has(nw.status) && !reopen) return 'your role cannot set status ' + nw.status;
  return null;
}

/* branch and assignment rules, applied to every saved application on top of the field rules above */
function branchPolicy(sc, old, nw) {
  const b = nw.c && nw.c.branchId;
  if (!old && !BRANCH_ID.test(b || '')) return 'choose a branch';
  if (old && old.c.branchId !== b && !BRANCH_ID.test(b || '')) return 'choose a branch';
  if (!sc) return null;                                   /* customers are limited to their own application */
  if (old && !appVisible(sc, old)) return OUTSIDE;
  if (sc.branch && b !== sc.branch) return 'you can only work on your own branch';
  return null;
}

/* When the customer has to act (confirm details, decide on a revised amount, accept the sanction letter), record it on the
   application and email their link-verified address. Returns a function that sends the email, or null. */
async function customerAction(old, v) {
  if (!old) return null;
  const into = s => v.status === s && old.status !== s, now = Date.now();
  let kind = null;
  if (into('appraised') && !v.sanc && !(v.vfy && v.vfy.confirmedAt)) { /* not needed when already confirmed at the counter */
    kind = 'confirm'; v.vfy = { sentAt: now, by: 'System' };
    (v.notifs = v.notifs || []).unshift({ t: now, title: 'Please confirm your details', msg: 'Your gold has been appraised. Confirm your details so your sanction letter can be prepared.', read: false });
  } else if (v.status === 'appraised' && v.vfy && v.vfy.sentAt && !v.vfy.confirmedAt && !v.vfy.dispute && !(old.vfy && old.vfy.sentAt === v.vfy.sentAt)) kind = 'confirm';
  else if (into('sanctioned')) kind = 'accept';
  else if (into('appr_review')) kind = 'decide';
  if (!kind) return null;
  const [subject, ask] = {
    confirm: ['Please confirm your details', 'Your gold has been appraised. Please log in and confirm your details so that your sanction letter can be prepared.'],
    accept: ['Your sanction letter is ready', 'Your loan has been sanctioned. Please log in, read the sanction letter and accept it.'],
    decide: ['Your decision is needed', 'Your gold was appraised below the amount you requested. Please log in to continue with the revised amount or withdraw.'] }[kind];
  const to = String(v.c.email || '').trim().toLowerCase(), mob = v.c.mobile;
  const can = !!to && (MAIL !== 'none' || (DEV_OTP && !PROD)) && !!(await q('SELECT 1 FROM email_verified WHERE email=$1 AND mobile=$2', [to, mob])).rows.length;
  (v.log = v.log || []).unshift({ t: now, who: 'System', txt: can ? 'Emailing the customer: ' + subject : subject + ': shown on the customer dashboard only (no verified email)' });
  if (!can) return null;
  const text = ask + '\n\nApplication ' + v.id + '\n' + BASE_URL + '/#login\n\nAurumDesk Finance never asks for your PIN or a one-time code by email.';
  return () => sendEmail(to, subject + ' - ' + v.id, text)
    .then(sent => { if (!sent) console.log('DEV email to', to, '=>', subject); return audit('system', 'notify.email_sent', mob, null, kind) })
    .catch(e => { console.error('notify email failed', e.message); return audit('system', 'notify.email_failed', mob, null, kind) });
}

/* A customer changes the gold or the loan amount before signing. Values are recalculated here and the application goes back
   to whichever step has to be repeated: new gold means a new appraisal; a new amount alone means a new confirmation and sanction. */
const RATE24 = 12900, FINE = { 18: .750, 19: .792, 20: .833, 21: .875, 22: .916, 24: .999 }, KARATS = { Ornament: [18, 19, 20, 21, 22], Bar: [24], Coin: [24] };
/* Lending percentages (LTV) by loan size: up to 2.5 lakh, up to 5 lakh, above. The admin may set them, never above the regulatory ceiling. */
const LTV_MAX = [85, 80, 75], LTV_MIN = 30;
const ltvOk = v => Array.isArray(v) && v.length === 3 && v.every((x, i) => Number.isInteger(x) && x >= LTV_MIN && x <= LTV_MAX[i]) && v[0] >= v[1] && v[1] >= v[2];
async function getLtv() { const r = (await q("SELECT j FROM docs WHERE k='aurum_ltv' AND id='_'")).rows[0], v = r && J(r.j); return ltvOk(v) ? v : LTV_MAX }
function maxLoan(value, ltv = LTV_MAX) { const [x, y, z] = ltv.map(n => n / 100); const a = value * x; let l = a; if (a > 250000) { const b = value * y; l = b <= 500000 ? Math.max(b, 250000) : Math.max(value * z, 500000) } return Math.min(Math.floor(l / 1000) * 1000, 20000000) }
const rupees = n => 'Rs. ' + Math.round(n).toLocaleString('en-IN');
const goldText = items => (items || []).map(i => i.type + ' ' + i.grams + ' g ' + i.karat + 'K').join(' + ');
/* one list of photos (1 to 4 JPEGs) for every gold item */
const PHOTO = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
const photosOk = (ph, n) => Array.isArray(ph) && ph.length === n && ph.every(a => Array.isArray(a) && a.length >= 1 && a.length <= 4 && a.every(s => typeof s === 'string' && s.length < 7e5 && PHOTO.test(s)));
const NO_PHOTO = 'Add at least one photo for every gold item (up to 4 each).';
function changeGold(old, b, ltv) {
  const fail = error => ({ error });
  if (!['submitted', 'docs_requested', 'kyc_verified', 'appraised', 'appr_review', 'sanctioned'].includes(old.status) || (old.sanc && old.sanc.accepted)) return fail('This application can no longer be changed. Please contact your branch.');
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 20) return fail('Add at least one gold item.');
  const items = [];
  for (const i of b.items) {
    const type = String((i || {}).type || ''), grams = Math.round(+(i || {}).grams * 100) / 100, karat = +(i || {}).karat;
    if (!Object.prototype.hasOwnProperty.call(KARATS, type) || !KARATS[type].includes(karat)) return fail('Choose a valid type and purity for every item.');
    if (!(grams >= .01 && grams <= (type === 'Coin' ? 50 : 1000))) return fail(type === 'Coin' ? 'A coin entry must be between 0.01 g and 50 g.' : 'Each weight must be between 0.01 g and 1000 g.');
    items.push({ type, grams, karat });
  }
  const grams = Math.round(items.reduce((n, i) => n + i.grams, 0) * 100) / 100; if (grams > 1000) return fail('Total weight cannot exceed 1000 g.');
  const amount = Math.round(+b.amount); if (!(amount >= 5000 && amount <= 20000000)) return fail('Enter a loan amount between Rs. 5,000 and Rs. 2 crore.');
  const key = l => JSON.stringify((l || []).map(i => [i.type, +i.grams, +i.karat])), goldChanged = key(items) !== key(old.c.items);
  const sent = b.photos !== undefined;
  if ((sent && !photosOk(b.photos, items.length)) || (goldChanged && !sent)) return fail(NO_PHOTO);
  const photosChanged = sent && !same(b.photos, (old.docs || {}).ph);
  if (!goldChanged && !photosChanged && amount === old.c.amount) return fail('Nothing has changed.');
  const appraised = !!old.appr && !goldChanged;
  const max = appraised ? old.appr.max : maxLoan(items.reduce((n, i) => n + i.grams * FINE[i.karat] * RATE24, 0), ltv);
  if (amount > max) return fail('With this gold you may borrow up to ' + rupees(max) + '.');
  if (amount >= 500000 && !((old.docs || {}).ids || []).some(x => x.type === 'pan')) return fail('PAN card is mandatory for loans of Rs. 5 lakh and above. Please contact your branch.');
  const v = JSON.parse(JSON.stringify(old)), now = Date.now(), types = [...new Set(items.map(i => i.type))];
  Object.assign(v.c, { items, grams, karat: Math.round(items.reduce((n, i) => n + i.grams * i.karat, 0) / grams * 10) / 10, types, type: types.join(', '), amount });
  delete v.c.requested;
  let next = 'Your branch will use the new details.';
  if (sent) v.docs = { ...(v.docs || {}), ph: b.photos };
  if (!goldChanged && amount === old.c.amount) next = 'Your photos are saved.';
  if (old.apprDraft) v.apprDraft = null;
  if (goldChanged) {
    v.goldChanged = { at: now, items: old.c.items || [], amount: old.c.amount };
    v.hold = null;
    if (['appraised', 'appr_review', 'sanctioned'].includes(old.status)) { Object.assign(v, { status: 'kyc_verified', appr: null, offer: null, sanc: null, vfy: null }); next = 'The gold will be appraised again, then your loan will be sanctioned afresh.' }
  } else if (appraised && amount !== old.c.amount) {
    /* the customer made and saved this change, so they are not asked to confirm it again: the appraiser approves it */
    Object.assign(v, { status: 'appraised', offer: null, sanc: null, vfy: { sentAt: now, by: 'Customer', confirmedAt: now, mode: 'change' },
      hold: { kind: 'change', at: now, by: 'Customer', reason: 'Loan amount changed from ' + rupees(old.c.amount) + ' to ' + rupees(amount) + '.' } });
    next = 'Your appraiser will approve the new amount. You do not need to log in again.';
  }
  const what = [photosChanged ? 'gold photos' : '', goldChanged ? 'gold: ' + (goldText(old.c.items) || 'earlier entry') + ' -> ' + goldText(items) : '', amount !== old.c.amount ? 'loan amount: ' + rupees(old.c.amount) + ' -> ' + rupees(amount) : ''].filter(Boolean).join('; ');
  (v.log = v.log || []).unshift({ t: now, who: 'Customer', txt: 'Changed ' + what });
  (v.notifs = v.notifs || []).unshift({ t: now, title: 'Your changes are saved', msg: next, read: false });
  return { v, next };
}

/* one call to the configured vision model; returns the JSON text it replied with, throws on failure */
async function vision(images, ask, models, mime = 'image/jpeg') {
  let text = '';
  if (process.env.GEMINI_API_KEY) {
    let r, d;
    for (const [n, model] of models.entries()) {
      const last = n === models.length - 1;
      try {
        r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', { method: 'POST', signal: AbortSignal.timeout(last ? 30000 : 15000),
          headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
          body: JSON.stringify({ contents: [{ parts: [...images.map(data => ({ inline_data: { mime_type: mime, data } })), { text: ask }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } }) });
        d = await r.json();
        if (r.ok) break;
      } catch (e) { if (last) throw e; console.error('gemini', model, 'failed, trying fallback:', e.message) }
    }
    if (!r.ok) throw new Error('gemini api ' + r.status + ' ' + JSON.stringify(d).slice(0, 300));
    text = ((((d.candidates || [])[0] || {}).content || {}).parts || []).map(x => x.text || '').join('');
  } else {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.OCR_MODEL || 'claude-haiku-5-5', max_tokens: 300, messages: [{ role: 'user', content: [...images.map(data => ({ type: mime === 'application/pdf' ? 'document' : 'image', source: { type: 'base64', media_type: mime, data } })), { type: 'text', text: ask }] }] }) });
    const d = await r.json();
    if (!r.ok) throw new Error('ocr api ' + r.status + ' ' + JSON.stringify(d).slice(0, 300));
    text = String((d.content && d.content[0] && d.content[0].text) || '');
  }
  const m = text.match(/\{[\s\S]*\}/); return m ? m[0] : '';
}
async function readDocument(kind, img, mime) {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.GEMINI_API_KEY) return { unavailable: true };
  const ask = OCR_P[kind] + ' Reply with ONLY compact JSON using exactly those keys. Use null for any field that is not clearly readable or if the image is not that document. Never guess digits.';
  const base = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  /* bills have small dense print, so they go to a stronger model first, with the default one as fallback */
  try { return { result: cleanOcr(kind, J(await vision([img], ask, kind === 'bill' ? [process.env.GEMINI_BILL_MODEL || 'gemini-3.8-flash', base] : [base], mime))) } }
  catch (e) { console.error('ocr failed', e.message); return { error: 'failed' } }
}
/* ---------- identity screening: documents must agree with the application (blocking); faces are compared (advisory only) ---------- */
const ID_CHECKS = process.env.ID_CHECKS !== 'off';
if (PROD && !ID_CHECKS) { console.error('FATAL: ID_CHECKS=off is for testing only.'); process.exit(1) }
const ID_LABEL = { aadhaar: 'Aadhaar', pan: 'PAN', voter: 'Voter ID', passport: 'Passport', dl: 'Driving licence' };
const nameTok = n => String(n || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(x => x.length > 1);
const nameMatch = (a, b) => { const x = nameTok(a), y = nameTok(b); if (!x.length || !y.length) return false; return x.filter(t => y.includes(t)).length >= Math.min(2, x.length, y.length) };
const b64 = u => { const m = String(u || '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/); return m && m[1].length > 200 && m[1].length < 3.5e6 ? m[1] : null };
const idOtpHash = (type, no) => hmac('idotp|' + type + '|' + normId(no));
const checkHash = (name, dob, ids, photo) => sha(JSON.stringify([nameTok(name).join(' '), String(dob || ''), (ids || []).map(x => [x && x.type, normId(x && x.no), sha(String(x && x.img || ''))]), sha(String(photo || ''))]));
async function compareFaces(photo, cards) {
  if (!process.env.GEMINI_API_KEY) return null; /* face comparison is only wired to Gemini */
  const ask = 'Image 1 is a photo of a loan applicant. Each later image is an identity card submitted by the applicant, who consented to this check. For each card, in order, say whether the portrait printed on it appears to show the same person as image 1. This only helps a human officer decide. Use "unclear" whenever the portrait is missing, small, blurred or old. Reply with ONLY JSON: {"faces":[{"result":"likely_match" or "unclear" or "mismatch","note":"short reason"}]}';
  try {
    const r = J(await vision([photo, ...cards], ask, [process.env.GEMINI_FACE_MODEL || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite']));
    return cards.map((c, i) => { const f = r && Array.isArray(r.faces) && r.faces[i] || {}; return { result: ['likely_match', 'mismatch'].includes(f.result) ? f.result : 'unclear', note: String(f.note || '').slice(0, 160) } });
  } catch (e) { console.error('face compare failed', e.message); return null }
}
async function runChecks(mob, name, dob, ids, photo) {
  const errors = [], warnings = [], docs = [], list = Array.isArray(ids) ? ids : [];
  const fail = (i, msg, needOtp) => errors.push({ i, msg, needOtp: !!needOtp });
  if (list.length !== 2 || !list[0] || !list[1] || list[0].type === list[1].type) fail(-1, 'Two different ID proofs are required.');
  const face = b64(photo); if (!face) fail(-1, 'The applicant photograph is missing or unreadable.');
  const cards = [];
  if (!errors.length) await Promise.all(list.map(async (x, i) => {
    const label = ID_LABEL[x.type], no = normId(x.no), img = b64(x.img), d = docs[i] = { type: x.type, otp: false, number: 'unread', name: 'unread', dob: 'unread' };
    if (!label || !no) return fail(i, 'ID proof ' + (i + 1) + ' is incomplete.');
    d.otp = !!(await q('SELECT 1 FROM id_otps WHERE mobile=$1 AND h=$2', [mob, idOtpHash(x.type, no)])).rows.length;
    if (!d.otp) fail(i, label + ': verify this ID with an OTP again.', true);
    if (!img) return fail(i, label + ': the photo is missing or unreadable.');
    cards[i] = img;
    const out = await readDocument(x.type, img);
    if (out.unavailable) return fail(i, label + ': automatic document checking is not configured. Please contact the branch.');
    if (out.error) return fail(i, label + ': the document could not be checked just now. Please try again in a few minutes.');
    const r = out.result || {};
    if (r.number) { d.number = r.number === no ? 'match' : 'mismatch'; if (d.number === 'mismatch') fail(i, label + ': the number on the photo is different from the number entered.') }
    else fail(i, label + ': a valid number could not be read from the photo. Upload a clear photo of your own ' + label + '.');
    if (r.name) { d.name = nameMatch(name, r.name) ? 'match' : 'mismatch'; if (d.name === 'mismatch') fail(i, label + ': the name on the document does not match the applicant name.') }
    else fail(i, label + ': the name could not be read from the photo. Upload a clearer photo.');
    if (r.dob && dob) { const s = String(r.dob); d.dob = (s.length === 4 ? String(dob).startsWith(s) : s === dob) ? 'match' : 'mismatch'; if (d.dob === 'mismatch') fail(i, label + ': the date of birth on the document does not match the application.') }
    else if (x.type === 'aadhaar' || x.type === 'pan') warnings.push(label + ': date of birth could not be read.');
  }));
  const faces = face && cards.filter(Boolean).length === 2 ? await compareFaces(face, cards) : null;
  const result = { passed: !errors.length, errors, warnings, docs, faces, at: Date.now() };
  await q('INSERT INTO id_checks(mobile,h,result,passed) VALUES($1,$2,$3,$4) ON CONFLICT(mobile,h) DO UPDATE SET result=EXCLUDED.result,passed=EXCLUDED.passed,at=now() RETURNING 1', [mob, checkHash(name, dob, list, photo), JSON.stringify(result), result.passed]);
  return result;
}

/* ---------- http ---------- */
const OCR_P = {
  aadhaar: 'This should be the front of an Indian Aadhaar card. Keys: "number" (the 12-digit Aadhaar number, digits only), "name", "dob" (YYYY-MM-DD, or YYYY if only the year is printed).',
  pan: 'This should be an Indian PAN card. Keys: "number" (10 characters like ABCDE1234F), "name", "dob" (YYYY-MM-DD).',
  voter: 'This should be an Indian Voter ID (EPIC). Keys: "number" (like ABC1234567), "name".',
  passport: 'This should be an Indian passport data page. Keys: "number" (like K1234567), "name", "dob" (YYYY-MM-DD).',
  dl: 'This should be an Indian driving licence. Keys: "number" (like RJ1420110012345, no spaces or dashes), "name", "dob" (YYYY-MM-DD).',
  bill: 'This should be a jeweller\'s bill or tax invoice from India. Keys: "gstin" (the SELLER\'s 15-character GSTIN, usually near the shop name and labelled GSTIN / GST No; never the buyer\'s GSTIN. Copy it character by character. Layout: 2 digits, 5 letters, 4 digits, 1 letter, 1 letter or digit, the letter Z, 1 letter or digit), "seller" (shop name), "invoice_no", "date" (YYYY-MM-DD).' };
/* Verhoeff checksum: every real Aadhaar number passes it, so a misread digit is caught */
const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const verhoeff = n => { let c = 0; [...n].reverse().forEach((d, i) => { c = VD[c][VP[i % 8][+d]] }); return c === 0 };
/* GSTIN: fix look-alike characters only where the layout fixes the type (digit or letter), then require the checksum */
const G36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const TO_D = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', G: '6', B: '8' }, TO_L = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 6: 'G', 8: 'B' };
function fixGstin(v) {
  const s = [...String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '')]; if (s.length !== 15) return null;
  for (const i of [0, 1, 7, 8, 9, 10]) s[i] = TO_D[s[i]] || s[i];
  for (const i of [2, 3, 4, 5, 6, 11]) s[i] = TO_L[s[i]] || s[i];
  if (s[13] === '2') s[13] = 'Z';
  const g = s.join(''); if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return null;
  let sum = 0; for (let i = 0; i < 14; i++) { const x = G36.indexOf(g[i]) * (i % 2 ? 2 : 1); sum += Math.floor(x / 36) + x % 36 }
  return G36[(36 - sum % 36) % 36] === g[14] ? g : null;
}
function cleanOcr(kind, r) {
  if (!r || typeof r !== 'object') return { error: 'unreadable' };
  const o = {}, str = (v, n) => (typeof v === 'string' && v.trim()) ? v.trim().slice(0, n) : null;
  for (const k of Object.keys(r)) if (k !== 'number' && k !== 'dob' && k !== 'name') o[k] = str(r[k] == null ? null : String(r[k]), 80);
  o.name = str(r.name, 60); o.number = r.number == null ? null : String(r.number).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const dob = str(r.dob, 10); o.dob = dob && /^(\d{4}-\d{2}-\d{2}|\d{4})$/.test(dob) ? dob : null;
  if (kind === 'aadhaar' && o.number && !(/^[2-9]\d{11}$/.test(o.number) && verhoeff(o.number))) { o.number = null; o.checksum = false }
  if (kind === 'bill' && o.gstin) { const g = fixGstin(o.gstin); if (!g) o.checksum = false; o.gstin = g }
  if (kind === 'pan' && o.number && !/^[A-Z]{5}\d{4}[A-Z]$/.test(o.number)) { o.number = null; o.checksum = false }
  return o;
}
const readBody = (req, max) => new Promise((res, rej) => { let n = 0; const ch = []; req.on('data', d => { n += d.length; if (n > max) { rej(Object.assign(new Error('too large'), { code: 413 })); req.destroy() } else ch.push(d) }); req.on('end', () => { try { res(ch.length ? JSON.parse(Buffer.concat(ch)) : {}) } catch (e) { rej(Object.assign(e, { code: 400 })) } }); req.on('error', rej) });
const send = (res, code, o) => { const s = JSON.stringify(o); res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(s) };
const PAGE = path.join(__dirname, 'public', 'index.html');
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";
const WRITE_KEYS = new Set(['aurum_cust', 'aurum_apps', 'aurum_drafts', 'aurum_roles']);

async function handle(req, res) {
  const u = new URL(req.url, 'http://x'), ip = clientIp(req);
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin'); res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', CSP); res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  const p = u.pathname, M = req.method;
  if (M === 'GET' && (p === '/' || p === '/index.html')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); return fs.createReadStream(PAGE).pipe(res) }
  if (p === '/health') { await q('SELECT 1 AS ok'); return send(res, 200, { ok: true }) }
  if (!p.startsWith('/api/')) return send(res, 404, { ok: false });
  if (limited('api:' + ip, 900, 6e4)) return send(res, 429, { ok: false, error: 'Too many requests.' });
  if (M !== 'GET') { const o = req.headers.origin; if (o) { let h = ''; try { h = new URL(o).host } catch (e) {} if (h !== req.headers.host) return send(res, 403, { ok: false, error: 'Bad origin' }) } }
  const big = p.startsWith('/api/kv/'), ocrReq = p === '/api/ocr' || p === '/api/precheck', b = M === 'GET' ? {} : await readBody(req, big ? 40e6 : p === '/api/app/letter' ? 9e6 : p === '/api/app/gold' ? 15e6 : ocrReq ? 4e6 : 2e5);

  if (p === '/api/ping') return send(res, 200, { ok: true, ltv: await getLtv(), sms: SMS !== 'none', email: MAIL !== 'none', ocr: !!(process.env.ANTHROPIC_API_KEY || process.env.GEMINI_API_KEY), dev: DEV_OTP && SMS === 'none' });
  const ses = await getSession(req);

  if (p === '/api/me') { if (!ses) return send(res, 200, { ok: true, kind: null }); let name = ''; if (ses.kind === 'staff') { const r = await q('SELECT name FROM staff WHERE id=$1', [ses.sub]); name = r.rows[0] ? r.rows[0].name : '' } return send(res, 200, { ok: true, kind: ses.kind, sub: ses.sub, role: ses.role, name }) }
  if (p === '/api/logout' && M === 'POST') { const c = cookieOf(req, 'aurum_sid'); if (c) await q('DELETE FROM sessions WHERE h=$1 RETURNING 1', [sha(c)]); res.setHeader('Set-Cookie', 'aurum_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); return send(res, 200, { ok: true }) }

  /* OTP */
  if (p === '/api/ocr' && M === 'POST') {
    if (!ses) return send(res, 401, { ok: false, error: 'Sign in or verify your mobile number first.' });
    if (!process.env.ANTHROPIC_API_KEY && !process.env.GEMINI_API_KEY) return send(res, 200, { ok: true, unavailable: true });
    if ((limited('ocr:' + ip, 40, 36e5) || limited('ocrs:' + ses.sub, 25, 36e5))) return send(res, 429, { ok: false, error: 'Too many photo reads. Please type the details.' });
    const kind = String(b.kind || ''), img = String(b.image || '');
    if (!OCR_P[kind] || !/^[A-Za-z0-9+/=]+$/.test(img) || img.length < 200 || img.length > 3.5e6) return send(res, 400, { ok: false, error: 'Bad image.' });
    const pdf = b.mime === 'application/pdf';   /* only bills may be PDF, and the content must really be one */
    if (pdf && (kind !== 'bill' || !img.startsWith('JVBER'))) return send(res, 400, { ok: false, error: 'Bad file.' });
    return send(res, 200, { ok: true, ...await readDocument(kind, img, pdf ? 'application/pdf' : 'image/jpeg') });
  }
  if (p === '/api/otp/send' && M === 'POST') { const [c, o] = await otpSend(b, ip); return send(res, c, o) }
  if (p === '/api/otp/verify' && M === 'POST') {
    if (limited('otpv:' + ip, 60, 36e5)) return send(res, 429, { ok: false, error: 'Too many attempts. Try again later.' });
    const [c, o] = await otpVerify(b);
    if (c === 200 && b.channel !== 'email') await startSession(req, res, 'pre', String(b.target).trim(), null, M30);
    return send(res, c, o);
  }

  if (p === '/api/precheck' && M === 'POST') {   /* run before a customer submits; the face result is kept for staff and not returned */
    if (!ses || !['pre', 'customer'].includes(ses.kind)) return send(res, 401, { ok: false, error: 'Your session has expired. Verify your mobile number again.' });
    if (!ID_CHECKS) return send(res, 200, { ok: true });
    if (limited('chk:' + ses.sub, 10, 36e5) || limited('chkip:' + ip, 40, 36e5)) return send(res, 429, { ok: false, error: 'Too many document checks. Try again in an hour.' });
    const r = await runChecks(ses.sub, String(b.name || ''), String(b.dob || ''), b.ids, b.photo);
    await audit(ses.sub, r.passed ? 'id.check_passed' : 'id.check_failed', ses.sub, ip, r.errors.map(e => e.msg).join(' | '));
    return send(res, 200, r.passed ? { ok: true } : { ok: false, error: r.errors[0].msg, errors: r.errors });
  }
  if (p === '/api/appcheck' && M === 'POST') {   /* KYC staff: read, or run again, the screening of an application as it is stored now */
    if (!ses || ses.kind !== 'staff' || !(await tabsOf(ses.role)).includes('kyc')) return send(res, 403, { ok: false, error: 'Not allowed.' });
    const row = (await q("SELECT j FROM docs WHERE k='aurum_apps' AND id=$1", [String(b.id || '')])).rows[0], ap = row && row.j && J(row.j);
    if (!ap || !ap.c) return send(res, 404, { ok: false, error: 'Application not found.' });
    if (!appVisible(await scopeOf(ses), ap)) return send(res, 403, { ok: false, error: OUTSIDE });
    const d = ap.docs || {};
    if (b.run) { if (limited('achk:' + ses.sub, 60, 36e5)) return send(res, 429, { ok: false, error: 'Too many checks. Try again later.' }); const r = await runChecks(ap.c.mobile, ap.c.name, ap.c.dob, d.ids, d.photo); await audit(ses.sub, 'id.check_by_staff', ap.id, ip, r.passed ? 'passed' : 'failed'); return send(res, 200, { ok: true, result: r }) }
    const c = (await q('SELECT result FROM id_checks WHERE mobile=$1 AND h=$2', [ap.c.mobile, checkHash(ap.c.name, ap.c.dob, d.ids, d.photo)])).rows[0];
    return send(res, 200, { ok: true, result: c ? J(c.result) : null });
  }

  /* OTP for Aadhaar / PAN confirmation: only to the signed-in mobile or their link-verified email; the code is never returned to the browser */
  if ((p === '/api/idotp/send' || p === '/api/idotp/verify') && M === 'POST') {
    if (!ses || !['pre', 'customer'].includes(ses.kind)) return send(res, 401, { ok: false, error: 'Your session has expired. Verify your mobile number again.' });
    const email = b.channel === 'email', mob = ses.sub, addr = String(b.email || '').trim().toLowerCase();
    if (email && !(await q('SELECT 1 FROM email_verified WHERE email=$1 AND mobile=$2', [addr, mob])).rows.length) return send(res, 400, { ok: false, error: 'Verify this email address with the link we send first.' });
    const key = 'id otp ' + mob + (email ? ' ' + addr : ''); /* spaces keep these keys apart from /api/otp targets */
    if (p === '/api/idotp/verify') {
      if (limited('idotpv:' + ip, 60, 36e5)) return send(res, 429, { ok: false, error: 'Too many attempts. Try again later.' });
      const [c, o] = !email && VERIFY ? await verifyCheck(mob, String(b.code || '')) : await otpVerify({ target: key, code: b.code, channel: 'email' });
      await audit(mob, c === 200 ? 'id.otp_verified' : 'id.otp_check_failed', mob, ip, email ? 'email' : 'sms');
      if (c === 200 && ID_LABEL[b.idType] && normId(b.idNo)) await q('INSERT INTO id_otps(mobile,h) VALUES($1,$2) ON CONFLICT(mobile,h) DO UPDATE SET at=now() RETURNING 1', [mob, idOtpHash(b.idType, b.idNo)]);
      return send(res, c, o);
    }
    if (limited('idotp:' + (email ? addr : mob), 5, 36e5) || limited('otpip:' + ip, 40, 36e5)) return send(res, 429, { ok: false, error: 'Too many codes requested. Try again in an hour.' });
    if (!email && VERIFY) { const [c, o] = await verifySend(mob); await audit(mob, c === 200 ? 'id.otp_sent' : 'id.otp_send_failed', mob, ip, 'sms'); return send(res, c, o) }
    const prev = (await q('SELECT exp::float8 AS exp FROM otps WHERE target=$1', [key])).rows[0], wait = prev ? Math.ceil((prev.exp - OTP_TTL + RESEND_GAP - Date.now()) / 1000) : 0;
    if (wait > 0) return send(res, 429, { ok: false, error: `Please wait ${wait} seconds before requesting another code.`, retryAfter: wait });
    const code = String(crypto.randomInt(100000, 1000000)); let sent = false;
    try { sent = email ? await sendMail(addr, code) : await sendSms(mob, code) } catch (e) { console.error('id otp send failed', e.message); return send(res, 502, { ok: false, error: 'Could not send the code. Please try again.' }) }
    if (!sent) { if (!(DEV_OTP && !PROD)) return send(res, 503, { ok: false, error: 'OTP delivery is not configured on the server.' }); console.log('DEV ID OTP for', email ? addr : mob, '=>', code) }
    await q('INSERT INTO otps(target,h,exp,tries) VALUES($1,$2,$3,0) ON CONFLICT(target) DO UPDATE SET h=EXCLUDED.h,exp=EXCLUDED.exp,tries=0 RETURNING 1', [key, codeHash(key, code), Date.now() + OTP_TTL]);
    await audit(mob, 'id.otp_sent', mob, ip, email ? 'email' : 'sms');
    return send(res, 200, { ok: true });
  }

  /* email verification by single-use link */
  if (p === '/api/email/send' && M === 'POST') {
    if (!ses || !['pre', 'customer'].includes(ses.kind)) return send(res, 401, { ok: false, error: 'Verify your mobile number first.' });
    const email = String(b.email || '').trim().toLowerCase();
    if (!(email.length <= 80 && /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(email))) return send(res, 400, { ok: false, error: 'Enter a valid email address.' });
    if (MAIL === 'none' && !(DEV_OTP && !PROD)) return send(res, 503, { ok: false, error: 'Email delivery is not configured on the server.' });
    const last = (await q('SELECT exp::float8 AS exp FROM email_links WHERE mobile=$1 AND email=$2 ORDER BY exp DESC LIMIT 1', [ses.sub, email])).rows[0], wait = last ? Math.ceil((last.exp - LINK_TTL + RESEND_GAP - Date.now()) / 1000) : 0;
    if (wait > 0) return send(res, 429, { ok: false, error: `Please wait ${wait} seconds before requesting another link.`, retryAfter: wait });
    if (limited('em:' + email, 5, 36e5) || limited('emm:' + ses.sub, 8, 36e5) || limited('emip:' + ip, 30, 36e5)) return send(res, 429, { ok: false, error: 'Too many verification emails requested. Try again in an hour.' });
    const tok = crypto.randomBytes(32).toString('base64url'), link = BASE_URL + '/api/email/verify?token=' + tok;
    let sent = false;
    try {
      sent = await sendEmail(email, 'Verify your email for AurumDesk Finance',
        'Confirm your email address for your AurumDesk Finance application:\n\n' + link + '\n\nThis link works once and expires in 30 minutes. If you did not request it, ignore this email.',
        '<p>Confirm your email address for your AurumDesk Finance application:</p><p><a href="' + esc(link) + '" style="background:#f28c0f;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600">Verify my email</a></p><p style="color:#666;font-size:13px">This link works once and expires in 30 minutes. If you did not request it, ignore this email.</p>');
    } catch (e) { console.error('email send failed', e.message); if (!(DEV_OTP && !PROD)) return send(res, 502, { ok: false, error: 'Could not send the email. Please try again.' }) }
    await q('DELETE FROM email_links WHERE mobile=$1 AND email=$2 RETURNING 1', [ses.sub, email]);
    await q('INSERT INTO email_links(h,email,mobile,exp) VALUES($1,$2,$3,$4) RETURNING 1', [sha(tok), email, ses.sub, Date.now() + LINK_TTL]);
    await audit(ses.sub, 'email.link_sent', email, ip);
    if (!sent) console.log('DEV email link for', email, '=>', link);
    return send(res, 200, sent ? { ok: true } : { ok: true, dev: link });
  }
  if (p === '/api/email/verify' && M === 'GET') {   /* opened from the email: shows a confirm button, so mail scanners that pre-fetch links cannot use the token up */
    const t = JSON.stringify(u.searchParams.get('token') || '').replace(/</g, '\\u003c');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Verify email - AurumDesk</title><body style="font-family:system-ui,sans-serif;background:#f6f3ec;display:grid;place-items:center;min-height:100vh;margin:0"><div style="background:#fff;padding:32px;border-radius:16px;max-width:380px;text-align:center;box-shadow:0 8px 30px #0001"><h2 style="margin:0 0 8px">AurumDesk Finance</h2><p id="m" style="color:#555">Tap the button to confirm your email address.</p><button id="b" style="background:#f28c0f;color:#fff;border:0;padding:12px 26px;border-radius:10px;font-size:16px;font-weight:600;cursor:pointer">Confirm my email</button></div><script>var T=' + t + ';document.getElementById("b").onclick=async function(){var b=this;b.disabled=true;try{var r=await fetch("/api/email/confirm",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:T})});var d=await r.json();document.getElementById("m").textContent=d.ok?"Email verified. You can close this tab and return to your application.":(d.error||"This link is invalid.");if(d.ok)b.remove();else b.disabled=false}catch(e){document.getElementById("m").textContent="Could not reach the server.";b.disabled=false}}</script>');
  }
  if (p === '/api/email/confirm' && M === 'POST') {
    if (limited('emc:' + ip, 30, 36e5)) return send(res, 429, { ok: false, error: 'Too many attempts. Try again later.' });
    const tok = String(b.token || ''); if (!/^[A-Za-z0-9_-]{40,50}$/.test(tok)) return send(res, 400, { ok: false, error: 'This link is invalid.' });
    const r = (await q('UPDATE email_links SET used=true WHERE h=$1 AND used=false AND exp>$2 RETURNING email,mobile', [sha(tok), Date.now()])).rows[0];
    if (!r) return send(res, 400, { ok: false, error: 'This link has expired or was already used. Request a new one.' });
    await q('INSERT INTO email_verified(email,mobile) VALUES($1,$2) ON CONFLICT(email,mobile) DO UPDATE SET at=now() RETURNING 1', [r.email, r.mobile]);
    await audit(r.mobile, 'email.verified', r.email, ip); return send(res, 200, { ok: true });
  }
  if (p === '/api/customer/email' && M === 'POST') {   /* a signed-in customer adds or changes their email; only an address they have verified by link is accepted */
    if (!ses || ses.kind !== 'customer') return send(res, 401, { ok: false, error: 'Please log in first.' });
    const email = String(b.email || '').trim().toLowerCase();
    if (!(email.length <= 80 && /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(email))) return send(res, 400, { ok: false, error: 'Enter a valid email address.' });
    if (!(await q('SELECT 1 FROM email_verified WHERE email=$1 AND mobile=$2', [email, ses.sub])).rows.length) return send(res, 400, { ok: false, error: 'Verify this email address with the link we send first.' });
    const cr = (await q("SELECT j FROM docs WHERE k='aurum_cust' AND id=$1", [ses.sub])).rows[0], co = cr && J(cr.j);
    if (co) { co.email = email; await upsert('aurum_cust', ses.sub, JSON.stringify(co), ses.sub) }
    for (const r of (await q("SELECT id,j,owner,status FROM docs WHERE k='aurum_apps' AND owner=$1 AND j IS NOT NULL", [ses.sub])).rows) { const a = J(r.j); if (a && a.c) { a.c.email = email; await upsert('aurum_apps', r.id, JSON.stringify(a), r.owner, r.status) } }
    await audit(ses.sub, 'customer.email_changed', email, ip); return send(res, 200, { ok: true, email });
  }
  if (p === '/api/app/gold' && M === 'POST') {
    if (!ses || ses.kind !== 'customer') return send(res, 401, { ok: false, error: 'Please log in first.' });
    if (limited('gold:' + ses.sub, 20, 36e5)) return send(res, 429, { ok: false, error: 'Too many changes. Please try again later.' });
    const row = (await q("SELECT j FROM docs WHERE k='aurum_apps' AND id=$1 AND owner=$2", [String(b.id || ''), ses.sub])).rows[0], old = row && row.j ? J(row.j) : null;
    if (!old || old.c.mobile !== ses.sub) return send(res, 404, { ok: false, error: 'Application not found.' });
    const r = changeGold(old, b, await getLtv()); if (r.error) return send(res, 400, { ok: false, error: r.error });
    const mail = await customerAction(old, r.v);
    await upsert('aurum_apps', old.id, JSON.stringify(r.v), ses.sub, r.v.status); await audit(ses.sub, 'app.gold_changed', old.id, ip, old.status + '->' + r.v.status); if (mail) mail();
    return send(res, 200, { ok: true, status: r.v.status, next: r.next });
  }
  /* the sanction letter PDF, drawn by the staff screen, goes only to the customer's link-verified address */
  if (p === '/api/app/letter' && M === 'POST') {
    if (!ses || ses.kind !== 'staff') return send(res, 401, { ok: false, error: 'Sign in first.' });
    const tabs = await tabsOf(ses.role); if (!tabs.includes('sanc') && !tabs.includes('disb')) return send(res, 403, { ok: false, error: 'Not allowed.' });
    if (limited('letter:' + ses.sub, 40, 36e5)) return send(res, 429, { ok: false, error: 'Too many emails. Please try again later.' });
    const id = String(b.id || ''), read = async () => { const r = (await q("SELECT j FROM docs WHERE k='aurum_apps' AND id=$1", [id])).rows[0]; return r && r.j ? J(r.j) : null }, a = await read();
    if (!a || !a.sanc) return send(res, 400, { ok: false, error: 'This application has no sanction letter yet.' });
    if (!appVisible(await scopeOf(ses), a)) return send(res, 403, { ok: false, error: OUTSIDE });
    const pdf = Buffer.from(String(b.pdf || ''), 'base64');
    if (pdf.length < 500 || pdf.length > 6e6 || pdf.subarray(0, 5).toString() !== '%PDF-') return send(res, 400, { ok: false, error: 'The letter could not be read as a PDF.' });
    const to = String(a.c.email || '').trim().toLowerCase(), mob = a.c.mobile;
    if (!to || !(await q('SELECT 1 FROM email_verified WHERE email=$1 AND mobile=$2', [to, mob])).rows.length) return send(res, 200, { ok: true, sent: false, reason: 'The customer has no verified email, so the letter was not emailed.' });
    if (MAIL === 'none' && !(DEV_OTP && !PROD)) return send(res, 200, { ok: true, sent: false, reason: 'Email is not set up on the server, so the letter was not emailed.' });
    const signed = !!a.sanc.accepted, what = signed ? 'signed sanction letter' : 'sanction letter';
    const text = 'Your ' + what + ' for application ' + id + ' is attached as a PDF.' + (signed ? '' : ' Please read it, then sign it on your account or at the branch.') + '\n\n' + BASE_URL + '/#login\n\nAurumDesk Finance never asks for your PIN or a one-time code by email.';
    try { if (!(await sendEmail(to, 'Your ' + what + ' - ' + id, text, undefined, [{ filename: 'sanction-letter-' + id + '.pdf', content: pdf }]))) console.log('DEV email to', to, '=> sanction letter PDF', pdf.length, 'bytes') }
    catch (e) { console.error('letter email failed', e.message); await audit(ses.sub, 'letter.email_failed', id, ip); return send(res, 502, { ok: false, error: 'The email could not be sent. Please try again.' }) }
    const v = await read(); if (v) { (v.log = v.log || []).unshift({ t: Date.now(), who: 'System', txt: 'Emailed the ' + what + ' PDF to the customer' }); await upsert('aurum_apps', id, JSON.stringify(v), v.c.mobile, v.status) }
    await audit(ses.sub, 'letter.emailed', id, ip); return send(res, 200, { ok: true, sent: true });
  }
  if (p === '/api/email/status' && M === 'GET') {
    if (!ses || !['pre', 'customer'].includes(ses.kind)) return send(res, 200, { ok: true, verified: false });
    const e = String(u.searchParams.get('email') || '').trim().toLowerCase();
    return send(res, 200, { ok: true, verified: !!(await q('SELECT 1 FROM email_verified WHERE email=$1 AND mobile=$2', [e, ses.sub])).rows.length });
  }

  /* customer accounts */
  if (p === '/api/check' && M === 'GET') { if (limited('chk:' + ip, 30, 36e5)) return send(res, 429, { ok: false }); const m = u.searchParams.get('mobile') || ''; const r = await q('SELECT 1 FROM customers WHERE mobile=$1', [m]); return send(res, 200, { ok: true, exists: r.rows.length > 0 }) }
  if (p === '/api/idcheck' && M === 'POST') { if (limited('idc:' + ip, 120, 36e5)) return send(res, 429, { ok: false }); const nos = (Array.isArray(b.nos) ? b.nos : []).slice(0, 4).map(normId), mob = ses && ['pre', 'customer'].includes(ses.kind) ? ses.sub : '', out = []; for (const n of nos) { const r = n ? await q('SELECT mobile FROM idreg WHERE h=$1', [hmac('id|' + n)]) : { rows: [] }; out.push(!!(r.rows[0] && r.rows[0].mobile !== mob)) } return send(res, 200, { ok: true, taken: out }) }
  if (p === '/api/customer/register' && M === 'POST') {
    if (!ses || ses.kind !== 'pre') return send(res, 401, { ok: false, error: 'Verify your mobile number first.' });
    if (!pinOk(b.pin)) return send(res, 400, { ok: false, error: 'Choose a 4-digit PIN that is not easy to guess.' });
    const r = await q('INSERT INTO customers(mobile,pin_hash) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING mobile', [ses.sub, await hashPw(b.pin)]);
    if (!r.rows.length) return send(res, 409, { ok: false, error: 'This mobile number is already registered. Please log in.' });
    await q('DELETE FROM sessions WHERE h=$1 RETURNING 1', [sha(cookieOf(req, 'aurum_sid'))]); await startSession(req, res, 'customer', ses.sub, null, H8);
    await audit(ses.sub, 'customer.register', ses.sub, ip); return send(res, 200, { ok: true });
  }
  if (p === '/api/customer/login' && M === 'POST') {
    const m = String(b.mobile || ''), pin = String(b.pin || '');
    if (limited('cl:' + ip, 30, 6e5)) return send(res, 429, { ok: false, error: 'Too many attempts. Try again later.' });
    const r = (await q('SELECT pin_hash,fails,locked_until FROM customers WHERE mobile=$1', [m])).rows[0];
    if (r && r.locked_until && new Date(r.locked_until) > new Date()) return send(res, 429, { ok: false, error: 'Account locked for a few minutes after too many wrong PINs.' });
    const good = r ? await checkPw(pin, r.pin_hash) : (await checkPw(pin, DUMMY), false);
    if (!good) { if (r) { await q("UPDATE customers SET fails=fails+1, locked_until=CASE WHEN fails+1>=5 THEN now()+interval '15 minutes' ELSE locked_until END WHERE mobile=$1 RETURNING 1", [m]); await q('UPDATE customers SET fails=0 WHERE mobile=$1 AND fails>=5 RETURNING 1', [m]) } await audit(m, 'customer.login_failed', m, ip); return send(res, 401, { ok: false, error: r ? 'Incorrect PIN — these credentials do not match this account.' : 'No account found for this mobile number. Apply for a gold loan to create one.' }) }
    await q('UPDATE customers SET fails=0,locked_until=NULL WHERE mobile=$1 RETURNING 1', [m]); await startSession(req, res, 'customer', m, null, H8); await audit(m, 'customer.login', m, ip); return send(res, 200, { ok: true });
  }

  /* staff accounts */
  if (p === '/api/staff/login' && M === 'POST') {
    const id = String(b.id || '').trim().toUpperCase(), pw = String(b.password || '');
    if (limited('sl:' + ip, 30, 6e5)) return send(res, 429, { ok: false, error: 'Too many attempts. Try again later.' });
    const r = (await q('SELECT id,name,role,pw_hash,active,locked_until FROM staff WHERE id=$1', [id])).rows[0];
    if (r && r.locked_until && new Date(r.locked_until) > new Date()) return send(res, 429, { ok: false, error: 'Account locked for 15 minutes after too many wrong passwords.' });
    const good = r ? await checkPw(pw, r.pw_hash) : (await checkPw(pw, DUMMY), false);
    if (!good) { if (r) { await q("UPDATE staff SET fails=fails+1, locked_until=CASE WHEN fails+1>=5 THEN now()+interval '15 minutes' ELSE locked_until END WHERE id=$1 RETURNING 1", [id]); await q('UPDATE staff SET fails=0 WHERE id=$1 AND fails>=5 RETURNING 1', [id]) } await audit(id, 'staff.login_failed', id, ip); return send(res, 401, { ok: false, error: 'Incorrect employee ID or password.' }) }
    if (!r.active) return send(res, 403, { ok: false, error: 'This account is disabled. Contact your branch admin.' });
    await q('UPDATE staff SET fails=0,locked_until=NULL WHERE id=$1 RETURNING 1', [id]); await startSession(req, res, 'staff', id, r.role, H8); await audit(id, 'staff.login', id, ip);
    return send(res, 200, { ok: true, user: { id: r.id, name: r.name, role: r.role, branch: (await scopeOf({ sub: r.id, role: r.role })).branch } });
  }
  if (p.startsWith('/api/staff')) {
    if (!ses || ses.kind !== 'staff') return send(res, 401, { ok: false, error: 'Sign in first.' });
    const tabs = await tabsOf(ses.role), sc = await scopeOf(ses);
    if (p === '/api/staff/assign' && M === 'POST') {
      if (!sc.central) return send(res, 403, { ok: false, error: 'Only an admin for all branches can assign applications.' });
      const id = String(b.id || ''), officer = String(b.officer || '').toUpperCase();
      const row = (await q("SELECT j FROM docs WHERE k='aurum_apps' AND id=$1", [id])).rows[0], a = row && row.j && J(row.j);
      if (!a || !a.c) return send(res, 404, { ok: false, error: 'Application not found.' });
      if (!['submitted', 'docs_requested'].includes(a.status)) return send(res, 400, { ok: false, error: 'Only applications waiting for KYC can be assigned.' });
      let who = null;
      if (officer) {
        who = (await q('SELECT id,name,role,active,branch FROM staff WHERE id=$1', [officer])).rows[0];
        if (!who || !who.active || who.role === 'admin' || !(await tabsOf(who.role)).includes('kyc')) return send(res, 400, { ok: false, error: 'Choose an active KYC officer.' });
        if (who.branch && who.branch !== a.c.branchId) return send(res, 400, { ok: false, error: 'That officer belongs to another branch.' });
        a.assignedTo = who.id; a.assignedAt = Date.now();
      } else { delete a.assignedTo; delete a.assignedAt }
      (a.log = a.log || []).unshift({ t: Date.now(), who: sc.id, txt: who ? 'Assigned for KYC to ' + who.name + ' (' + who.id + ')' : 'KYC assignment removed' });
      await upsert('aurum_apps', id, JSON.stringify(a), a.c.mobile, a.status); await audit(ses.sub, 'app.assign', id, ip, officer || 'none');
      return send(res, 200, { ok: true });
    }
    if (p === '/api/staff' && M === 'POST') {
      if (!tabs.includes('staff')) return send(res, 403, { ok: false, error: 'Not allowed.' });
      const name = String(b.name || '').trim(), role = String(b.role || ''), pw = b.password;
      if (!/^[A-Za-z][A-Za-z .'-]{2,59}$/.test(name)) return send(res, 400, { ok: false, error: 'Enter the staff member\'s full name (letters only).' });
      if (!pwOk(pw)) return send(res, 400, { ok: false, error: 'Password must be at least 8 characters.' });
      if (!(await tabsOf(role)).length) return send(res, 400, { ok: false, error: 'Choose a valid role.' });
      /* admins are appointed by head office; a branch admin adds other staff to their own branch only */
      if (sc.branch && role === 'admin') return send(res, 403, { ok: false, error: 'Only an admin for all branches can create an admin.' });
      const branch = sc.branch || String(b.branch || '') || null;
      if (branch && !BRANCH_ID.test(branch)) return send(res, 400, { ok: false, error: 'Choose a valid branch.' });
      const pre = { kyc: 'KYC', lm: 'APR', admin: 'ADM' }[role] || 'STF'; let id = '';
      for (let i = 0; i < 20; i++) { id = pre + '-' + String(Math.floor(1000 + Math.random() * 8999)); const r = await q('INSERT INTO staff(id,name,role,pw_hash,branch) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id', [id, name, role, await hashPw(pw), branch]); if (r.rows.length) break; id = '' }
      if (!id) return send(res, 500, { ok: false, error: 'Try again.' });
      await refreshStaffDoc(); await audit(ses.sub, 'staff.create', id, ip, role); return send(res, 200, { ok: true, id });
    }
    const m = p.match(/^\/api\/staff\/([A-Z]{3}-\d{4})$/);
    if (m && M === 'PATCH') {
      if (!tabs.includes('staff')) return send(res, 403, { ok: false, error: 'Not allowed.' });
      if (sc.branch) { const t = (await q('SELECT branch,role FROM staff WHERE id=$1', [m[1]])).rows[0]; if (!t || t.branch !== sc.branch) return send(res, 403, { ok: false, error: 'That account is not in your branch.' }); if (t.role === 'admin' && m[1] !== ses.sub) return send(res, 403, { ok: false, error: 'Only an admin for all branches can change an admin account.' }) }
      if (typeof b.active === 'boolean') { if (m[1] === ses.sub && !b.active) return send(res, 400, { ok: false, error: 'You cannot disable your own account.' }); await q('UPDATE staff SET active=$2 WHERE id=$1 RETURNING 1', [m[1], b.active]); if (!b.active) await q("DELETE FROM sessions WHERE kind='staff' AND sub=$1 RETURNING 1", [m[1]]) }
      if (b.password !== undefined) { if (!pwOk(b.password)) return send(res, 400, { ok: false, error: 'Password must be at least 8 characters.' }); await q('UPDATE staff SET pw_hash=$2,fails=0,locked_until=NULL WHERE id=$1 RETURNING 1', [m[1], await hashPw(b.password)]); await q("DELETE FROM sessions WHERE kind='staff' AND sub=$1 AND h<>$2 RETURNING 1", [m[1], sha(cookieOf(req, 'aurum_sid'))]) }
      await refreshStaffDoc(); await audit(ses.sub, 'staff.update', m[1], ip, b.active !== undefined ? 'active=' + b.active : 'password'); return send(res, 200, { ok: true });
    }
    if (p === '/api/staff/ltv' && M === 'POST') {
      if (!sc.central) return send(res, 403, { ok: false, error: 'Only an admin for all branches can change the lending percentages.' });
      if (!ltvOk(b.ltv)) return send(res, 400, { ok: false, error: 'Each percentage must be a whole number from ' + LTV_MIN + ' up to ' + LTV_MAX.join(', ') + ', and must not rise as the loan gets larger.' });
      const was = await getLtv(); await upsert('aurum_ltv', '_', JSON.stringify(b.ltv)); await audit(ses.sub, 'ltv.update', '_', ip, was.join('/') + ' -> ' + b.ltv.join('/'));
      return send(res, 200, { ok: true, ltv: b.ltv });
    }
    if (p === '/api/staff/customer' && M === 'POST') {
      if (!tabs.includes('cust')) return send(res, 403, { ok: false, error: 'Not allowed.' });
      const mob = String(b.mobile || ''); if (!/^[6-9]\d{9}$/.test(mob) || !pinOk(b.pin)) return send(res, 400, { ok: false, error: 'Enter a valid mobile number and a 4-digit PIN that is not easy to guess.' });
      if (!(await custAllowed(sc, mob))) return send(res, 403, { ok: false, error: 'That customer belongs to another branch.' });
      await q('INSERT INTO customers(mobile,pin_hash) VALUES($1,$2) ON CONFLICT(mobile) DO UPDATE SET pin_hash=EXCLUDED.pin_hash,fails=0,locked_until=NULL RETURNING 1', [mob, await hashPw(b.pin)]);
      await q("DELETE FROM sessions WHERE kind='customer' AND sub=$1 RETURNING 1", [mob]); await audit(ses.sub, 'customer.pin_set', mob, ip); return send(res, 200, { ok: true });
    }
    return send(res, 404, { ok: false });
  }

  /* public contact form */
  if (p === '/api/public/msg' && M === 'POST') {
    if (limited('msg:' + ip, 10, 36e5)) return send(res, 429, { ok: false });
    const ref = String(b.ref || '').slice(0, 20); if (!/^(GR|CC)\d{5,10}$/.test(ref)) return send(res, 400, { ok: false });
    const o = { ref, kind: String(b.kind || '').slice(0, 20), name: String(b.name || '').slice(0, 80), mobile: String(b.mobile || '').slice(0, 15), text: String(b.text || '').slice(0, 2000), at: Date.now() };
    await upsert('aurum_msgs', ref, JSON.stringify(o)); return send(res, 200, { ok: true });
  }

  /* data sync (access controlled) */
  if (p === '/api/sync' && M === 'GET') {
    if (!ses) return send(res, 401, { ok: false });
    const since = Math.max(0, (+u.searchParams.get('since') || 0)), tomb = since ? '' : ' AND j IS NOT NULL';
    let rows;
    if (ses.kind === 'staff') {
      const sc = await scopeOf(ses);
      rows = (await q("SELECT k,id,j,u::float8 AS u,branch,assignee FROM docs WHERE u>$1" + tomb + " AND k IN ('aurum_cust','aurum_apps','aurum_roles','aurum_staff') ORDER BY u", [since])).rows;
      if (sc.branch || sc.officer) {
        const mine = new Set((await q("SELECT owner,branch,assignee FROM docs WHERE k='aurum_apps' AND j IS NOT NULL")).rows.filter(r => canSee(sc, r.branch, r.assignee)).map(r => r.owner));
        rows = rows.map(r => {
          const seen = r.j === null || (r.k === 'aurum_apps' ? canSee(sc, r.branch, r.assignee) : r.k === 'aurum_cust' ? mine.has(r.id) : true);
          return seen ? r : since ? { k: r.k, id: r.id, j: null, u: r.u } : null;
        }).filter(Boolean);
      }
      const mm = (await q("SELECT max(u)::float8 AS u FROM docs WHERE k='aurum_msgs'")).rows[0];
      if (!sc.branch && !sc.officer && mm && mm.u > since) { const all = (await q("SELECT j FROM docs WHERE k='aurum_msgs' AND j IS NOT NULL ORDER BY u DESC LIMIT 500")).rows.map(r => J(r.j)); rows.push({ k: 'aurum_msgs', id: '_', j: JSON.stringify(all), u: mm.u }) }
    } else if (ses.kind === 'customer') {
      rows = (await q("SELECT k,id,j,u::float8 AS u FROM docs WHERE u>$1" + tomb + " AND ((k='aurum_cust' AND id=$2) OR (k='aurum_apps' AND owner=$2) OR (k='aurum_drafts' AND id=$2)) ORDER BY u", [since, ses.sub])).rows;
    } else {
      rows = (await q("SELECT k,id,j,u::float8 AS u FROM docs WHERE u>$1" + tomb + " AND k='aurum_drafts' AND id=$2 ORDER BY u", [since, ses.sub])).rows;
    }
    const t = rows.reduce((m, r) => Math.max(m, +r.u), since);
    return send(res, 200, { t, ltv: await getLtv(), rows: rows.map(r => ({ k: r.k, id: r.id, j: r.j })) });
  }
  const m = p.match(/^\/api\/kv\/([a-z_]+)$/);
  if (m && M === 'POST') {
    const k = m[1]; if (!ses) return send(res, 401, { ok: false, error: 'Sign in first.' }); if (!WRITE_KEYS.has(k)) return send(res, 403, { ok: false, error: 'Not allowed.' });
    const tabs = ses.kind === 'staff' ? await tabsOf(ses.role) : [], deny = (c, e, id) => send(res, c, { ok: false, error: e, id });
    const sc = ses.kind === 'staff' ? await scopeOf(ses) : null;
    for (const [id, v] of Object.entries(b.set || {})) {
      if (k === 'aurum_roles') { if (!tabs.includes('staff') || sc.branch || id !== '_' || !Array.isArray(v)) return deny(403, 'Not allowed.', id); await upsert(k, id, JSON.stringify(v)); await audit(ses.sub, 'roles.update', id, ip); continue }
      if (k === 'aurum_drafts') { if (!['customer', 'pre'].includes(ses.kind) || id !== ses.sub) return deny(403, 'Not allowed.', id); await upsert(k, id, JSON.stringify(v), id); continue }
      if (k === 'aurum_cust') {
        const own = ses.kind === 'customer' && id === ses.sub, staffOk = ses.kind === 'staff' && tabs.includes('cust');
        if (!(own || staffOk) || !v || v.mobile !== id) return deny(403, 'Not allowed.', id);
        if (staffOk && !(await custAllowed(sc, id))) return deny(403, 'That customer belongs to another branch.', id);
        delete v.pinHash; const ids = (Array.isArray(v.ids) ? v.ids : []).map(normId).filter(Boolean);
        for (const n of ids) { if (/^X{4,}.{4}$/.test(n)) continue; /* already masked: registered when first sent in full */ const h = hmac('id|' + n), r = await q('INSERT INTO idreg(h,mobile) VALUES($1,$2) ON CONFLICT(h) DO UPDATE SET mobile=idreg.mobile RETURNING mobile', [h, id]); if (r.rows[0].mobile !== id) return deny(409, 'One of these ID numbers is already registered with another customer.', id) }
        v.ids = [...new Set(ids.map(mask))]; await upsert(k, id, JSON.stringify(v), id); continue;
      }
      if (k === 'aurum_apps') {
        if (!['customer', 'staff'].includes(ses.kind)) return deny(403, 'Not allowed.', id);
        const old = (await q("SELECT j FROM docs WHERE k='aurum_apps' AND id=$1", [id])).rows[0], oj = old && old.j ? J(old.j) : null;
        const why = id !== (v && v.id) ? 'id mismatch' : appPolicy(ses, oj, v, tabs) || branchPolicy(sc, oj, v); if (why) { await audit(ses.sub, 'app.denied', id, ip, why); return deny(403, why, id) }
        if (ID_CHECKS && ses.kind === 'customer' && !oj) { const d = v.docs || {}; if (!(await q('SELECT 1 FROM id_checks WHERE mobile=$1 AND h=$2 AND passed', [ses.sub, checkHash(v.c.name, v.c.dob, d.ids, d.photo)])).rows.length) { await audit(ses.sub, 'app.denied', id, ip, 'identity checks not passed'); return deny(403, 'These documents have not passed the identity checks.', id) } }
        /* the assignment is set only by the assign endpoint, never by a saved copy of the record */
        delete v.assignedTo; delete v.assignedAt;
        if (oj && oj.assignedTo && oj.c.branchId === v.c.branchId) { v.assignedTo = oj.assignedTo; v.assignedAt = oj.assignedAt }
        const mail = await customerAction(oj, v);
        await upsert(k, id, JSON.stringify(v), v.c.mobile, v.status); await audit(ses.sub, 'app.write', id, ip, (oj ? oj.status : 'new') + '->' + v.status); if (mail) mail(); continue;
      }
    }
    for (const id of b.del || []) {
      if (k === 'aurum_apps' && ses.kind === 'staff' && tabs.includes('staff')) { const o = (await q("SELECT branch,assignee FROM docs WHERE k='aurum_apps' AND id=$1", [String(id)])).rows[0]; if (o && !canSee(sc, o.branch, o.assignee)) return deny(403, OUTSIDE, String(id)); await upsert(k, String(id), null, null, null); await audit(ses.sub, 'app.delete', String(id), ip); continue }
      if (k === 'aurum_drafts' && ['customer', 'pre'].includes(ses.kind) && String(id) === ses.sub) { await upsert(k, String(id), null, null, null); continue }
      return deny(403, 'Not allowed.', String(id));
    }
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { ok: false });
}

/* ---------- start ---------- */
async function bootstrap() {
  await q(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  const n = (await q('SELECT count(*)::int AS n FROM staff')).rows[0].n;
  if (!n) {
    if (DEMO) { for (const [id, nm, role, pw] of [['KYC-0142', 'Asha Verma', 'kyc', '1111'], ['APR-0217', 'Rohit Mehra', 'lm', '2222'], ['ADM-0001', 'Neha Kapoor', 'admin', '9999']]) await q('INSERT INTO staff(id,name,role,pw_hash) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING 1', [id, nm, role, await hashPw(pw)]); console.log('Demo staff created (testing only).') }
    else {
      let pw = process.env.ADMIN_PASSWORD, gen = false; if (!pw) { if (PROD) { console.error('FATAL: set ADMIN_PASSWORD (10+ characters) for the first start.'); process.exit(1) } pw = crypto.randomBytes(9).toString('base64url'); gen = true }
      if (pw.length < 10) { console.error('FATAL: ADMIN_PASSWORD must be at least 10 characters.'); process.exit(1) }
      await q('INSERT INTO staff(id,name,role,pw_hash) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING 1', ['ADM-0001', 'Admin', 'admin', await hashPw(pw)]);
      console.log('First admin created: ADM-0001' + (gen ? '  password: ' + pw + '   (shown once; change it after signing in)' : ' (password from ADMIN_PASSWORD)'));
    }
  }
  await refreshStaffDoc();
  setInterval(() => q('DELETE FROM sessions WHERE exp<now() RETURNING 1').catch(() => {}), 36e5).unref();
}
bootstrap().then(() => {
  http.createServer((req, res) => handle(req, res).catch(e => { console.error(e); if (!res.headersSent) send(res, e && e.code === 413 ? 413 : e && e.code === 400 ? 400 : 500, { ok: false, error: e && e.code === 413 ? 'Upload too large.' : 'Server error' }) })).listen(PORT, () => console.log(`AurumDesk running on http://localhost:${PORT} (SMS: ${SMS}, email: ${MAIL})`));
}).catch(e => { console.error('Startup failed:', e.message); process.exit(1) });
