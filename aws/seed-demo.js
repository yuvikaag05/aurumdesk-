// Adds clearly marked DUMMY customers and applications at every stage, so the staff portal has something to show.
// No SMS or email is sent, and the dummy customers cannot sign in.
// On the server, from ~/aurumdesk:
//   add:     docker compose exec -T app node - < aws/seed-demo.js
//   remove:  docker compose exec -T app node - --remove < aws/seed-demo.js
const { Pool } = require(process.env.PG_DRIVER || 'pg');
const db = new Pool({ connectionString: process.env.DATABASE_URL });
const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAC0APADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD2yiiiuM1CiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKjnuILWFpriaOGJfvPIwVR9SaS3uYLuETW08c0TdHjcMp/EUXGS0VXXULJ7xrNbu3a6X70IkBcf8AAc5qaSRIo2kkdUjQFmZjgADqSaLrcB1FUrfWNLu5hDbalZzSt0SOdWY/gDV2hO4BRTZJEijaSR1SNAWZmOAAOpJrP/4SHRP+gxp//gUn+NJtLcLM0qKhtrq3vIfOtbiKeInG+Jwy5+opsOoWVxcyW0F3byzx53xJKGZcHByAcjmncCxRUF1fWliiveXUFujHAaaQICfTmplZXUMpDKwyCDkEUALRVG41nS7SZobnUrOGVfvJJOqsPwJq4jpLGskbq6MAVZTkEHuDQmnsA6iqM2t6TbTNDPqllFKhwyPcIrD6gmo/+Eh0T/oMaf8A+BSf40uZdwszSopqOsiK6MGRhkMDkEetUo9c0iaVYotUsXkY7VRbhCSfQDNO62Av0UUUCCiiigAooooAKKKKACiiigAooooA5zx5/wAiZqH0T/0Na434ea3Jpt+NLu8rb3o3wFugfpx9cY+orsvHn/Imah9E/wDQ1rk5dBbUvhvpt/bAi8sld1K9WTeSR9R1H0965pNxqOa6W+42VnBRfV/5FvTv+Sv33+43/oC1V8Qm88XeNf7BhuPJtLY88cAgfMxHc84H/wBc1U8FahLqnj37ZPjzZIG347kKBn8cVYe8Twr8Tbq4vgy2tzuPmbc4V+c4HUAjH4VCs4wT21/4A9bya3LurfDO0g02WbTLu5N1EC4WZlIfA6DAGD71sfD/AFufWNDdLuRpLi1fYZG5LKRkEnueo/CrWs+L9GstJnli1C2uJWQrHFDIHLMRxkDoPc1jfC+xkh0e6u3UhbiUBMjqFHX8yR+FawSVVqO1iJXcE2dVr/8AyLmp/wDXrL/6Ca8u8MaB4c1PS2n1bVvslwJSoj+0xx/LgYOGGfWvUdf/AORc1P8A69Zf/QTXnXg/wXp3iDRnvLue6SQTNGBE6gYAB7qfWpqRcquivp+pUXaG/UXwYVsPHs9jpt21zYMHBcdGAGQT2ODxn3461Z8N3tpY/EHXZLu6ht0ZpQGmkCAnzBxk12mheGNM8PI32KNjK4w80p3Owz09APoB0rz3T/D9p4i8c63bXckyJHLLIDCwBz5mO4PrS5ZQcEtXqF1JSb8jU+JGqaffaPaJZ31rcOtxkrDMrkDaeeDWl4u1ufR/B9klpIY7i5RIw69VXbkkHseg/GuY8aeD9P8ADmnW9xZzXTvJNsImZSMYJ7KPStjx/ZSzeFNKu41JW3Ch8DoGUc/mAPxqZOXLUfXQaS5o/MbpHwztJ9Nim1K7uftEqhysJUBQR05Byfeq2gNe+EPGq6DNcGazuT8vHBJHysB2ORg//qrrNG8X6NfaVDLLqFvbzKgWSKaQIQwHOM4yPcVyC3cfin4nWtxYgtbW+0+ZtIyqc5PpknH5Vo1CNSPs+/4EpycHzf0zd8R+BtMuv7R1d57sXBjaXarrtyF9Nuccetc34N8G6d4i0mW7u5rpJEnMYETKBgAHup9a9K1r/kBah/17Sf8AoJrlvhf/AMi3cf8AX03/AKCtCpQ9q1bp+oc0uS/mZvjGW6vNW07wlYTMkIRFcsfvHtux1AAz9foKtzfCyw+wlYL+5+1hRh32+WW/3QMgH68e9UfFUjaD8Q7LWJUZraQKSQPQbWA9wMH8a7GbxdoENibv+1Ld027giODIfQbOufqOO9TFQkpOpvd/8AbclZR2sc/8OtXu5VvNGvnZ5LM/uyxyVAOCufQHGPrXd15x8N4ZbvVtW1hk2xyEqPTczbiB9OPzFej1vSbdOLluZzspuwUUUVZIUUUUAFFFFABRRRQAUUUUAUtW0uDWdMmsLhpFilxuMZAYYIPGQfSl0rTIdH0yGwt2kaKIEKZCCxySecAetXKKVle47u1jntN8G6ZpOtPqlq06yPu/dFl8td3YDGf1rQ1fQtO123EN/biTbnY4OGQn0P8ATpxWjRS5I8vLbQfM73OOt/hpoME6ySNeXCj/AJZyygKf++QD+tddFFHBEkUUaxxoNqoowFHoBT6KcYqKskJtvchvLZL2yntZCwjmjaNivUAjBxVLQtCtfD9g1naSTPGZDITKQTkgDsB6Vp0U7K9wu7WCsXTvDNlpmtXmqwS3DT3W7ersCo3NuOMDPX3raoosr3C7tYydf8PWniO1it7ySdEjfeDCwBzgjuD61oLaxCzW1dBJCIxGVkAIZcY59amopcq18wuzjrn4aaDcTtIjXdup/wCWcUg2j6bgT+tb+j6Dp2hW5isLcJuxvdjlnI9T/QccnitKilGEY7Ibk3uRXVul3aTW0hYJKjIxXqARjiqGg6Da+HbJ7S0kmeN5DITKwJyQB2A9K1KKdle4ru1ipqOmWWrWptr+3SeEnOG4IPqCOQfpXLx/DLQkmV2lvXUNkxtKu0+3Cg4/GuzopOnFu7Q1JpWTILOyttPtI7W0hWGCMYVF7f4n3qeiiqJCiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooA//2Q==';
const RATE24 = 12900, FINE = { 18: .750, 19: .792, 20: .833, 21: .875, 22: .916, 24: .999 }, KARATS = { Ornament: [18, 19, 20, 21, 22], Bar: [24], Coin: [24] };
const maxLoan = (value, ltv) => { const [x, y, z] = ltv.map(n => n / 100), a = value * x; let l = a; if (a > 250000) { const b = value * y; l = b <= 500000 ? Math.max(b, 250000) : Math.max(value * z, 500000) } return Math.floor(Math.min(l, 20000000) / 1000) * 1000 };
const DAY = 864e5, mask = n => 'X'.repeat(n.length - 4) + n.slice(-4);
const SIG = [[[20, 100], [60, 50], [90, 110], [140, 60], [190, 100], [260, 70], [330, 95]]];

