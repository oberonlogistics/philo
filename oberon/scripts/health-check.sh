#!/usr/bin/env bash
# RUNBOOK.md#health-check. Usage: scripts/health-check.sh [base-url]  (default: production)
# Copy of oberonlogistics/oberonlogistics-web scripts/health-check.sh at b7a7580 (2026-12-06).
# The website repository's copy is the one to run. See oberon/CUTOVER.md, "Release 3: health check".
base="${1:-https://oberonlogistics.com}"
base="${base%/}"
fails=0

fail() { echo "FAIL $*" >&2; fails=$((fails + 1)); }

# 200, the body contains the needle, and (if given) does not contain the forbidden string.
check() {
  local url="$1" needle="$2" forbidden="${3:-}" body code
  body=$(curl -sS --max-time 20 -w '\n%{http_code}' "$url") || { fail "$url curl error"; return; }
  code="${body##*$'\n'}"
  [[ "$code" == "200" ]] || { fail "$url HTTP $code"; return; }
  grep -F -q -- "$needle" <<<"$body" || { fail "$url missing: $needle"; return; }
  [[ -z "$forbidden" ]] || ! grep -F -q -- "$forbidden" <<<"$body" || { fail "$url contains: $forbidden"; return; }
  echo "OK   $url"
}

# 301 to exactly the expected location.
redirect() {
  local url="$1" want="$2" got
  got=$(curl -sS --max-time 20 -o /dev/null -w '%{http_code} %{redirect_url}' "$url") || { fail "$url curl error"; return; }
  [[ "$got" == "301 $want" ]] || { fail "$url got '$got', want '301 $want'"; return; }
  echo "OK   $url -> $want"
}

# 200 with the expected Content-Type (for binary files, which check cannot grep).
asset() {
  local url="$1" want="$2" got
  got=$(curl -sS --max-time 20 -o /dev/null -w '%{http_code} %{content_type}' "$url") || { fail "$url curl error"; return; }
  [[ "$got" == "200 $want"* ]] || { fail "$url got '$got', want '200 $want'"; return; }
  echo "OK   $url"
}

# Philo answers a CORS preflight from this origin for the intake URL the deployed JS ($1) posts to.
intake_preflight() {
  local file="$1" js url headers
  js=$(curl -sS --max-time 20 "$base/js/$file") || { fail "$file curl error"; return; }
  url=$(grep -o 'https://philo.oberonlogistics.com/api/intake/[0-9a-f]*' <<<"$js" | head -n 1)
  [[ -n "$url" ]] || { fail "$file has no Philo intake URL"; return; }
  headers=$(curl -sS --max-time 20 -o /dev/null -D - -X OPTIONS \
    -H "Origin: $base" -H "Access-Control-Request-Method: POST" \
    -H "Access-Control-Request-Headers: content-type" "$url" | tr -d '\r') || { fail "intake preflight curl error"; return; }
  grep -q '^HTTP/[0-9.]* 204' <<<"$headers" || { fail "$file intake preflight not 204"; return; }
  grep -qix "access-control-allow-origin: $base" <<<"$headers" || { fail "$file intake preflight does not allow $base"; return; }
  echo "OK   Philo intake preflight for $file from $base"
}

check "$base/" "Landstar BCO - Oberon Logistics"
check "$base/jobs.html" "Careers | Oberon Logistics"
check "$base/carriers/" "Oberon Logistics - Carriers"
check "$base/" 'href="/favicon.ico"'
redirect "$base/carriers" "$base/carriers/"
# General contact handler: posts to its own Philo intake (#43), keeps the info@
# mailto fallback, and never calls the dead Cloud Function.
check "$base/js/contactform.js" "philo.oberonlogistics.com/api/intake/" "cloudfunctions.net"
check "$base/js/contactform.js" "info@oberonlogistics.com" "cloudfunctions.net"
check "$base/" "contactform.js?v=3"
check "$base/carriers/" "contactform.js?v=3"
# Recruiting forms: Philo intake handler, loaded by the Careers page.
check "$base/js/driverleadform.js" "philo.oberonlogistics.com/api/intake/"
check "$base/js/theme.js" "data-theme-choice"
check "$base/" "js/theme.js"
check "$base/jobs.html" "js/theme.js"
check "$base/carriers/" "js/theme.js"
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" "js/theme.js"
check "$base/privacy/" "js/theme.js"
check "$base/jobs.html" "driverleadform.js"
# Brand foundations (DESIGN.md): vendored tokens and self-hosted font, no Google Fonts.
check "$base/brand/tokens.css" "--ol-color-bg"
check "$base/brand/fonts.css" "plus-jakarta-sans-latin-700-normal.woff2"
for w in 400 500 600 700; do
  asset "$base/brand/fonts/plus-jakarta-sans-latin-$w-normal.woff2" "font/woff2"
