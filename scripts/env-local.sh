#!/usr/bin/env bash
# Writes .env.local for local development from a running `supabase start`.
# Keeps any existing non-Supabase values. Generates local-only random secrets.
set -euo pipefail
cd "$(dirname "$0")/.."

status="$(npx --yes supabase@3.4.0 status -o env 2>/dev/null)"
get() { echo "$status" | grep "^$1=" | head -1 | cut -d= -f2- | tr -d '"'; }

API_URL="$(get API_URL)"
ANON_KEY="$(get ANON_KEY)"
SERVICE_ROLE_KEY="$(get SERVICE_ROLE_KEY)"
if [ -z "$API_URL" ] || [ -z "$ANON_KEY" ]; then
  echo "Supabase is not running. Run: npx supabase start" >&2
  exit 1
fi

[ -f .env.local ] || cp .env.example .env.local

set_var() {
  local key="$1" value="$2"
  if grep -q "^$key=" .env.local; then
    # Replace the line using a delimiter unlikely to appear in values.
    awk -v k="$key" -v v="$value" 'BEGIN{FS=OFS="="} $1==k {print k"="v; next} {print}' .env.local > .env.local.tmp
    mv .env.local.tmp .env.local
  else
    echo "$key=$value" >> .env.local
  fi
}
fill_if_empty() {
  local key="$1" value="$2"
  if ! grep -q "^$key=." .env.local; then set_var "$key" "$value"; fi
}

set_var NEXT_PUBLIC_SUPABASE_URL "$API_URL"
set_var NEXT_PUBLIC_SUPABASE_ANON_KEY "$ANON_KEY"
set_var SUPABASE_SERVICE_ROLE_KEY "$SERVICE_ROLE_KEY"
fill_if_empty AGENT_KEY_PEPPER "$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
fill_if_empty IDENTITY_HASH_SECRET "$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
fill_if_empty CRON_SECRET "$(node -e 'console.log(require("crypto").randomBytes(24).toString("hex"))')"
echo "Wrote .env.local"