// name, gender, date of birth, work, gold items [type, grams, karat], amount asked, stage, days ago
const PEOPLE = [
  ['Priya Sharma', 'Female', '1992-04-18', 'Salaried', [['Ornament', 24, 22]], 150000, 'submitted', 0],
  ['Arjun Singh', 'Male', '1987-11-02', 'Self-employed', [['Ornament', 40, 22], ['Coin', 8, 24]], 300000, 'submitted', 1],
  ['Kavita Joshi', 'Female', '1979-07-25', 'Homemaker', [['Ornament', 18, 20]], 90000, 'docs_requested', 2],
  ['Imran Khan', 'Male', '1995-01-14', 'Salaried', [['Ornament', 55, 22]], 400000, 'kyc_verified', 2],
  ['Meena Gupta', 'Female', '1968-09-30', 'Business', [['Bar', 50, 24]], 450000, 'kyc_verified', 3],
  ['Rakesh Yadav', 'Male', '1983-03-08', 'Farmer', [['Ornament', 32, 21]], 200000, 'appraised', 3],
  ['Sunita Agarwal', 'Female', '1990-12-19', 'Salaried', [['Ornament', 20, 22], ['Ornament', 12, 18]], 180000, 'appraised_confirmed', 4],
  ['Vikram Rathore', 'Male', '1976-06-11', 'Business', [['Ornament', 15, 18]], 100000, 'appr_review', 4],
  ['Neelam Saini', 'Female', '1998-08-05', 'Self-employed', [['Ornament', 28, 22]], 190000, 'sanctioned', 5],
  ['Mahesh Kumawat', 'Male', '1972-02-27', 'Farmer', [['Ornament', 45, 22]], 300000, 'accepted', 6],
  ['Pooja Mathur', 'Female', '1986-10-16', 'Salaried', [['Coin', 20, 24], ['Ornament', 30, 22]], 320000, 'disbursed', 9],
  ['Sanjay Meena', 'Male', '1993-05-22', 'Salaried', [['Ornament', 10, 22]], 60000, 'rejected', 7],
];

