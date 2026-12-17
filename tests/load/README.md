# Load testing

Two ways to put the stack under load. They drive the same requests; only the tool differs.

## k6, from a different machine

k6 is a single binary, so the generator does not have to live with the API. That is the point:
the numbers in `docs/benchmarks/README.md` were produced with the generator in the same process
as the API on one core, which measures the box, not the app.

1. **Reach the stack.** A local `docker compose up` publishes the API on `localhost:3000`; on
   another machine that becomes the host's address, and `APP_ORIGIN` plus the CORS allowlist must
   include it. Through the web proxy the base URL is `http://<host>:8080` and the same paths work.
2. **Seed a target tenant.** `docker compose exec -T api npm run db:seed` creates the demo
   tenants; for a spec-sized dataset use the seeder in `scripts/bench-load.ts` (2 tenants, 10k
   products, 50k orders) against the same database.
3. **Get a token.** `curl -s -X POST http://<host>:3000/api/v1/auth/login -H 'content-type:
   application/json' -d '{"email":"owner@northwind.demo","password":"Str0ngPassword!23"}'` and
   take `accessToken` and `tenants[0].id`.
4. **Run it.**

   ```bash
   k6 run tests/load/order-flow.js \
     -e BASE_URL=http://<host>:3000 \
     -e ACCESS_TOKEN=<token> \
     -e TENANT_ID=<tenant id>
   ```

   Without k6 installed, the container image runs the same script:

   ```bash
   docker run --rm -i --network host grafana/k6 run \
     -e BASE_URL=http://localhost:3000 -e ACCESS_TOKEN=<token> -e TENANT_ID=<tenant id> \
     - < tests/load/order-flow.js
   ```

The script's thresholds are the spec's: p95 under 300 ms for product and order lists, under
500 ms for the dashboard, error rate below 1%. k6 exits non-zero when a threshold is crossed, so
it can gate a release once the hardware baseline is agreed.

Notes for a remote generator:

- The API rate-limits per IP (`RATE_LIMIT_MAX` per `RATE_LIMIT_WINDOW_SECONDS`). Raise it for the
  load host or the run measures the limiter.
- 50 virtual users from one machine is about 150 requests per second with a one second think
  time; check the generator's own CPU before blaming the API.
- Run against a database that enforces row level security (`orderflow_app`, see
  `docs/security/rls.md`) so the numbers include the policy cost.

## The Node harness (what the recorded numbers used)

```bash
BENCH_WARMUP=45 BENCH_DURATION=300 BENCH_VUS=50 npx tsx scripts/bench-load.ts
```

Starts an embedded PostgreSQL, seeds it, runs the API in-process and records p50/p95/p99,
throughput, CPU, RSS and the under-load invariants to `/tmp/bench/results.json`. Use it when k6
is not available; it is not k6 and its numbers are not k6 numbers.
