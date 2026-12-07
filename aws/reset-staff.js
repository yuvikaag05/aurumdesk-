// Creates or resets staff logins with new random passwords (shown once). Also unlocks them.
// On the server, from ~/aurumdesk:
//   the three branch accounts:  docker compose exec -T app node - team < aws/reset-staff.js
//   one existing account:       docker compose exec -T app node - ADM-0001 < aws/reset-staff.js
const crypto = require('crypto'), { Pool } = require(process.env.PG_DRIVER || 'pg');
const db = new Pool({ connectionString: process.env.DATABASE_URL });
const TEAM = { 'ADM-0001': ['Branch Admin', 'admin'], 'KYC-0142': ['KYC Officer', 'kyc'], 'APR-0217': ['Appraiser', 'lm'] };
const newPassword = () => crypto.randomBytes(18).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 12).padEnd(12, '7');

async function setPassword(id) {
  const pw = newPassword(), salt = crypto.randomBytes(16), key = crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
  const hash = 's1$' + salt.toString('base64') + '$' + key.toString('base64');
  let n = (await db.query('UPDATE staff SET pw_hash=$2,fails=0,locked_until=NULL,active=true WHERE id=$1', [id, hash])).rowCount;
  if (!n && TEAM[id]) n = (await db.query('INSERT INTO staff(id,name,role,pw_hash) VALUES($1,$2,$3,$4)', [id, TEAM[id][0], TEAM[id][1], hash])).rowCount;
  if (!n) return null;
  await db.query("DELETE FROM sessions WHERE kind='staff' AND sub=$1", [id]);
  await db.query("INSERT INTO audit(actor,action,target) VALUES('server-console','staff.password_reset',$1)", [id]);
  return pw;
}

(async () => {
  const arg = String(process.argv[2] || 'ADM-0001'), done = [];
  for (const id of arg.toLowerCase() === 'team' ? Object.keys(TEAM) : [arg.toUpperCase()]) { const pw = await setPassword(id); if (pw) done.push([id, pw]) }
  const staff = (await db.query('SELECT id,name,role,active FROM staff ORDER BY created,id')).rows;
  // the portal reads its staff list from this document
  await db.query("INSERT INTO docs(k,id,j,u) VALUES('aurum_staff','_',$1,nextval('docs_clock')) ON CONFLICT(k,id) DO UPDATE SET j=EXCLUDED.j,u=EXCLUDED.u",
    [JSON.stringify(staff.map(r => ({ id: r.id, name: r.name, role: r.role, active: r.active })))]);
  console.log('Staff accounts:');
  staff.forEach(r => console.log('  ' + r.id + '  ' + r.role + '  ' + (r.active ? 'active' : 'disabled') + '  ' + r.name));
  if (!done.length) console.log('\nNo account called ' + arg + '. Use one of the IDs above, or "team".');
  else { console.log('\nWrite these down now, they are not shown again:'); done.forEach(([id, pw]) => console.log('  ' + id + '  /  ' + pw)) }
  await db.end();
})().catch(e => { console.error('Failed:', e.message); process.exit(1) });