done
check "$base/css/style.css" "var(--ol-font-sans)" "fonts.googleapis.com"
for page in / /jobs.html /carriers/ /jobs/cdl-a-dedicated-regional-atlanta/ /privacy/; do
  check "$base$page" "brand/tokens.css"
done
for page in / /jobs.html /carriers/ /jobs/cdl-a-dedicated-regional-atlanta/ /404.html /privacy/; do
  check "$base$page" "fbq('init', '2060442401281911')" "1186325310594116"
done
check "$base/js/driverleadform.js" "fbq('track', 'Lead')"
intake_preflight driverleadform.js
intake_preflight contactform.js

if [[ "$base" == "https://oberonlogistics.com" ]]; then
  redirect "https://www.oberonlogistics.com/" "https://oberonlogistics.com/"
  check "https://oberonlogistics-web.web.app/" "Landstar BCO - Oberon Logistics"
fi

check "$base/jobs.html" "./jobs/cdl-a-dedicated-regional-atlanta/"
check "$base/jobs.html" "CDL-A Hazmat Company Driver: Dedicated Regional out of Atlanta"
check "$base/jobs.html" "Hazmat required · Loads start in Fairburn, GA · \$0.70/mi + \$0.05/mi bonus"
check "$base/jobs.html" "driverleadform.js?v=4"
redirect "$base/jobs" "$base/jobs.html"
redirect "$base/jobs/" "$base/jobs.html"
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" "CDL-A Hazmat Company Driver: Dedicated Regional out of Atlanta"
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" "Hazmat endorsement required. Loads start in Fairburn, GA."
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" "driverleadform.js?v=4"
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" 'id="apply"' "Apply on this page"
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" 'name="fairburn_start"'
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" 'name="home_state"' "lives_in_georgia"
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" 'name="applicant_questions"'
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" 'href="#apply"'
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" 'type="date"'
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" '"@type": "JobPosting"'
check "$base/sitemap.xml" "https://oberonlogistics.com/jobs/cdl-a-dedicated-regional-atlanta/"
redirect "$base/jobs/cdl-a-dedicated-regional-atlanta" "$base/jobs/cdl-a-dedicated-regional-atlanta/"
# Privacy Policy (#51): page, trailing-slash redirect, footer links, SMS consent links.
check "$base/privacy/" "Privacy Policy | Oberon Logistics" "[date it's posted]"
redirect "$base/privacy" "$base/privacy/"
for page in / /jobs.html /carriers/ /jobs/cdl-a-dedicated-regional-atlanta/; do
  check "$base$page" 'href="/privacy/"'
done
check "$base/jobs.html" 'href="/privacy/#text-messages"'
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" 'href="/privacy/#text-messages"'
# Optional SMS-consent checkbox (Option B) and Landstar-only Clearinghouse wording (#53).
check "$base/jobs.html" "General careers inquiry"
check "$base/jobs.html" "./jobs/cdl-a-dedicated-regional-atlanta/#apply"
check "$base/jobs.html" 'name="sms_consent"' "data-sms-consent"
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" 'name="sms_consent"' "data-sms-consent"
check "$base/jobs.html" 'sms_consent_text_version" value="2026-11-28"'
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" 'sms_consent_text_version" value="2026-11-28"'
check "$base/privacy/" "we text you only if you check the optional box"
check "$base/privacy/" "Landstar queries the Clearinghouse"
# Issue #61: hidden web_lead on recruiting forms; Meta application-reports
# privacy copy; footer / 404 "Privacy Policy and ad choices".
check "$base/jobs.html" 'name="web_lead"'
check "$base/jobs/cdl-a-dedicated-regional-atlanta/" 'name="web_lead"'
check "$base/privacy/" 'id="application-reports-to-meta"'
check "$base/privacy/" "Application reports to Meta"
check "$base/privacy/" 'event name ("CRMLead")'
check "$base/privacy/" "No sharing for marketing"
for page in / /jobs.html /carriers/ /jobs/cdl-a-dedicated-regional-atlanta/ /privacy/ /404.html; do
  check "$base$page" "Privacy Policy and ad choices"
done

echo "$fails failure(s)"
exit $((fails > 0))
