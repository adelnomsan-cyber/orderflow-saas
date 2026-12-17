# Threat model and controls

Mapped to OWASP API Security Top 10 (2023). Every control below is enforced in code that the
test suite exercises, except where marked P1.

| Threat | Control | Where |
| --- | --- | --- |
| Credential attacks | Argon2id (19 MiB, t=2, p=1), generic auth failures, email verification before login, per-IP auth rate limit, single-use hashed reset tokens | `security/password.ts`, `modules/auth`, `middleware/rate-limit.ts` |
| Token theft and replay | 15-minute JWT with fixed alg/iss/aud, opaque hashed refresh tokens, rotation, family revocation on reuse, sessions revoked on password reset | `security/tokens.ts`, `modules/auth/auth-service.ts` |
| BOLA / tenant leakage | Membership resolved per request, 404 for foreign or absent tenants, tenant-scoped repositories, composite foreign keys, role-based response allowlists | `middleware/tenant.ts`, `core/serializers.ts`, `prisma/schema.prisma` |
| Injection / XSS | Zod strict schemas on every body and query, parameterized queries through Prisma, CSP via Helmet, no raw HTML | `core/validation.ts`, `app.ts` |
| CSRF / CORS | Access token in the Authorization header, refresh token in a Secure HttpOnly SameSite=strict cookie scoped to `/api/v1/auth`, exact origin allowlist | `app.ts`, `http/auth-router.ts` |
| Resource abuse | 100 kb body limit, bounded pagination (max 100), per-IP limits, request timeouts at the proxy, bounded worker batches | `app.ts`, `core/pagination` in domain |
| Secrets and supply chain | No secrets in the repository, `.env.example` only, lockfile committed, dependency audit and secret scan in CI, non-root container | `.github/workflows/ci.yml`, `infra/docker` |
| Payment forgery and replay | Raw-body signature verification with timestamp tolerance, durable dedupe, server-computed totals, idempotency keys, verified capture before fulfillment | `modules/payments` |
| Cross-tenant read or write that slips past the service layer | RLS on 18 tenant tables, default deny with no context, transaction-local `set_config`, non-owner application role with no BYPASSRLS, worker and webhook paths opt in with `app.system` | `0003_row_level_security`, `scripts/setup-app-role.sql`, `tests/integration/rls.test.ts` |
| Insider or buggy write paths | Append-only audit table enforced by a database trigger, redacted metadata, audit written in the same transaction as the change | `0002_integrity_checks`, `modules/audit` |

## Not in P0

- MFA, per-tenant quotas, WAF, and a hosted demo with TLS termination.
- Stripe sandbox: the adapter interface exists; the implementation is P1.

## Residual risks

- The in-memory store has no durable write-ahead log; a crash loses state. It is not the
  production adapter.
- Rate limiting is per instance, not shared across replicas.
- Logs include request ids and entity ids; they never include tokens, passwords or card data.
