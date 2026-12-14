/* After-resolve satisfaction (CSAT): 👍 / 👎 from the customer, an optional comment, and the numbers for the team.
   Pure functions (no database, no Express) so they can be tested on their own.

   Why the feedback page records the vote with a script instead of on the link itself:
   company mail filters (Outlook Safe Links, Defender, Mimecast…) open every link in an email to check it. When the
   vote was recorded on opening the link, those scanners voted for the customer, usually the first button (👍).
   A person's browser runs the page script at once, so it is still one click for them; a scanner that only fetches
   the page records nothing. Without scripts the page shows a button. */
'use strict';

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const safeColor = (c) => (/^#[0-9a-fA-F]{3,8}$/.test(String(c || '')) ? c : '#10B981');
const COMMENT_MAX = 1000;
const COMMENT_WINDOW_MS = 7 * 24 * 3600000;   // a comment can be added up to a week after the vote

// ── Recording ────────────────────────────────────────────────────────────────
// Returns {ok, first, changed, error}. The first vote counts; it can be changed (👍↔👎) within the comment window,
// so a mis-tap is not stuck forever. The comment is optional and can be added or edited in the same window.
function applyResponse(ticket, { rating, comment }, nowMs, nowIso) {
  if (!ticket) return { ok: false, error: 'not found' };
  const r = rating == null || rating === '' ? null : String(rating);
  if (r !== null && r !== 'yes' && r !== 'no') return { ok: false, error: 'bad rating' };
  const had = ticket.csatRating === 'yes' || ticket.csatRating === 'no';
  if (!had && !r) return { ok: false, error: 'rating needed' };
  const ratedAtMs = had ? Date.parse(ticket.csatAt || '') : NaN;
  const open = !had || (!isNaN(ratedAtMs) && nowMs - ratedAtMs <= COMMENT_WINDOW_MS);
  if (!open) return { ok: false, error: 'closed' };
  let first = false, changed = false;
  if (r && !had) { ticket.csatRating = r; ticket.csatScore = r === 'yes' ? 100 : 0; ticket.csatAt = nowIso; first = true; }
  else if (r && had && ticket.csatRating !== r) { ticket.csatRating = r; ticket.csatScore = r === 'yes' ? 100 : 0; ticket.csatChangedAt = nowIso; changed = true; }
  let commented = false;
  if (comment != null) {
    const c = String(comment).replace(/\r\n?/g, '\n').trim().slice(0, COMMENT_MAX);
    if (c && c !== ticket.csatComment) { ticket.csatComment = c; ticket.csatCommentAt = nowIso; commented = true; }
  }
  return { ok: true, first, changed, commented };
}

// ── Delayed sending (survives a restart) ─────────────────────────────────────
// A survey waits in the ticket (csatDueAt). It goes out only if the ticket is still resolved/closed at that time.
function isDone(ticket, terminalIds) {
  const st = String((ticket && ticket.status) || '').toLowerCase();
  return st === 'resolved' || st === 'closed' || (terminalIds && terminalIds.has(st));
}
function dueSurveys(tickets, nowMs, terminalIds) {
  const due = [], cancel = [];
  for (const t of tickets || []) {
    if (!t || !t.csatDueAt || t.csatSent) continue;
    if (!isDone(t, terminalIds)) { cancel.push(t); continue; }
    if (Date.parse(t.csatDueAt) <= nowMs) due.push(t);
  }
  return { due, cancel };
}

// ── Numbers for the team ─────────────────────────────────────────────────────
function weekStart(ms) { const d = new Date(ms + 5.5 * 3600000); d.setUTCHours(0, 0, 0, 0); const day = (d.getUTCDay() + 6) % 7; return d.getTime() - day * 86400000 - 5.5 * 3600000; }
function stats(tickets, users, nowMs, opts) {
  opts = opts || {};
  const weeks = opts.weeks || 8;
  const nameOf = new Map((users || []).map((u) => [String(u.email || '').toLowerCase(), u.name || u.email]));
  const sent = [], responded = [];
  for (const t of tickets || []) {
    if (!t) continue;
    // Sent: marked sent, or rated, or (older tickets, before csatSent was saved) a token with no survey still waiting.
    if (t.csatSent || t.csatSentAt || t.csatRating || (t.csatToken && !t.csatDueAt)) sent.push(t);
    if (t.csatRating === 'yes' || t.csatRating === 'no') responded.push(t);
  }
  const pos = responded.filter((t) => t.csatRating === 'yes').length;
  const rate = (p, n) => (n ? Math.round((p / n) * 100) : null);
  // Per agent: the person the ticket was assigned to when it was rated.
  const agents = new Map();
  for (const t of responded) {
    const em = String(t.assignedTo || '').toLowerCase() || '(unassigned)';
    if (!agents.has(em)) agents.set(em, { email: em === '(unassigned)' ? '' : em, name: em === '(unassigned)' ? 'Unassigned' : (nameOf.get(em) || em), positive: 0, negative: 0 });
    agents.get(em)[t.csatRating === 'yes' ? 'positive' : 'negative']++;
  }
  const byAgent = [...agents.values()].map((a) => ({ ...a, responses: a.positive + a.negative, positiveRate: rate(a.positive, a.positive + a.negative) }))
    .sort((x, y) => y.responses - x.responses || String(x.name).localeCompare(String(y.name)));
  // Weekly trend (Monday to Sunday, India time), oldest first.
  const thisWeek = weekStart(nowMs), trend = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const from = thisWeek - i * 7 * 86400000, to = from + 7 * 86400000;
    const inWeek = responded.filter((t) => { const m = Date.parse(t.csatAt || ''); return !isNaN(m) && m >= from && m < to; });
    const p = inWeek.filter((t) => t.csatRating === 'yes').length;
    trend.push({ weekStart: new Date(from).toISOString(), responses: inWeek.length, positive: p, positiveRate: rate(p, inWeek.length) });
  }
  const recent = responded.slice().sort((a, b) => (Date.parse(b.csatCommentAt || b.csatAt || '') || 0) - (Date.parse(a.csatCommentAt || a.csatAt || '') || 0)).slice(0, opts.recent || 15)
    .map((t) => ({ ticketId: t.id, subject: t.subject, customerEmail: t.from, customerName: t.fromName, rating: t.csatRating, at: t.csatAt, comment: t.csatComment || '', agent: nameOf.get(String(t.assignedTo || '').toLowerCase()) || t.assignedTo || '' }));
  return {
    total: sent.length, responded: responded.length, positive: pos, negative: responded.length - pos,
    positiveRate: rate(pos, responded.length), responseRate: sent.length ? Math.round((responded.length / sent.length) * 100) : 0,
    withComments: responded.filter((t) => t.csatComment).length, byAgent, trend, recentFeedback: recent
  };
}

