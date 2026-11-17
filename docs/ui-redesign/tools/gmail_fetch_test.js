// Reading a Gmail message: gone messages are skipped quietly, temporary trouble is retried, real errors are reported. Run: node docs/ui-redesign/tools/gmail_fetch_test.js
const path = require('path');
const { classify, fetchWithRetry } = require(path.join(__dirname, '..', '..', '..', 'lib', 'gmail-fetch.js'));
let pass = 0, fail = 0;
const check = (n, ok, d) => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (!ok && d !== undefined ? '  -> ' + JSON.stringify(d).slice(0, 300) : '')); };
const err = (code, message) => Object.assign(new Error(message || 'x'), { code });
const nosleep = (log) => (ms) => { log && log.push(ms); return Promise.resolve(); };

(async () => {
  check('classify: 404 and the Gmail wording mean the message is gone', classify(err(404)) === 'gone' && classify(new Error('Requested entity was not found.')) === 'gone' && classify({ response: { status: 404 } }) === 'gone');
  check('classify: 429, 500, 503 and network trouble are temporary', [429, 500, 503].every((c) => classify(err(c)) === 'retry') && classify(err('ECONNRESET')) === 'retry' && classify(new Error('socket hang up')) === 'retry' && classify(new Error('Rate Limit Exceeded')) === 'retry');
  check('classify: 400, 401, 403 and anything unknown are real failures', [400, 401, 403].every((c) => classify(err(c)) === 'fatal') && classify(new Error('weird')) === 'fatal' && classify(null) === 'fatal');

  let calls = 0, r = await fetchWithRetry(async () => { calls++; return 'mail'; }, { sleep: nosleep() });
  check('works first time: the value is returned, one call', r.ok && r.value === 'mail' && calls === 1, [r, calls]);

  calls = 0; r = await fetchWithRetry(async () => { calls++; throw err(404, 'Requested entity was not found.'); }, { sleep: nosleep() });
  check('gone: reported as gone after one call, no waiting or retrying', r.gone === true && calls === 1, [r, calls]);

  calls = 0; const waits = []; r = await fetchWithRetry(async () => { calls++; if (calls < 3) throw err(503); return 'mail'; }, { sleep: nosleep(waits) });
  check('temporary trouble twice, then fine: the message is read (3 calls, waited 1 s then 3 s)', r.ok && r.value === 'mail' && calls === 3 && waits.join() === '1000,3000', [r, calls, waits]);

  calls = 0; r = await fetchWithRetry(async () => { calls++; throw err(500, 'Backend Error'); }, { sleep: nosleep() });
  check('temporary trouble every time: reported as failed and temporary (so a catch-up runs), after 3 calls', r.failed === true && r.transient === true && calls === 3 && /Backend/.test(r.error.message), [r.failed, r.transient, calls]);

  calls = 0; r = await fetchWithRetry(async () => { calls++; throw err(403, 'Forbidden'); }, { sleep: nosleep() });
  check('a real error: reported once, not retried, not temporary', r.failed === true && r.transient === false && calls === 1, [r.failed, r.transient, calls]);

  calls = 0; r = await fetchWithRetry(async () => { calls++; if (calls === 1) throw err(429); throw err(404); }, { sleep: nosleep() });
  check('busy once, then the message turns out to be gone: gone', r.gone === true && calls === 2, [r, calls]);

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
