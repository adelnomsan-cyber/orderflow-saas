# Security

## Reporting a vulnerability

Open a private security advisory on this repository (Security, then "Report a vulnerability"),
or email the maintainer if the advisory form is not available to you. Please do not open a public
issue for a vulnerability.

Include what you did, what happened, and what you expected. A proof of concept helps but a clear
description is enough. Expect an acknowledgement within a few days; this is a personal project,
not a staffed product, so there is no paid support contract behind it.

## What this project is, in security terms

OrderFlow is a portfolio project: a demonstration of multi-tenant SaaS engineering that is
built to be read and run, not a hardened product. Saying what it does not do is more useful than
a badge:

- **No real money moves.** The default payment provider is a mock. The Stripe adapter refuses any
  key that is not `sk_test_`. The Paymob adapter is in test mode unless `PAYMOB_MODE=live` and
  `PAYMOB_ALLOW_LIVE=true` are both set, and no card data ever reaches this code: the provider's
  hosted checkout page handles the card.
- **No production secrets exist in this repository.** `.env.example` holds placeholders. There is
  no `.env` in git history, and the only provider-shaped strings in history are local development
  values (`orderflow:orderflow` on localhost, `whsec_dev_mock_secret`, `sk_test_local_not_a_real_key`).
  One older commit range contains a fake live-key literal inside a test that proves the Stripe
  adapter refuses live keys: the live-key prefix followed by three characters, obviously not a
  real key, and never one. It is gone from the current tree, and `docs/payments.md` records it
  so nobody has to wonder.
- **No email is sent by default.** Without `SMTP_URL` the mailer logs instead of sending.
- **Not hardened for the open internet.** There is no WAF, no MFA, no per-tenant quota, no rate
  limiting at the edge, and no automated dependency patching beyond Dependabot. TLS termination,
  backups and secret management are the operator's job, described in `docs/deployment.md`.
- **No penetration test has been run.** What has been verified is written down with the test that
  proves it, in the README's proof table and `docs/security/threat-model.md`.

## In scope

Anything in this repository's own code: authentication and session handling, tenant isolation,
authorization and role capabilities, the payment webhook signature checks, idempotency and
refund ceilings, the order state machine, and anything that lets one tenant read or change
another tenant's data. Cross-tenant access that survives the database policies is the most
interesting class of bug here, and `tests/integration/rls.test.ts` shows how to test for it.

## Out of scope

- The demo credentials published in the README and on the login screen. They are meant to be
  public; a deployment that keeps them is a deployment problem, not a vulnerability.
- Findings that need a modified local build, or that only affect the development seed.
- Vulnerabilities in third-party dependencies with no exploitable path through this code (report
  them upstream, or open an issue so Dependabot picks it up).
- Denial of service by volume against a demo deployment, and anything requiring the host, the
  database or the reverse proxy to be misconfigured first.
- The mock payment and shipping providers, which exist to make the demo runnable offline.

## What is already in place

Argon2id password hashing, short-lived access tokens with rotating refresh tokens and reuse
detection, tenant membership checked on every request, capability checks per route, row level
security in PostgreSQL with a non-owner application role, signed webhook verification with
timestamp tolerance, an append-only audit log enforced by a database trigger, idempotency keys
on the write path, and a dependency audit gate in CI.