// ── Pages ────────────────────────────────────────────────────────────────────
function page(o) {
  const accent = safeColor(o.accentColor), brand = esc(o.brandName || 'Support');
  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
    '<title>' + esc(o.title || 'Feedback') + ' — ' + brand + '</title><style>' +
    'body{margin:0;background:#f0f2f5;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px;box-sizing:border-box;color:#1f2937}' +
    '.c{max-width:440px;width:100%;background:#fff;border-radius:16px;padding:32px;box-shadow:0 4px 24px rgba(0,0,0,.08);text-align:center}h2{margin:0 0 8px;font-size:21px}p{color:#6b7280;font-size:14px;margin:6px 0}' +
    '.e{font-size:48px;margin-bottom:10px}.r{display:flex;gap:10px;justify-content:center;margin:16px 0}.r button{font-size:15px;font-weight:700;padding:10px 22px;border-radius:9px;border:2px solid #e5e7eb;background:#fff;cursor:pointer}' +
    '.r button.on{border-color:' + accent + ';background:' + accent + '14}textarea{width:100%;box-sizing:border-box;min-height:90px;border:1px solid #d1d5db;border-radius:9px;padding:10px;font:inherit;font-size:14px;margin-top:10px}' +
    '.send{margin-top:10px;background:' + accent + ';color:#fff;border:0;border-radius:9px;padding:10px 22px;font-weight:700;font-size:15px;cursor:pointer}.small{font-size:12px;color:#9ca3af;margin-top:18px}' +
    '</style></head><body><div class="c">' + o.body + '<div class="small">' + (o.ticketId ? 'Ref: ' + esc(o.ticketId) + ' · ' : '') + brand + '</div></div></body></html>';
}
function pageMessage(o) { return page({ ...o, body: '<div class="e">' + (o.emoji || 'ℹ️') + '</div><h2>' + esc(o.heading) + '</h2>' + (o.text ? '<p>' + esc(o.text) + '</p>' : '') }); }

