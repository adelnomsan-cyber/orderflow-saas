# Benchmarks

Nothing here is a measured result yet. This file records the method so a number, when it
appears, can be trusted and reproduced.

## Targets (proposed, not measured)

| Metric | Target | Conditions |
| --- | --- | --- |
| Read p95 | <= 300 ms | product and order lists, 25 rows, cursor pagination |
| Dashboard p95 | <= 500 ms | dashboard summary for a tenant |
| Order write p95 | <= 800 ms | create order, excluding external payment latency |
| Error rate | < 1% | unexpected errors; stock conflicts counted separately |
| Load profile | 50 VUs for 5 min after warmup | 2 tenants, 10k products, 50k orders |

## Method

1. Seed with `npm run db:seed -- --load` against PostgreSQL (once the Prisma adapter lands).
2. Warm up 60 s, then run `k6 run tests/load/order-flow.js` with `BASE_URL`, `ACCESS_TOKEN`
   and `TENANT_ID` set.
3. Record p50/p95/p99, throughput, CPU and memory for the API, the database and the box.
4. Re-run with the suggested indexes from the spec applied and keep both reports.

## Not yet done

- No k6 run has been executed for this repository.
- The write-path benchmark needs the Prisma adapter, which is not implemented yet.
