# Benchmarks

Measured numbers, the method that produced them, and what they do not tell you. Nothing in
this file is a projection.

## Targets (proposed in the spec, not derived from these runs)

| Metric | Target | Conditions |
| --- | --- | --- |
| Read p95 | <= 300 ms | product and order lists, 25 rows, cursor pagination |
| Dashboard p95 | <= 500 ms | dashboard summary for a tenant |
| Order write p95 | <= 800 ms | create order, excluding external payment latency |
| Error rate | < 1% | unexpected errors; stock conflicts counted separately |
| Load profile | 50 VUs for 5 min after warmup | 2 tenants, 10k products, 50k orders |

## Environment these runs were made in

| | |
| --- | --- |
| CPU | 1 vCPU, Intel Xeon 6975P-C |
| RAM | 1.9 GB |
| Node | v22.24.0 |
| PostgreSQL | 19.0, same machine as the API (embedded, default settings, 100 max connections) |
| Store | Prisma adapter, connected as `orderflow_app` (non-owner, `NOBYPASSRLS`), so row level security is evaluated on every query |
| Dataset | 2 tenants, 10,000 products, 50,000 orders (1 line each), 1,000 customers, seeded in 1.4 s |
| Tool | `scripts/bench-load.ts` - a Node harness, **not k6** (see "What could not be run") |

One core shared by the API and PostgreSQL is the whole story of the numbers below. It is a
laptop-class box, not a benchmark host.

## Results

Three runs of the same workload: browse mix of product list (25 rows), order list (25 rows) and
dashboard, with one order write every tenth iteration, 1 s think time between iterations.

### Run A - the spec's load profile: 50 VUs, 77 s measured, pool 10

| Endpoint | n | p50 | p95 | p99 | max | target | met |
| --- | --- | --- | --- | --- | --- | --- | --- |
| list products | 2002 | 194 ms | 345 ms | 457 ms | 517 ms | p95 <= 300 | no |
| list orders | 2002 | 265 ms | 493 ms | 680 ms | 871 ms | p95 <= 300 | no |
| dashboard | 2002 | 301 ms | 612 ms | 811 ms | 944 ms | p95 <= 500 | no |
| create order | 193 | 731 ms | 992 ms | 1297 ms | 1361 ms | p95 <= 800 | no |

Throughput 80.5 req/s (6,199 requests), 150 order writes/min, 0 unexpected errors, 0 stock
conflicts. API CPU 21 s over 77 s = 0.27 of one core; peak RSS 281 MB; 11 database connections
(the pool's default ceiling of 10 plus the harness's own client).

### Run B - same 50 VUs with the pool raised to 25

| Endpoint | n | p50 | p95 | p99 | target | met |
| --- | --- | --- | --- | --- | --- | --- |
| list products | 1602 | 193 ms | 316 ms | 463 ms | p95 <= 300 | no |
| list orders | 1602 | 240 ms | 388 ms | 590 ms | p95 <= 300 | no |
| dashboard | 1602 | 255 ms | 445 ms | 622 ms | p95 <= 500 | yes |
| create order | 150 | 1767 ms | 2834 ms | 3037 ms | p95 <= 800 | no |

Throughput 80.7 req/s (4,956 requests), 0 errors, 26 database connections. Reads improved a
little, the write path got much worse.

### Run C - 5 VUs, 41 s measured, pool 10 (what one request costs when nothing queues)

| Endpoint | n | p50 | p95 | p99 | target | met |
| --- | --- | --- | --- | --- | --- | --- |
| list products | 188 | 13 ms | 45 ms | 59 ms | p95 <= 300 | yes |
| list orders | 188 | 28 ms | 59 ms | 103 ms | p95 <= 300 | yes |
| dashboard | 188 | 31 ms | 69 ms | 101 ms | p95 <= 500 | yes |
| create order | 15 | 57 ms | 106 ms | 106 ms | p95 <= 800 | yes |

Throughput 14.2 req/s, 0 errors. API CPU 0.09 of one core.

## What the numbers say

- **At 50 VUs this box misses every latency target; at 5 VUs it meets all of them with room.**
  Per-request cost is small (13-57 ms median). The p95s in Run A are queueing, not query cost.
- **Throughput plateaus at about 81 req/s whatever the pool size** (80.5 with 10 connections,
  80.7 with 25). One core shared by Node and PostgreSQL is the ceiling, not the pool.
- **A wider pool made writes worse, not better** (create-order p95 992 ms -> 2834 ms) while reads
  improved. More concurrent write transactions on one core means more lock waiting on inventory
  rows, which is the expected shape: a pool larger than the cores only moves the queue into the
  database. Keep `DATABASE_POOL_MAX` near 2-3x the database's cores.
- **Correctness held under load.** In all three runs: no negative `on_hand` or `reserved`, every
  product's ledger matched its movements, no order item belonging to another tenant, no foreign
  tenant order, and no response that leaked another tenant's product id (checked on every
  twentieth list response).

What this does not establish: what the app does with more cores, a separate database host, or
five minutes of sustained load. Run it there before quoting any of these numbers as the app's
performance.

## Reproducing

```bash
# full profile from the spec (5 minutes at 50 VUs); needs a session that can hold ~6 minutes
BENCH_WARMUP=45 BENCH_DURATION=300 BENCH_VUS=50 npx tsx scripts/bench-load.ts

# the same script with a wider pool, to separate pool from CPU
BENCH_POOL=25 BENCH_DURATION=60 BENCH_VUS=50 npx tsx scripts/bench-load.ts
```

The script starts its own PostgreSQL, applies the migrations, creates the `orderflow_app` role,
seeds the dataset, runs the API in-process against it and writes `/tmp/bench/results.json`.
`tests/load/order-flow.js` is the k6 script with the same workload and thresholds, for a host
that has k6.

## What could not be run here

- **k6.** There is no k6 binary on this machine and no package manager access to install one, so
  the numbers above come from `scripts/bench-load.ts`. It measures the same requests, tags and
  percentiles as the k6 script, but it is a different tool and its numbers are not k6 numbers.
- **A five-minute window.** Each shell command here is capped at about two minutes, so the
  measured windows are 77 s, 61 s and 41 s rather than 300 s. The harness takes `BENCH_DURATION`,
  so the full profile runs unchanged on a host or CI job that can hold it.
- **Database CPU and memory separately.** PostgreSQL ran in the same process group on the same
  single core, so per-process database cost could not be isolated; only the API's own CPU is
  reported.
- **Docker, nginx and a second machine.** None are available here, so no network hop, TLS
  termination or proxy overhead is included.
