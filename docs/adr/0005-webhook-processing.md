# ADR 0005: Verify, persist, then reconcile webhooks

Status: accepted

## Context
Webhook endpoints are unauthenticated by design, delivered at least once, and can arrive out of
order or after the order they refer to has moved on.

## Decision
The route is mounted before the JSON parser so the signature is checked over the raw bytes. A
valid event is persisted with a unique `(provider, provider_account, event_id)` key before any
business effect, then reconciled: amount and currency must match the attempt, order state only
advances from `PENDING_PAYMENT` to `PAID` on a verified capture, and a capture that arrives after
the reservation was released triggers an idempotent refund plus an exception event.

## Consequences
Duplicate deliveries are cheap no-ops and a crash mid-processing leaves a durable record to
retry. The browser redirect is never trusted; only a verified event or a provider status query
moves money.
