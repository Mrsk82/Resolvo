// Keeping Resolvo itself healthy: /healthz for outside monitors, the permanent event record (start, unclean restart, alerts), the owner's view of it,
// and the alert when a workspace's email goes quiet with no error. Throwaway copy on :3952. Run: node docs/ui-redesign/tools/health_test.js
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const ROOT = path.join(__dirname, '..', '..', '..');
const PORT = 3952, BASE = 'http://localhost:' + PORT;
let pass = 0, fail = 0;
const check = (n, ok, d) => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (!ok && d !== undefined ? '  -> ' + JSON.stringify(d).slice(0, 420) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rv-health-')), app = path.join(tmp, 'app');
const Dsql = require(path.join(ROOT, 'node_modules', 'better-sqlite3')), bc = require(path.join(ROOT, 'node_modules', 'bcryptjs'));
const dbFile = () => path.join(app, 'data', 'brands', 'demo', 'db.sqlite'), ownerFile = () => path.join(app, 'data', 'owner.json'), evFile = () => path.join(app, 'data', 'platform-events.jsonl'), runMark = () => path.join(app, 'data', '.running');
const MIN = 60000, iso = (m) => new Date(Date.now() - m * MIN).toISOString();
let ownerEmail = '';
function build() {
  const skip = new Set(['node_modules', '.next', 'docs', 'tools', 'downloads', 'uploads', 'slides', 'data', '.git', 'node']);
  fs.cpSync(ROOT, app, { recursive: true, filter: (s) => { const rel = path.relative(ROOT, s); if (!rel) return true; const top = rel.split(path.sep)[0]; return !skip.has(top) && !/\.(pptx|pdf|bmp|zip|log|apk)$/i.test(s); } });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'), 'junction');
  fs.mkdirSync(path.join(app, 'data', 'brands'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'data', 'brands', 'demo'), path.join(app, 'data', 'brands', 'demo'), { recursive: true });
  const o = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'owner.json'), 'utf8')); o.brands = o.brands.filter((b) => b.slug === 'demo'); o.prospects = []; o.passwordHash = bc.hashSync('Owner-test-1', 10); ownerEmail = o.email;
  fs.writeFileSync(ownerFile(), JSON.stringify(o, null, 2));
  for (const f of ['credentials.key', 'vapid.json', 'app-secret.txt']) if (fs.existsSync(path.join(ROOT, 'data', f))) fs.copyFileSync(path.join(ROOT, 'data', f), path.join(app, 'data', f));
  const sq = new Dsql(dbFile()); sq.prepare('DELETE FROM tickets').run();
  // a busy email inbox for a week (2 mails an hour, 6 hours around the clock each day) that has been silent for 5 and a half hours
  const mk = (id, m) => ({ id, subject: 'Mail ' + id, status: 'resolved', priority: 'Medium', from: id.toLowerCase() + '@example.test', fromName: 'C ' + id, assignedTo: '', createdDate: iso(m), lastActivity: iso(m), channel: 'email', tags: [], messageIds: [], resolvedDate: iso(m - 20), thread: [{ id: 'M-' + id, type: 'incoming', from: id.toLowerCase() + '@example.test', fromName: 'C ' + id, body: 'hello', timestamp: iso(m), messageId: '<' + id + '>' }] });
  const ins = sq.prepare('INSERT INTO tickets(id,data) VALUES(?,?)'); let n = 0;
  for (let d = 1; d <= 7; d++) for (let off = 1; off <= 6; off++) for (let k = 0; k < 2; k++) { const t = mk('E' + (n++), d * 1440 + off * 60 + k * 7); ins.run(t.id, JSON.stringify(t)); }
  const last = mk('ELAST', 330); ins.run(last.id, JSON.stringify(last));
  sq.prepare("INSERT INTO kv(key,value) VALUES('emailTicketing',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({ enabled: true, host: 'imap.example.test', user: 'support@example.test', pass: 'x' }));
  sq.close();
}
let srv, srvLog = '';
async function start() {
  const env0 = { ...process.env }; delete env0.TOPICS_ENABLED;
  srv = cp.spawn(process.execPath, ['server.js'], { cwd: app, env: { ...env0, LIVE_CACHE_MS: '1', PORT: String(PORT), MAIL_CAPTURE: path.join(tmp, 'mail.jsonl'), EMAIL_ENABLED: '', EMAIL_USER: '', EMAIL_PASS: '', NODE_ENV: 'test' } });
  srv.stdout.on('data', (d) => (srvLog += d)); srv.stderr.on('data', (d) => (srvLog += d));
  for (let i = 0; i < 80; i++) { try { const r = await fetch(BASE + '/api/signup-config'); if (r.ok) return; } catch (e) {} await sleep(250); }
  throw new Error('server did not start: ' + srvLog.slice(0, 900));
}
const events = () => (fs.existsSync(evFile()) ? fs.readFileSync(evFile(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const post = (p, b, tok) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(tok ? { 'x-session-token': tok } : {}) }, body: JSON.stringify(b || {}) }).then((r) => r.json());