// The feedback page. `rating` is the button the customer clicked in the email (yes/no) and is sent by the page script.
function pageFeedback(o) {
  const already = o.ticket.csatRating === 'yes' || o.ticket.csatRating === 'no';
  // Already answered: show what was recorded (they can still change it with the buttons). Otherwise the email button.
  const chosen = already ? o.ticket.csatRating : ((o.rating === 'yes' || o.rating === 'no') ? o.rating : '');
  const body =
    '<div class="e" id="emo">' + (chosen === 'yes' ? '🎉' : chosen === 'no' ? '😔' : '💬') + '</div>' +
    '<h2 id="hd">' + (chosen ? 'Thanks for your feedback!' : 'How did we do?') + '</h2>' +
    '<p id="sub">' + (chosen === 'no' ? 'Sorry we let you down. What went wrong?' : chosen === 'yes' ? 'Anything we could have done better? (optional)' : 'Was our help useful?') + '</p>' +
    '<form id="f" method="post" action="/csat-ticket">' +
    '<input type="hidden" name="token" value="' + esc(o.token) + '"><input type="hidden" name="rating" id="rt" value="' + esc(chosen) + '">' +
    '<div class="r"><button type="button" data-v="yes" class="' + (chosen === 'yes' ? 'on' : '') + '">👍 Yes</button><button type="button" data-v="no" class="' + (chosen === 'no' ? 'on' : '') + '">👎 No</button></div>' +
    '<textarea name="comment" maxlength="' + COMMENT_MAX + '" placeholder="Tell us more (optional)">' + esc(o.ticket.csatComment || '') + '</textarea>' +
    '<button class="send" type="submit">Send</button><p id="ok" style="display:none;color:#059669;font-weight:700">Saved. Thank you!</p></form>' +
    '<script>(function(){var f=document.getElementById("f"),rt=document.getElementById("rt");' +
    'function post(extra,cb){var d=new URLSearchParams(new FormData(f));d.set("js","1");if(extra)for(var k in extra)d.set(k,extra[k]);fetch("/csat-ticket",{method:"POST",body:d}).then(function(r){return r.json();}).then(cb).catch(function(){});}' +
    'function pick(v){rt.value=v;[].forEach.call(document.querySelectorAll(".r button"),function(b){b.className=b.getAttribute("data-v")===v?"on":"";});' +
    'document.getElementById("emo").textContent=v==="yes"?"\\uD83C\\uDF89":"\\uD83D\\uDE14";document.getElementById("hd").textContent="Thanks for your feedback!";' +
    'document.getElementById("sub").textContent=v==="no"?"Sorry we let you down. What went wrong?":"Anything we could have done better? (optional)";post({comment:""},function(){});}' +
    '[].forEach.call(document.querySelectorAll(".r button"),function(b){b.addEventListener("click",function(){pick(b.getAttribute("data-v"));});});' +
    'f.addEventListener("submit",function(e){e.preventDefault();if(!rt.value){alert("Please choose Yes or No.");return;}post(null,function(r){if(r&&r.ok){document.getElementById("ok").style.display="block";}});});' +
    // the vote from the email button is recorded here, by the browser (not on opening the link)
    (chosen && !already ? 'post({comment:""},function(){});' : '') +
    '})();</script>';
  return page({ ...o, ticketId: o.ticket.id, title: 'Feedback', body });
}

function surveyEmailHtml(o) {
  const accent = safeColor(o.accentColor), url = esc(o.url);
  return '<!DOCTYPE html><html><body style="margin:0;background:#f0f2f5;font-family:Arial,sans-serif;padding:24px 16px;"><div style="max-width:480px;margin:0 auto;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.08);">' +
    '<div style="background:' + accent + ';padding:20px 24px;text-align:center;"><div style="font-size:32px;margin-bottom:6px;">✅</div><h2 style="margin:0;color:#fff;font-size:18px;">Issue Resolved</h2></div>' +
    '<div style="padding:28px;text-align:center;"><p style="color:#374151;font-size:14px;margin:0 0 20px;">' + esc(o.message || 'Hi! Your support request has been resolved. Was our response helpful?') + '</p>' +
    '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 auto 20px;"><tr>' +
    '<td style="padding:0 6px;"><a href="' + url + '&amp;rating=yes" style="display:inline-block;background:#10B981;color:#fff;padding:12px 32px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;">👍 Yes</a></td>' +
    '<td style="padding:0 6px;"><a href="' + url + '&amp;rating=no" style="display:inline-block;background:#EF4444;color:#fff;padding:12px 32px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;">👎 No</a></td>' +
    '</tr></table><p style="color:#9ca3af;font-size:12px;margin:0;">Ref: ' + esc(o.ticketId) + '</p></div></div></body></html>';
}

module.exports = { applyResponse, dueSurveys, isDone, stats, pageFeedback, pageMessage, surveyEmailHtml, COMMENT_MAX, COMMENT_WINDOW_MS };
