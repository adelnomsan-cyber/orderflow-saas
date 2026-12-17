# ADR 0004: Opaque rotating refresh tokens with family revocation

Status: accepted

## Context
A stolen access token should be short-lived, and a stolen refresh token should be detectable.

## Decision
Access tokens are 15-minute JWTs with a fixed algorithm, issuer, audience and expiry. Refresh
tokens are 32 random bytes, stored only as a SHA-256 hash, grouped in a family with a 7-day
absolute lifetime. Every refresh rotates the token; presenting an already-rotated token revokes
the whole family.

## Consequences
Replay of a leaked refresh token ends the session instead of extending it. The revocation has to
survive the failed request, so it runs in its own transaction rather than inside the transaction
that is about to roll back (this is why `revokeCompromisedFamily` exists).
