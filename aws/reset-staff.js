// Creates or resets staff logins with new random passwords (shown once). Also unlocks them.
// On the server, from ~/aurumdesk:
//   only the accounts that do not exist yet:  docker compose exec -T app node - new < aws/reset-staff.js
//   all standard accounts (new passwords):    docker compose exec -T app node - team < aws/reset-staff.js
//   one existing account:                     docker compose exec -T app node - ADM-0001 < aws/reset-staff.js
// An account without a branch sees every branch (ADM-0001 is head office).
const crypto = require('crypto'), { Pool } = require(process.env.PG_DRIVER || 'pg');
const db = new Pool({ connectionString: process.env.DATABASE_URL });
const TEAM = { // id: name, role, branch
  'ADM-0001': ['Head Office Admin', 'admin'], 'KYC-0142': ['KYC Officer', 'kyc'], 'APR-0217': ['Appraiser', 'lm'],
  'BRA-0001': ['Gopalpura Admin', 'admin', 'b1'], 'BRA-0002': ['Malviya Nagar Admin', 'admin', 'b2'], 'BRA-0003': ['Vaishali Nagar Admin', 'admin', 'b3'],
};
const newPassword = () => crypto.randomBytes(18).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 12).padEnd(12, '7');

async function setPassword(id) {
  const pw = newPassword(), salt = crypto.randomBytes(16), key = crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
  const hash = 's1$' + salt.toString('base64') + '$' + key.toString('base64');
  let n = (await db.query('UPDATE staff SET pw_hash=$2,fails=0,locked_until=NULL,active=true WHERE id=$1', [id, hash])).rowCount;
  if (!n && TEAM[id]) n = (await db.query('INSERT INTO staff(id,name,role,pw_hash,branch) VALUES($1,$2,$3,$4,$5)', [id, TEAM[id][0], TEAM[id][1], hash, TEAM[id][2] || null])).rowCount;
  if (!n) return null;
  await db.query("DELETE FROM sessions WHERE kind='staff' AND sub=$1", [id]);
  await db.query("INSERT INTO audit(actor,action,target) VALUES('server-console','staff.password_reset',$1)", [id]);
  return pw;
}

(async () => {
  const arg = String(process.argv[2] || 'ADM-0001'), done = [];
  const mode = arg.toLowerCase();
  await db.query('ALTER TABLE staff ADD COLUMN IF NOT EXISTS branch text');
  // the first admin account has no branch, so it is the head office account
  await db.query("UPDATE staff SET name='Head Office Admin' WHERE id='ADM-0001' AND name='Branch Admin' AND branch IS NULL");
  const have = new Set((await db.query('SELECT id FROM staff')).rows.map(r => r.id));
  const ids = mode === 'team' ? Object.keys(TEAM) : mode === 'new' ? Object.keys(TEAM).filter(i => !have.has(i)) : [arg.toUpperCase()];
  for (const id of ids) { const pw = await setPassword(id); if (pw) done.push([id, pw]) }
  const staff = (await db.query('SELECT id,name,role,active,branch FROM staff ORDER BY created,id')).rows;
  // the portal reads its staff list from this document
  await db.query("INSERT INTO docs(k,id,j,u) VALUES('aurum_staff','_',$1,nextval('docs_clock')) ON CONFLICT(k,id) DO UPDATE SET j=EXCLUDED.j,u=EXCLUDED.u",
    [JSON.stringify(staff.map(r => ({ id: r.id, name: r.name, role: r.role, active: r.active, branch: r.branch || null })))]);
  console.log('Staff accounts:');
  staff.forEach(r => console.log('  ' + r.id + '  ' + r.role + '  ' + (r.branch || 'all branches') + '  ' + (r.active ? 'active' : 'disabled') + '  ' + r.name));
  if (!done.length) console.log(mode === 'new' ? '\nAll standard accounts already exist; nothing was changed.' : '\nNo account called ' + arg + '. Use one of the IDs above, "new" or "team".');
  else { console.log('\nWrite these down now, they are not shown again:'); done.forEach(([id, pw]) => console.log('  ' + id + '  /  ' + pw)) }
  await db.end();
})().catch(e => { console.error('Failed:', e.message); process.exit(1) });
