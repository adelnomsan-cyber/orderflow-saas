# ADR 0002: Money as integer minor units with explicit serialization

Status: accepted

## Context
Order totals must never drift through floating point, and PostgreSQL `BIGINT` does not survive
`JSON.stringify` as a `bigint`.

## Decision
Money is `bigint` minor units inside the process, `BIGINT` in PostgreSQL, and a decimal string
in every JSON body. Quantities are integers. All sums are computed server-side; a client never
sends a total.

## Consequences
No rounding surprises and no silent precision loss. The cost is that every boundary needs an
explicit conversion, which is why `packages/domain/src/money.ts` is the only place that parses
or serializes amounts.