function build(p, i, ltv) {
  const [name, gender, dob, emp, gold, asked, stage, ago] = p;
  const n = String(i + 1).padStart(2, '0'), mobile = '60000000' + n, id = 'AG900000' + n, at = Date.now() - ago * DAY - (i + 1) * 36e5;
  const items = gold.map(([type, grams, karat]) => ({ type, grams, karat }));
  const value = items.reduce((s, x) => s + x.grams * FINE[x.karat] * RATE24, 0), max = maxLoan(value, ltv);
  // kept within eligibility under the current LTV settings; the review case deliberately asks for more
  const amount = stage === 'appr_review' ? max + 15000 : Math.min(asked, max);
  const aadhaar = '2345678901' + n, pan = 'DEMOP' + (1000 + i) + 'K';
  const types = [...new Set(items.map(x => x.type))];
  const c = { mobile, name, dob, gender, emp, pin: '302018', email: '', types, type: types[0], items, grams: items.reduce((s, x) => s + x.grams, 0), karat: items[0].karat, amount, branchId: ['b1', 'b2', 'b3'][i % 3] };
  const docs = { orn: [], ph: items.map(() => [PHOTO]), bill: [], noBill: true, gst: '', ids: [{ type: 'aadhaar', no: mask(aadhaar), img: PHOTO }, { type: 'pan', no: mask(pan), img: PHOTO }], photo: PHOTO };
  const a = { id, demo: true, status: 'submitted', c, docs, kyc: null, apprDraft: null, appr: null, sanc: null, disb: null, rejected: null, note: null, notifs: [], log: [{ t: at, who: 'System', txt: 'Application submitted' }], created: at };

  // checks the same rules the portal enforces, before anything is saved
  const age = (Date.now() - new Date(dob)) / (365.25 * DAY), bad = [];
  if (!/^[6-9]\d{9}$/.test(mobile)) bad.push('mobile');
  if (!(age >= 18 && age <= 75)) bad.push('age');
  if (!/^[2-9]\d{11}$/.test(aadhaar) || !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) bad.push('ID number');
  if (!items.every(x => x.grams > 0 && KARATS[x.type] && KARATS[x.type].includes(x.karat))) bad.push('gold item');
  if (!(amount >= 3000 && amount % 1000 === 0)) bad.push('amount');
  if (stage !== 'appr_review' && amount > max) bad.push('amount above eligibility ' + max);
  if (stage === 'appr_review' && amount <= max) bad.push('review case must ask more than ' + max);
  if (bad.length) throw Error(name + ': invalid ' + bad.join(', '));

  const step = (status, who, txt) => { a.status = status; a.log.unshift({ t: at + a.log.length * 36e5, who, txt }) };
  if (stage === 'submitted') return a;
  if (stage === 'docs_requested') { a.note = { txt: 'Please upload a clearer photo of your PAN card.', by: 'KYC desk', at }; step('docs_requested', 'KYC desk', 'Requested documents'); return a }
  if (stage === 'rejected') { a.rejected = { by: 'KYC desk', reason: 'Name on the ID does not match the application.', at }; step('rejected', 'KYC desk', 'Rejected'); return a }
  a.kyc = { by: 'KYC desk', at }; step('kyc_verified', 'KYC desk', 'KYC verified');
  if (stage === 'kyc_verified') return a;
  a.appr = { net: items.reduce((s, x) => s + x.grams, 0), value, max, rate24: RATE24, test: 'Acid + electronic', bill: 'Not provided', items: items.map(x => ({ type: x.type, desc: 'Gold item', gross: x.grams, stone: 0, karat: x.karat })), seal: 'SP-900' + n, by: 'Appraiser', at };
  if (stage === 'appr_review') { a.offer = { requested: amount, amount: max, value: Math.round(value), at, decision: null }; step('appr_review', 'Appraiser', 'Appraised below the amount requested'); return a }
  step('appraised', 'Appraiser', 'Gold appraised');
  if (stage === 'appraised') return a;
  a.vfy = { sentAt: at, by: 'Appraiser', confirmedAt: at };
  if (stage === 'appraised_confirmed') return a;
  const fee = Math.min(1500, Math.max(200, amount * .0025)), gst = fee * .18;
  a.sanc = { amount, rate: 11.5, tenure: 12, fee, gst, net: amount - fee - gst, by: 'Loan manager', at, accepted: null }; step('sanctioned', 'Loan manager', 'Loan sanctioned');
  if (stage === 'sanctioned') return a;
  a.sanc.accepted = { at, mode: 'branch', sig: name, strokes: SIG, by: 'Loan manager' }; step('accepted', 'Loan manager', 'Signature recorded');
  if (stage === 'accepted') return a;
  a.disb = { mode: 'bank', acct: 'A/c ••••' + '00' + n, ref: 'UTR9000000000' + n, vault: 'VLT-1-0' + n, receipt: 'RCPT-9000' + n, by: 'Cashier', at }; step('disbursed', 'Cashier', 'Loan disbursed');
  return a;
}

