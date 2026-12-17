# ADR 0003: An in-memory store behind the same repository interfaces

Status: accepted, temporary

## Context
The suite must prove transaction behaviour (rollback, last-unit race, one release per
reservation) without requiring a database on every developer machine or in a sandbox without
PostgreSQL.

## Decision
Define repository interfaces in `packages/db`, implement them twice: the in-memory store used by
tests and the demo, and (next milestone) Prisma. `Store.transaction` snapshots and restores in
memory, and will map to `$transaction` with `SELECT ... FOR UPDATE` on PostgreSQL.

## Consequences
Tests exercise the real services and real invariants. The risk is a divergence between the two
adapters, so the PostgreSQL adapter must run the same integration suite against a live database
before it can be called done. Until then the README says the adapter is not built.
