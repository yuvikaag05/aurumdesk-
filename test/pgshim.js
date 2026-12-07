/* TEST-ONLY stand-in for the "pg" package: runs queries through the psql command-line client.
   Used so the server can be tested where "npm install pg" is not possible. Not used in production. */
const { spawn } = require('child_process');
const lit = v => v === null || v === undefined ? 'NULL' : (typeof v === 'number' || typeof v === 'boolean') ? String(v) : "'" + String(v).replace(/'/g, "''") + "'";
class Pool {
  constructor(o) { this.url = o.connectionString }
  query(text, params) {
    let sql = params ? text.replace(/\$(\d+)/g, (m, n) => lit(params[n - 1])) : text;
    const raw = !params && /^\s*(--|CREATE|ALTER|DROP)/i.test(sql);
    if (!raw) sql = `WITH r AS (${sql}) SELECT coalesce(json_agg(r),'[]'::json) FROM r`;
    return new Promise((res, rej) => {
      const p = spawn('psql', [this.url, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '', err = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
      p.on('close', c => { if (c) return rej(new Error(err.trim() || 'psql failed')); if (raw) return res({ rows: [], rowCount: 0 }); try { const rows = JSON.parse(out.trim() || '[]'); res({ rows, rowCount: rows.length }) } catch (e) { rej(new Error('bad psql output: ' + out.slice(0, 200))) } });
      p.stdin.end(sql);
    });
  }
}
module.exports = { Pool };
