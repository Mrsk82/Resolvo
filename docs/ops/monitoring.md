# Keeping Resolvo itself healthy

What watches Resolvo, what each thing tells you, and what you still need to set up.

## Already in place (before this change)
- **Resolvo Monitor emails** to the owner for crashes, slow requests, memory spikes and a server that restarted by itself.
- **Inbox read failures:** after 3 failures in a row the owner and the workspace Admin are emailed (at most once every 6 hours).
- **Nightly backups**, checked after they are made; the owner console shows the state and warns when a backup is missing or old.

## New
1. **`/healthz`** (no sign-in, no customer data): `{"ok":true,"uptimeSec":..,"eventLoopLagMs":..,"data":true}`. Answers 503 if the server cannot read its data or is stuck for over 3 seconds. Use it for any outside monitor.
2. **A permanent event record** (`data/platform-events.jsonl`, rotated at 1.5 MB, so it survives restarts): starts, clean stops, **unclean restarts** (the server was killed, crashed or the machine rebooted: found at the next start), every alert email, inbox read failures and recoveries, and Gmail push renewal failures. Owner console, **System and backups**, button **Recent events**. Also `GET /api/owner/events?limit=100` for the owner.
3. **Email that goes quiet with no error:** every 30 minutes each workspace with an email inbox is compared with how much mail it normally gets at this time of day. If a busy inbox has been silent for 2 hours or more (and about 6 or more mails would normally have come), the owner is emailed (once every 6 hours per workspace) and the event record says so. When mail arrives again that is written down too. A Gmail push renewal that fails now also raises an alert (before it was only in the log).
4. **`scripts/watchdog.sh`:** checks `/healthz` every minute from cron and restarts the app after 3 failed checks in a row. **Not installed yet**: see below.

## What you still need to do (these need an account or a change on the server)
- **An outside uptime monitor** (free): for example UptimeRobot or Better Stack. Add an HTTP monitor for `https://app.resolvogroup.com/healthz`, check every 1 to 5 minutes, alert by email and SMS or WhatsApp. This is the only thing that tells you when the whole server, the network or the domain is down. Nothing running on the same server can.
- **Install the watchdog** (optional, needs the server): `crontab -e` as root and add
  `* * * * * /opt/resolvo/scripts/watchdog.sh >> /var/log/resolvo-watchdog.log 2>&1`

## Known limits
- The event record is on the same disk as the app; it is not a substitute for an outside monitor.
- The quiet-inbox check is based on history: a workspace with little mail, or that is quiet at this hour every day, is not flagged on purpose. It needs 7 days of mail to learn the pattern.
- Tests: `docs/ui-redesign/tools/health_test.js` (19 checks) and `gmail_fetch_test.js` (9).