const put = (k, id, j, owner, status) => db.query("INSERT INTO docs(k,id,j,u,owner,status) VALUES($1,$2,$3,nextval('docs_clock'),$4,$5) ON CONFLICT(k,id) DO UPDATE SET j=EXCLUDED.j,u=EXCLUDED.u,owner=EXCLUDED.owner,status=EXCLUDED.status", [k, id, j, owner, status]);
const read = async (k, id) => { const r = (await db.query('SELECT j FROM docs WHERE k=$1 AND id=$2', [k, id])).rows[0]; return r && r.j ? JSON.parse(r.j) : null };

(async () => {
  if (process.argv.includes('--remove')) {
    let n = 0;
    for (const r of (await db.query("SELECT k,id,j FROM docs WHERE k IN ('aurum_apps','aurum_cust') AND j IS NOT NULL")).rows)
      if (JSON.parse(r.j).demo === true) { await put(r.k, r.id, null, null, null); n++ }
    console.log('Removed ' + n + ' dummy records. Real records were not touched.');
    return db.end();
  }
  const saved = await read('aurum_ltv', '_'), ltv = Array.isArray(saved) ? saved : saved && Array.isArray(saved.ltv) ? saved.ltv : [85, 80, 75];
  const apps = PEOPLE.map((p, i) => build(p, i, ltv));   // every record is validated before the first write
  let added = 0, skipped = 0;
  for (const a of apps) {
    const m = a.c.mobile, oldA = await read('aurum_apps', a.id), oldC = await read('aurum_cust', m);
    const real = (await db.query('SELECT 1 FROM customers WHERE mobile=$1', [m])).rows.length;
    if (real || (oldA && !oldA.demo) || (oldC && !oldC.demo)) { skipped++; continue }
    await put('aurum_apps', a.id, JSON.stringify(a), m, a.status);
    await put('aurum_cust', m, JSON.stringify({ demo: true, mobile: m, name: a.c.name, ids: a.docs.ids.map(x => x.no), appId: a.id, apps: [a.id], created: a.created }), m, null);
    added++;
  }
  console.log('Added ' + added + ' dummy customers with applications' + (skipped ? ', skipped ' + skipped + ' (number or ID already used by a real record)' : '') + '.');
  await db.end();
})().catch(e => { console.error('Failed:', e.message); process.exit(1) });
