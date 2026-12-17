# ADR 0001: Modular monolith with a separate worker

Status: accepted

## Context
The spec asks for explicit module boundaries, one API deployment and a separately deployable
worker, and warns against Kubernetes or microservices in the baseline.

## Decision
One API process, one worker process, one PostgreSQL database, module boundaries enforced by
directory and by the dependency rule (`packages/domain` imports nothing but Node built-ins;
services talk to repository interfaces). Providers are injected at a single composition root.

## Consequences
Cross-module transactions are cheap and correct, which is what inventory correctness needs. The
cost is that a module cannot be scaled or deployed on its own; if that becomes necessary, the
repository interfaces are already the seam along which a module could be extracted.
