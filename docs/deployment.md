# Deploying OrderFlow

Everything here is a sequence of commands to run, in order, on a host you control. Nothing in
this document has been executed against a real host: this repository was built in a sandbox
with no Docker daemon and no hosting account. Treat the first run as the first run.

## What you are deploying

| Container | What it is | Listens |
| --- | --- | --- |
| `web` | Nginx serving the built React client and proxying `/api` to the API | 80 (published as 8080) |
| `api` | Express API, TypeScript run through `tsx` | 3000 (internal) |
| `worker` | Outbox relay, notifications, reservation expiry | none |
| `postgres` | PostgreSQL 16 | 5432 (internal) |
| `redis-queue`, `redis-cache` | Queue and cache, separate instances on purpose | 6379 (internal) |
| `mailcatcher` | Local mail UI for development | 1080 |

One origin is the supported topology: the browser talks to Nginx, Nginx talks to the API. That
is what keeps the refresh cookie same-site and the CORS allowlist trivial. If you split the
web client onto a static host, you need your own proxy for `/api`, or a cross-site cookie setup
that this project does not ship.

## Before you start

- A host that can run Docker Compose, or a platform that builds a Dockerfile.
- A PostgreSQL 16 database you can reach from that host.
- A domain or a public IP.
- A JWT secret: `openssl rand -base64 48`.
- A decision about mail: registration requires email verification, so with
  `EXPOSE_DEV_TOKENS=false` a new account is stuck unless `SMTP_URL` points at a working SMTP
  server. Either configure SMTP or create accounts with the seed script.

## 1. Get the code

```bash
git clone https://github.com/adelnomsan-cyber/orderflow-saas.git
cd orderflow-saas
```

## 2. Write the environment file

```bash
cp .env.example .env
```

Set at least these. The API validates the file at startup and refuses to run when a production
value is missing or still a development default.

| Variable | Production value | Why |
| --- | --- | --- |
| `NODE_ENV` | `production` | Turns on the startup checks and the Secure cookie |
| `DATABASE_URL` | your Postgres URL, as `orderflow_app` so row level security applies | Source of truth |
| `PAYMENT_PROVIDER` | `mock` | `mock`, `stripe` or `paymob`; see `docs/payments.md` |
| `PAYMOB_SECRET_KEY`, `PAYMOB_PUBLIC_KEY`, `PAYMOB_HMAC_SECRET` | none | required with `PAYMENT_PROVIDER=paymob` |
| `PAYMOB_INTEGRATION_ID` | none | needed before Paymob can take a payment; numeric |
| `PAYMOB_MODE` | `test` | `live` also needs `PAYMOB_ALLOW_LIVE=true` |
| `DATABASE_POOL_MAX` | `10` | Connection pool ceiling; keep it near 2-3x the database's cores (see `docs/benchmarks/README.md`) |
| `JWT_SECRET` | 32+ random characters | Startup refuses the development default |
| `APP_ORIGIN` | the public URL of the web container | The only origin allowed by CORS |
| `PAYMENT_WEBHOOK_SECRET` | a random string | Signs the mock provider's webhooks |
| `EXPOSE_DEV_TOKENS` | `false` | Startup refuses `true` in production |
| `SMTP_URL`, `MAIL_FROM` | your SMTP server | Verification and reset mail |
| `STORE` | `postgres` | Selects the Prisma adapter |

Optional: `REDIS_QUEUE_URL` (without it the worker uses an in-process queue), `REDIS_CACHE_URL`,
`RESERVATION_TTL_SECONDS` (default 900), `LOG_LEVEL`.

## 3. Build and start

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f api
```

Wait for `orderflow api listening`. If the container exits instead, the log names the variable
that failed validation.

## 4. Create the schema, then the demo data

```bash
docker compose run --rm api npx prisma migrate deploy
docker compose run --rm api npm run db:seed
```

The seed is not idempotent: a second run stops on the duplicate email. That is expected, not a
bug to work around. It creates two tenants with owners `owner@northwind.demo` and
`owner@kite.demo`, password `Str0ngPassword!23`.

## 5. Verify the deployment

```bash
bash scripts/smoke.sh https://your-host.example
```

It checks liveness, readiness, the web shell, a login with the seeded demo account, two
authenticated reads and that an unauthenticated request is refused, then prints `SMOKE OK`.
Against the local stack the same script works with `http://localhost:8080`.

Then open the URL on a phone: sign in with the demo account, create an order, take a payment,
ship it.

## 6. Before you hand the link to anyone

- Create your own account (or change the seeded passwords) and delete the demo tenants.
- Point `APP_ORIGIN` at the real URL.
- Terminate TLS in front of the web container. In production the refresh cookie is `Secure`,
  so a plain-HTTP deployment cannot hold a session; the symptom is a login that appears to work
  and then bounces straight back to the sign-in screen.
- Turn on the database provider's automated backups and restore one into a scratch database
  once, so you know the procedure works.
- Decide what the worker should do: for a demo it can stay idle, since the outbox drains on
  each tick and notifications go nowhere without SMTP.

## 7. Updating

```bash
git pull
docker compose build
docker compose run --rm api npx prisma migrate deploy
docker compose up -d
```

Migrations are forward-only and applied before the new containers take traffic. Never run a
destructive migration without taking a backup first.

## Rollback

Keep the previous image tags. For an application problem, roll the image back and keep the
schema. For a schema problem, restore the backup taken before the migration and then roll the
image back. Do not try to reverse a migration by hand in production.

## Free tier, without invented numbers

I have not verified any provider's current free allowance, and prices and limits change, so
this section names categories rather than numbers. Check the current terms at signup.

| Piece | What to look for |
| --- | --- |
| Host for the containers | something that runs `docker compose` on a small VM, or a platform that builds a Dockerfile and gives you a public port |
| PostgreSQL | a managed instance with automated backups; the demo needs very little storage |
| Redis | skip it for a demo: without `REDIS_QUEUE_URL` the worker uses an in-process queue |
| TLS | the platform's own certificate, or a reverse proxy in front of the web container |
| Mail | an SMTP relay, or seed the accounts and skip self-registration for the demo |

A single small VM running `docker compose up -d` with a managed Postgres is the least moving
parts, and it matches what `compose.yml` already describes.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| Container exits: `Invalid configuration: JWT_SECRET ...` | Production without a real secret |
| Container exits: `STORE=postgres requires DATABASE_URL` | `STORE` set, URL missing |
| Login succeeds, then every page bounces to sign-in | Serving over HTTP in production; the refresh cookie is `Secure` |
| Login returns 403 | The account's email is not verified; set `SMTP_URL` or use a seeded account |
| Web page is blank | The built client is not being served, or `/api` is not proxied to the API |
| `prisma migrate deploy` cannot connect | Wrong `DATABASE_URL`, or Postgres not reachable from the API container |
| 429 responses | Rate limits: `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX` |
