#!/usr/bin/env bash
# Auth smoke test against a deploy: every protected path must redirect to /login without a valid session,
# a forged or expired cookie must fail, and the right password must open everything.
# Usage: scripts/smoke-auth.sh [base-url]   (password read from ../ACCESS.md, never printed)
set -u
BASE="${1:-https://foxelli-review.vercel.app}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
PW="$(sed -n 's/.*Foxelli): //p' "$DIR/../ACCESS.md")"
fail=0
check() { # name expected actual
  if [ "$2" = "$3" ]; then echo "ok    $1 ($3)"; else echo "FAIL  $1: expected $2, got $3"; fail=1; fi
}
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

PATHS=("/" "/method" "/the-haunted-crew/episode-01?v=2" "/media/The%20Haunted%20Crew/Episode%2001/v2.mp4" "/media/The%20Haunted%20Crew/Episode%2001/v2-shots/001.jpg" "/media/The%20Haunted%20Crew/cast/clara-bellweather.jpg" "/_next/image?url=%2Fmedia%2FThe%2520Haunted%2520Crew%2FEpisode%252001%2Fv2-shots%2F001.jpg&w=64&q=75" "/loginx" "/api/loginx")
for p in "${PATHS[@]}"; do check "no cookie $p" 307 "$(code "$BASE$p")"; done
check "forged cookie" 307 "$(code -b "cr_session=1765400000000.$(printf '0%.0s' {1..64})" "$BASE/")"
check "old static token" 307 "$(code -b "cr_session=9b52fb650f2343b7fe32118fed115a464b5178b622aec35dd0d4635dfbbd1d29" "$BASE/")"
check "login page public" 200 "$(code "$BASE/login")"
check "wrong password" 303 "$(code -X POST --form-string password=wrong --form-string next=/ "$BASE/api/login")"
C="$(curl -s -D - -o /dev/null -X POST --form-string "password=$PW" --form-string next=/ "$BASE/api/login" | sed -n 's/^set-cookie: cr_session=\([^;]*\).*/\1/Ip')"
[ -n "$C" ] && echo "ok    right password sets a session" || { echo "FAIL  right password set no session"; fail=1; }
check "session opens /" 200 "$(code -b "cr_session=$C" "$BASE/")"
check "session opens media" 206 "$(code -r 0-99 -b "cr_session=$C" "$BASE/media/The%20Haunted%20Crew/Episode%2001/v2.mp4")"
H="$(curl -s -D - -o /dev/null -b "cr_session=$C" "$BASE/" | tr -d '\r')"
for h in "content-security-policy" "x-robots-tag: noindex" "referrer-policy: no-referrer" "x-frame-options: DENY"; do
  echo "$H" | grep -qi "^$h" && echo "ok    header $h" || { echo "FAIL  header $h missing"; fail=1; }
done
exit $fail
