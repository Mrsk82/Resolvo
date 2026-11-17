/* Reading one Gmail message safely.
   - 404 ("Requested entity was not found"): the message was deleted or moved before we could read it. It is gone, so it is skipped quietly (nothing is lost).
   - Temporary trouble (Gmail busy, 5xx, network): tried again after a short wait. If it still fails, the caller is told so it can run a catch-up instead of
     moving past the message for good.
   - Anything else is reported as a real failure, without retrying. */
'use strict';
function classify(e) {
  const code = +(e && (e.code || e.status || (e.response && e.response.status))) || 0;
  const text = String((e && (e.code || e.message)) || '');
  if (code === 404 || /requested entity was not found/i.test(text)) return 'gone';
  if (code === 429 || code >= 500 || /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|rate limit|backend error/i.test(text)) return 'retry';
  return 'fatal';
}
// fn: async () => result. Returns { ok:true, value } | { gone:true } | { failed:true, transient:boolean, error }
async function fetchWithRetry(fn, opts) {
  const delays = (opts && opts.delays) || [1000, 3000], sleep = (opts && opts.sleep) || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let last = null;
  for (let i = 0; i <= delays.length; i++) {
    try { return { ok: true, value: await fn() }; }
    catch (e) {
      last = e; const kind = classify(e);
      if (kind === 'gone') return { gone: true };
      if (kind === 'fatal') return { failed: true, transient: false, error: e };
      if (i < delays.length) await sleep(delays[i]);
    }
  }
  return { failed: true, transient: true, error: last };
}
module.exports = { classify, fetchWithRetry };
