// Live team: the bugs a review found (an incident message going out twice, a supervisor's action being overwritten, past-SLA events missing from the feed, customer words on the public wallboard, paused SLA counted as late, a damaged wallboard record), each reproduced and checked.
// Throwaway copy on :3951; email goes to a capture file. Run: node docs/ui-redesign/tools/live_fixes_test.js
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const ROOT = path.join(__dirname, '..', '..', '..');
const PORT = 3951, BASE = 'http://localhost:' + PORT;
let pass = 0, fail = 0;
const check = (n, ok, d) => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (!ok && d !== undefined ? '  -> ' + JSON.stringify(d).slice(0, 420) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rv-fixes-')), app = path.join(tmp, 'app'), mailFile = path.join(tmp, 'mail.jsonl');
const Dsql = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
const dbFile = () => path.join(app, 'data', 'brands', 'demo', 'db.sqlite'), ownerFile = () => path.join(app, 'data', 'owner.json');
function build() {
  const skip = new Set(['node_modules', '.next', 'docs', 'tools', 'downloads', 'uploads', 'slides', 'data', '.git', 'node']);
  fs.cpSync(ROOT, app, { recursive: true, filter: (s) => { const rel = path.relative(ROOT, s); if (!rel) return true; const top = rel.split(path.sep)[0]; return !skip.has(top) && !/\.(pptx|pdf|bmp|zip|log|apk)$/i.test(s); } });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'), 'junction');
  fs.mkdirSync(path.join(app, 'data', 'brands'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'data', 'brands', 'demo'), path.join(app, 'data', 'brands', 'demo'), { recursive: true });
  const o = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'owner.json'), 'utf8')); o.brands = o.brands.filter((b) => b.slug === 'demo'); o.prospects = [];
  o.brands[0].featureOverrides = { ...(o.brands[0].featureOverrides || {}), INBOX_PLUS_ENABLED: true };
  fs.writeFileSync(ownerFile(), JSON.stringify(o, null, 2));
  for (const f of ['credentials.key', 'vapid.json', 'app-secret.txt']) if (fs.existsSync(path.join(ROOT, 'data', f))) fs.copyFileSync(path.join(ROOT, 'data', f), path.join(app, 'data', f));
  cp.execFileSync(process.execPath, [path.join(ROOT, 'docs', 'ui-redesign', 'tools', 'live_more_seed.js'), dbFile(), ROOT]);
  const d = new Dsql(dbFile()), row = d.prepare("SELECT value FROM kv WHERE key='settings'").get(), st = row ? JSON.parse(row.value) : {};
  st.BRAND_NOTIFY_EMAIL = 'support@example.test'; st.BRAND_NOTIFY_PASS = 'testpassword';   // a connected mailbox, so the capture file receives the emails
  d.prepare("INSERT INTO kv(key,value) VALUES('settings',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(st)); d.close();
}
let srv, srvLog = '';
async function start() {
  const env0 = { ...process.env }; delete env0.TOPICS_ENABLED;
  srv = cp.spawn(process.execPath, ['server.js'], { cwd: app, env: { ...env0, LIVE_CACHE_MS: '1', LIVE_INC_MS: '1', PORT: String(PORT), MAIL_CAPTURE: mailFile, EMAIL_ENABLED: '', EMAIL_USER: '', EMAIL_PASS: '', NODE_ENV: 'test' } });
  srv.stdout.on('data', (d) => (srvLog += d)); srv.stderr.on('data', (d) => (srvLog += d));
  for (let i = 0; i < 80; i++) { try { const r = await fetch(BASE + '/api/signup-config'); if (r.ok) return; } catch (e) {} await sleep(250); }
  throw new Error('server did not start: ' + srvLog.slice(-400));
}
const post = (p, b, tok) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(tok ? { 'x-session-token': tok } : {}) }, body: JSON.stringify(b || {}) }).then((r) => r.json());
const rpc = (tok, fn, ...a) => post('/api/call', { fn, args: a }, tok);
const sqlite = (f) => { const d = new Dsql(dbFile()); try { return f(d); } finally { d.close(); } };
const kvGet = (k) => sqlite((d) => { const r = d.prepare('SELECT value FROM kv WHERE key=?').get(k); return r ? JSON.parse(r.value) : null; });
const kvSet = (k, v) => sqlite((d) => d.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, JSON.stringify(v)));
const mails = (re) => (fs.existsSync(mailFile) ? fs.readFileSync(mailFile, 'utf8').split('\n').filter(Boolean) : []).filter((l) => re.test(l));
const MIN = 60000, iso = (m) => new Date(Date.now() - m * MIN).toISOString();

