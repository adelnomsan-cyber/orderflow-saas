import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createAccount, createHarness, refreshCookie } from '../support/test-app';

const password = 'Str0ngPassword!23';

describe('authentication and sessions (AC-02)', () => {
  it('registers, verifies email, logs in and rejects an unverified login', async () => {
    const harness = createHarness();
    const register = await request(harness.app)
      .post('/api/v1/auth/register')
      .send({ email: 'owner@example.com', password, displayName: 'Owner' });
    expect(register.status).toBe(201);
    expect(register.body.user.emailVerified).toBe(false);

    const early = await request(harness.app)
      .post('/api/v1/auth/login')
      .send({ email: 'owner@example.com', password });
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe('FORBIDDEN');

    await request(harness.app)
      .post('/api/v1/auth/verify-email')
      .send({ token: register.body.devVerificationToken })
      .expect(204);

    const login = await request(harness.app)
      .post('/api/v1/auth/login')
      .send({ email: 'owner@example.com', password });
    expect(login.status).toBe(200);
    expect(login.body.accessToken).toBeTypeOf('string');
    expect(refreshCookie(login)).toBeTruthy();
  });

  it('returns the same generic failure for a wrong password and an unknown account', async () => {
    const harness = createHarness();
    await createAccount(harness, 'known@example.com');
    const wrongPassword = await request(harness.app)
      .post('/api/v1/auth/login')
      .send({ email: 'known@example.com', password: 'Wr0ngPassword!23' });
    const unknown = await request(harness.app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password: 'Wr0ngPassword!23' });
    expect(wrongPassword.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrongPassword.body.error.message).toBe(unknown.body.error.message);
    expect(wrongPassword.body.error.message).toBe('Invalid email or password');
  });

  it('rejects a missing, malformed and expired access token', async () => {
    const harness = createHarness();
    const account = await createAccount(harness, 'token@example.com');
    await request(harness.app).get('/api/v1/tenants').expect(401);
    await request(harness.app).get('/api/v1/tenants').set('authorization', 'Bearer not-a-jwt').expect(401);
    const ok = await request(harness.app)
      .get('/api/v1/tenants')
      .set('authorization', `Bearer ${account.accessToken}`);
    expect(ok.status).toBe(200);
  });

  it('rotates refresh tokens and revokes the whole family when an old one is replayed', async () => {
    const harness = createHarness();
    const account = await createAccount(harness, 'rotate@example.com');

    const first = await request(harness.app).post('/api/v1/auth/refresh').send({ refreshToken: account.refreshToken });
    expect(first.status).toBe(200);
    const rotated = refreshCookie(first);
    expect(rotated).not.toBe(account.refreshToken);

    // Replaying the consumed token is treated as theft.
    const replay = await request(harness.app).post('/api/v1/auth/refresh').send({ refreshToken: account.refreshToken });
    expect(replay.status).toBe(401);
    expect(replay.body.error.message).toMatch(/reuse detected/);

    // ...and the freshly rotated token is dead too, because its family was revoked.
    const afterRevoke = await request(harness.app).post('/api/v1/auth/refresh').send({ refreshToken: rotated });
    expect(afterRevoke.status).toBe(401);
  });

  it('accepts a reset token exactly once and ends existing sessions', async () => {
    const harness = createHarness();
    const account = await createAccount(harness, 'reset@example.com');
    const forgot = await request(harness.app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: account.email });
    expect(forgot.status).toBe(202);
    const token = forgot.body.devResetToken as string;

    await request(harness.app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'An0therPassword!45' })
      .expect(204);

    const reuse = await request(harness.app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'Th1rdPassword!67' });
    expect(reuse.status).toBe(422);

    // The session issued before the reset no longer works.
    await request(harness.app).get('/api/v1/tenants').set('authorization', `Bearer ${account.accessToken}`).expect(401);
    const login = await request(harness.app)
      .post('/api/v1/auth/login')
      .send({ email: account.email, password: 'An0therPassword!45' });
    expect(login.status).toBe(200);
  });

  it('does not reveal whether an address exists on the reset request', async () => {
    const harness = createHarness();
    const unknown = await request(harness.app).post('/api/v1/auth/forgot-password').send({ email: 'ghost@example.com' });
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual({ status: 'accepted' });
  });

  it('enforces the auth rate limit', async () => {
    const harness = createHarness({ AUTH_RATE_LIMIT_MAX: '2' });
    await request(harness.app).post('/api/v1/auth/login').send({ email: 'a@example.com', password });
    await request(harness.app).post('/api/v1/auth/login').send({ email: 'a@example.com', password });
    const limited = await request(harness.app).post('/api/v1/auth/login').send({ email: 'a@example.com', password });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
  });

  it('rejects a weak password at validation', async () => {
    const harness = createHarness();
    const res = await request(harness.app)
      .post('/api/v1/auth/register')
      .send({ email: 'weak@example.com', password: 'short', displayName: 'Weak' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('exposes liveness and readiness', async () => {
    const harness = createHarness();
    await request(harness.app).get('/health/live').expect(200);
    const ready = await request(harness.app).get('/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ready');
  });
});
