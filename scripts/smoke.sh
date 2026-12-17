#!/usr/bin/env bash
# Smoke test for a running deployment (or the local demo server).
#
#   ./scripts/smoke.sh https://your-host.example
#
# Checks the two health endpoints, the web shell, and one full read-only authenticated flow
# with the seeded demo account. Exits non-zero on the first failure.
set -euo pipefail

BASE="${1:-http://localhost:8080}"
EMAIL="${SMOKE_EMAIL:-owner@northwind.demo}"
PASSWORD="${SMOKE_PASSWORD:-Str0ngPassword!23}"

say() { printf '%s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

say "1. liveness"
curl -fsS "$BASE/health/live" | grep -q '"status":"ok"' || fail "liveness at $BASE/health/live"

say "2. readiness"
curl -fsS "$BASE/health/ready" | grep -q '"status":"ready"' || fail "readiness at $BASE/health/ready"

say "3. web shell"
curl -fsS "$BASE/" | grep -qi '<title>OrderFlow</title>' || fail "web shell at $BASE/"

say "4. login with the seeded demo account"
LOGIN=$(curl -fsS -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}") || fail "login"
TOKEN=$(printf '%s' "$LOGIN" | sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p')
[ -n "$TOKEN" ] || fail "no access token in the login response"
TENANT=$(printf '%s' "$LOGIN" | sed -n 's/.*"tenants":\[{"id":"\([^"]*\)".*/\1/p')
[ -n "$TENANT" ] || fail "the demo account has no workspace"

say "5. authenticated read: dashboard"
curl -fsS "$BASE/api/v1/tenants/$TENANT/reports/dashboard" -H "authorization: Bearer $TOKEN" \
  | grep -q '"orders"' || fail "dashboard"

say "6. authenticated read: orders"
curl -fsS "$BASE/api/v1/tenants/$TENANT/orders" -H "authorization: Bearer $TOKEN" \
  | grep -q '"items"' || fail "orders"

say "7. unauthenticated request is refused"
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/tenants/$TENANT/orders")
[ "$CODE" = "401" ] || fail "expected 401 without a token, got $CODE"

say "SMOKE OK: $BASE"
