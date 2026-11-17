#!/bin/bash
# Resolvo watchdog. Run from cron every minute on the server:
#   * * * * * /opt/resolvo/scripts/watchdog.sh >> /var/log/resolvo-watchdog.log 2>&1
# Asks the app "are you there?" (GET /healthz). After 3 failed checks in a row (about 3 minutes) it restarts the app with pm2 and writes the time to the log.
# It cannot tell you when the whole server is down (nothing running on it can): for that use an outside monitor on https://app.resolvogroup.com/healthz (see docs/ops/monitoring.md).
URL="${RESOLVO_HEALTH_URL:-http://127.0.0.1:3000/healthz}"
STATE="${RESOLVO_WATCHDOG_STATE:-/tmp/resolvo-watchdog.count}"
APP="${RESOLVO_PM2_NAME:-resolvo}"
n=$(cat "$STATE" 2>/dev/null || echo 0)
if curl -fsS --max-time 10 "$URL" >/dev/null 2>&1; then
  [ "$n" -gt 0 ] && echo "$(date '+%F %T') healthy again after $n failed check(s)"
  echo 0 > "$STATE"
  exit 0
fi
n=$((n + 1)); echo "$n" > "$STATE"
echo "$(date '+%F %T') health check failed ($n in a row)"
if [ "$n" -ge 3 ]; then
  echo "$(date '+%F %T') restarting $APP"
  pm2 restart "$APP" >/dev/null 2>&1 && echo 0 > "$STATE"
fi