(async () => {
  build(); await start();
  try {
    const login = async (e) => (await post('/api/login', { email: e, password: 'demo1234' })).token;
    const admin = await login('admin@demo.local'), mira = await login('mira@demo.local');

    // ================= an incident keeps its identity =================
    let r = await rpc(admin, 'getLiveIncidents'); const I = r.active[0];
    check('setup: one incident, seven customers', r.active.length === 1 && I.count === 7, r.active.map((x) => x.count));
    check('identity: asking again gives the same id', (await rpc(admin, 'getLiveIncidents')).active[0].id === I.id);
    await rpc(admin, 'liveIncidentAction', I.id, 'ack');
    // pretend the id was made the old way (a word and the date): the same tickets must still be the same incident, with the acknowledgement kept
    const st = kvGet('liveIncidents'), old = st[I.id]; delete st[I.id]; st['INC-0LD00001'] = old; kvSet('liveIncidents', st);
    r = await rpc(admin, 'getLiveIncidents');
    check('identity: an earlier record for the same tickets is recognised (same incident, not a second one)', r.active.length === 1 && r.active[0].id === 'INC-0LD00001', r.active.map((x) => x.id));
    check('identity: and its acknowledgement is kept', r.active[0].status === 'ack' && !!r.active[0].ackBy, r.active[0]);
    const id = r.active[0].id;

    // ================= sending: nobody is emailed twice =================
    const pv = await rpc(admin, 'liveIncidentPreview', id);
    check('preview: 7 customers would get it', pv.success && pv.recipients === 7, pv.recipients);
    const msg = 'Hi {name}, payments are failing and we are fixing it.';
    const a = await rpc(admin, 'liveIncidentSend', id, msg, pv.ids.slice(0, 4), 'k1', true);
    check('send: four are delivered', a.success && a.sent === 4, a);
    const n1 = mails(/payments are failing/).length;
    const b = await rpc(admin, 'liveIncidentSend', id, msg, pv.ids.slice(0, 4), 'k2-new-key', true);
    check('double send: a second update with a new key to the same four sends nothing (already told)', b.success && b.sent === 0 && b.skipped === 4 && mails(/payments are failing/).length === n1, [b.sent, b.skipped, n1, mails(/payments are failing/).length]);
    check('double send: the preview now offers only the three who were not told', (await rpc(admin, 'liveIncidentPreview', id)).recipients === 3);
    // tickets the preview leaves out are refused by the server too
    sqlite((d) => { const row = d.prepare("SELECT data FROM tickets WHERE id='PAY6'").get(), t = JSON.parse(row.data); t.isSample = true; d.prepare("UPDATE tickets SET data=? WHERE id='PAY6'").run(JSON.stringify(t)); });
    const c = await rpc(admin, 'liveIncidentSend', id, msg, ['PAY6'], 'k3', true);
    check('sample tickets: refused by the server as well as left out of the preview', c.success && c.sent === 0 && c.skipped === 1, c);

    // ================= a send does not wipe what others did meanwhile =================
    const pv2 = await rpc(admin, 'liveIncidentPreview', id);
    await rpc(admin, 'liveIncidentAction', id, 'resolve'); await rpc(mira, 'liveIncidentAction', id, 'resolve');
    const before = kvGet('liveIncidents')[id];
    check('setup: the incident is marked over by a supervisor', before.status === 'resolved' && before.resolvedBy === 'admin@demo.local', before.status);
    const [s1] = await Promise.all([rpc(admin, 'liveIncidentSend', id, msg, pv2.ids.slice(0, 3), 'k4', true), (async () => { await sleep(5); return rpc(mira, 'getLiveIncidents'); })()]);
    const after = kvGet('liveIncidents')[id];
    check('race: sending while another supervisor refreshes keeps the status and who closed it', after && after.status === 'resolved' && after.resolvedBy === 'admin@demo.local', after && [after.status, after.resolvedBy]);
    check('race: and the update is recorded exactly once with its sent count', after && after.updates.filter((x) => x.key === 'k4').length === 1 && after.updates.find((x) => x.key === 'k4').sent === s1.sent, after && after.updates.map((x) => [x.key, x.sent]));
    check('race: an early refusal (over 100 customers) leaves no empty update behind', await (async () => { const n0 = kvGet('liveIncidents')[id].updates.length; const x = await rpc(admin, 'liveIncidentSend', id, msg, ['A1', 'A2'], 'k5', false); return !x.success && kvGet('liveIncidents')[id].updates.length === n0; })());

    // ================= past SLA events reach the feed =================
    const feed = await rpc(admin, 'getLiveFeed', new Date(Date.now() - 6 * 3600000).toISOString());
    check('feed: tickets past their SLA appear as events', feed.success && feed.events.some((e) => e.kind === 'sla'), feed.events.map((e) => e.kind).slice(0, 10));
    check('feed: events have real times (none invalid)', feed.events.every((e) => !isNaN(Date.parse(e.at))));

    // ================= the public wallboard shows no customer words =================
    const lk = await rpc(admin, 'createWallboardLink', 'Fix test'); const tok = lk.url.slice(lk.url.lastIndexOf('/') + 1);
    { const x = kvGet('liveIncidents'); x[id].status = 'open'; delete x[id].resolvedAt; delete x[id].resolvedBy; kvSet('liveIncidents', x); }   // an incident that is under way, so the wallboard has something to show
    for (let i = 0; i < 3; i++) sqlite((d) => { const row = d.prepare("SELECT data FROM tickets WHERE id=?").get('PAY' + i), t = JSON.parse(row.data); t.createdDate = iso(3 + i); t.lastActivity = iso(3 + i); d.prepare('UPDATE tickets SET data=? WHERE id=?').run(JSON.stringify(t), 'PAY' + i); });
    await rpc(admin, 'getLiveBoard');
    const w = await (await fetch(BASE + '/api/wall/demo/' + tok)).json(), wt = JSON.stringify(w);
    check('wallboard: it loads and shows the incident', w.success === true && w.incidents.length === 1 && w.alerts.some((x) => /^Incident/.test(x.text)), [w.incidents, w.alerts]);
    check('wallboard: no incident title, no ticket words, no addresses', !/payment|checkout|failed|charged/i.test(wt) && !wt.includes('@') && !wt.includes('PAY'), wt.slice(0, 300));
    check('wallboard: incidents are shown only as a count', (w.incidents || []).every((x) => x.title === 'Many customers, same problem' && typeof x.count === 'number'), w.incidents);

    // ================= a damaged wallboard record cannot break the screens =================
    const links = kvGet('wallboardLinks'); links.push({ id: 'bad1', label: 'broken', hash: 'zz', createdAt: new Date().toISOString() }); links.push({ id: 'bad2', label: 'nohash', createdAt: new Date().toISOString() }); kvSet('wallboardLinks', links);
    const ok = await fetch(BASE + '/api/wall/demo/' + tok), no = await fetch(BASE + '/api/wall/demo/' + 'a'.repeat(48));
    check('wallboard: with a damaged record in the list the real link still works and a wrong one gets a 404 (not a 500)', ok.status === 200 && no.status === 404, [ok.status, no.status]);

    // ================= the link\'s "last opened" does not overwrite links made at the same time =================
    const lk2 = await rpc(admin, 'createWallboardLink', 'Second');
    await fetch(BASE + '/api/wall/demo/' + tok);
    check('wallboard: a link made just before another is opened is still there afterwards', (await rpc(admin, 'getWallboardLinks')).links.some((l) => l.label === 'Second'), lk2.success);

    // ================= paused SLA =================
    let sla = await rpc(admin, 'getLiveSla'); const b0 = sla.counts.breached;
    check('sla: the overdue ticket B1 is counted as late', sla.tickets.some((t) => t.id === 'B1' && t.breached) && b0 >= 1, sla.counts);
    sqlite((d) => { const row = d.prepare("SELECT data FROM tickets WHERE id='B1'").get(), t = JSON.parse(row.data); t.slaPaused = true; d.prepare("UPDATE tickets SET data=? WHERE id='B1'").run(JSON.stringify(t)); });
    sla = await rpc(admin, 'getLiveSla'); const p = sla.tickets.find((t) => t.id === 'B1');
    check('sla: paused, it is marked paused and not counted as late', p && p.paused === true && p.breached === false && sla.counts.breached === b0 - 1, [p, sla.counts]);
    check('sla: and it is listed after the running ones, not at the top', sla.tickets[0].id !== 'B1' && sla.tickets.findIndex((t) => t.id === 'B1') > sla.tickets.findIndex((t) => !t.paused));

    // ================= speed: asking again straight away costs nothing =================
    const big = []; for (let i = 0; i < 300; i++) big.push(i);
    const t0 = Date.now(); for (let i = 0; i < 20; i++) await rpc(admin, 'getLiveFeed', ''); const dt = Date.now() - t0;
    check('speed: twenty feed requests in a row are quick', dt < 4000, dt);
    check('speed: many different team names do not break the board', await (async () => { for (let i = 0; i < 40; i++) await rpc(admin, 'getLiveBoard', 'team' + i); return (await rpc(admin, 'getLiveBoard', '')).success; })());
    check('server: no crash', !/TypeError|ReferenceError|UnhandledPromise|is not defined/.test(srvLog), srvLog.slice(-400));
  } catch (e) { check('test run finished without an exception', false, String((e && e.stack) || e)); }
  srv.kill(); await sleep(500);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