(async () => {
  build(); await start();
  try {
    // ---- the health check ----
    let r = await fetch(BASE + '/healthz'), j = await r.json();
    check('healthz: answers 200 with ok, uptime and event-loop delay, and no login', r.status === 200 && j.ok === true && typeof j.uptimeSec === 'number' && typeof j.eventLoopLagMs === 'number' && j.data === true, j);
    check('healthz: tells nothing about customers (no names, brands or counts)', Object.keys(j).sort().join() === 'data,eventLoopLagMs,ok,uptimeSec', Object.keys(j));
    check('healthz: is not cached', (await fetch(BASE + '/healthz')).headers.get('cache-control') === 'no-store');
    const t0 = Date.now(); for (let i = 0; i < 30; i++) await fetch(BASE + '/healthz'); check('healthz: 30 checks in a row are quick', Date.now() - t0 < 3000, Date.now() - t0);

    // ---- the record ----
    let ev = events();
    check('record: the start is written down', ev.some((e) => e.type === 'start' && /started/i.test(e.title)), ev);
    check('record: a marker says the server is running', fs.existsSync(runMark()));
    check('record: a first start is not called an unclean restart', !ev.some((e) => e.type === 'unclean_restart'));

    // ---- the owner sees it; nobody else does ----
    const owner = (await post('/api/login', { email: ownerEmail, password: 'Owner-test-1' })).token;
    check('owner: can sign in for the test', !!owner);
    const sys = await (await fetch(BASE + '/api/owner/system', { headers: { 'x-session-token': owner } })).json();
    check('owner: the system panel carries the recent events', sys.success && Array.isArray(sys.events) && sys.events.some((e) => e.type === 'start'), sys.events);
    const evs = await (await fetch(BASE + '/api/owner/events?limit=5', { headers: { 'x-session-token': owner } })).json();
    check('owner: the events list is newest first and limited', evs.success && evs.events.length >= 1 && evs.events.length <= 5 && evs.events.every((e, i, a) => i === 0 || a[i - 1].at >= e.at), evs);
    const adm = (await post('/api/login', { email: 'admin@demo.local', password: 'demo1234' })).token;
    check('owner: a workspace admin cannot read the record', adm === undefined || (await fetch(BASE + '/api/owner/events', { headers: { 'x-session-token': adm || 'x' } })).status === 401 || !(await (await fetch(BASE + '/api/owner/events', { headers: { 'x-session-token': adm || 'x' } })).json()).success);
    check('owner: no session, no record', !(await (await fetch(BASE + '/api/owner/events')).json()).success);

    // ---- email goes quiet with no error ----
    const w1 = await post('/api/owner/channel-watch-now', {}, owner); await sleep(300);
    ev = events(); const quiet = ev.filter((e) => e.type === 'email' && /No email has arrived/.test(e.title));
    check('email watch: a busy inbox silent for hours is reported, with how long and how many would be expected', w1.success && quiet.length === 1 && /5 h|6 h/.test(quiet[0].title) && /usually about/.test(quiet[0].title), [w1, quiet]);
    await post('/api/owner/channel-watch-now', {}, owner); await sleep(300);
    check('email watch: running again straight away does not report it again (once per 6 hours)', events().filter((e) => e.type === 'email' && /No email has arrived/.test(e.title)).length === 1);
    check('email watch: the alert is also raised as an alert event', events().some((e) => e.type === 'alert' && /No email received/.test(e.title)));
    // a mail arrives: it recovers
    const sq = new Dsql(dbFile()); const row = sq.prepare("SELECT data FROM tickets WHERE id='ELAST'").get(), t = JSON.parse(row.data); t.createdDate = iso(1); t.thread[0].timestamp = iso(1); sq.prepare("UPDATE tickets SET data=? WHERE id='ELAST'").run(JSON.stringify(t)); sq.close();
    await post('/api/owner/channel-watch-now', {}, owner); await sleep(300);
    check('email watch: when mail arrives again it says so', events().some((e) => e.type === 'email' && /arriving again/.test(e.title)), events().map((e) => e.title));

    // ---- an unclean stop is noticed at the next start ----
    const before = events().length; srv.kill('SIGKILL'); await sleep(800); srvLog = ''; await start();
    ev = events();
    check('restart: stopping without a clean shutdown is noticed at the next start', ev.slice(before).some((e) => e.type === 'unclean_restart'), ev.slice(before));
    check('restart: and the new start is written down too', ev.slice(before).some((e) => e.type === 'start'));
    check('server: no crash', !/TypeError|ReferenceError|UnhandledPromise|is not defined/.test(srvLog), srvLog.slice(-400));
  } catch (e) { check('test run finished without an exception', false, String((e && e.stack) || e)); }
  try { srv.kill(); } catch (e) {} await sleep(500);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
