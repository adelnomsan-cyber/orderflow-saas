import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { totp, verifyTotp } from '@orderflow/domain';
import { createApp } from '../../apps/api/src/app';
import { createContainer } from '../../apps/api/src/container';
import { createLogger } from '../../apps/api/src/core/logger';
import { createAccount, createHarness, testConfig } from '../support/test-app';

/**
 * Two-factor authentication (P2). The rules these tests hold:
 *  - the secret is shown once, inside the otpauth URI, and no endpoint reads it back
 *  - a right password with the factor on creates no session until a code is presented
 *  - a recovery code works once and is spent
 *  - turning it off needs a working second factor
 *  - with enforcement on, a privileged role without a factor cannot use the tenant API
 */
const secretFrom = (otpauthUrl: string): string => new URL(otpauthUrl).searchParams.get('secret') as string;

const enroll = async (h: ReturnType<typeof createHarness>, token: string) => {
  const enrolled = await request(h.app)
    .post('/api/v1/auth/mfa/enroll')
    .set('authorization', `Bearer ${token}`)
    .send({});
  expect(enrolled.status).toBe(201);
  return {
    otpauthUrl: enrolled.body.otpauthUrl as string,
    recoveryCodes: enrolled.body.recoveryCodes as string[],
    secret: secretFrom(enrolled.body.otpauthUrl as string),
  };
};

describe('two-factor authentication', () => {
  it('shows the secret once at enrolment and never again', async () => {
    const h = createHarness();
    const owner = await createAccount(h, 'mfa-enroll@a.example');
    const { otpauthUrl, recoveryCodes, secret } = await enroll(h, owner.accessToken);

    expect(otpauthUrl.startsWith('otpauth://totp/')).toBe(true);
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(recoveryCodes).toHaveLength(10);

    const status = await request(h.app)
      .get('/api/v1/auth/mfa')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(status.body).toMatchObject({ enabled: false, recoveryCodesRemaining: 10 });
    expect(JSON.stringify(status.body)).not.toContain(secret);
    expect(status.body.secret).toBeUndefined();
    expect(status.body.otpauthUrl).toBeUndefined();

    // Enrolling again before confirming replaces the pending secret rather than returning one.
    const again = await request(h.app)
      .post('/api/v1/auth/mfa/enroll')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({});
    expect(again.status).toBe(201);
    expect(again.body.otpauthUrl).not.toBe(otpauthUrl);
  });

  it('refuses to confirm with a wrong code, then confirms with the right one', async () => {
    const h = createHarness();
    const owner = await createAccount(h, 'mfa-confirm@a.example');
    const { secret } = await enroll(h, owner.accessToken);

    const wrong = await request(h.app)
      .post('/api/v1/auth/mfa/confirm')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: '000000' });
    expect(wrong.status).toBe(401);

    const confirmed = await request(h.app)
      .post('/api/v1/auth/mfa/confirm')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: totp(secret) });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.enabled).toBe(true);

    // Confirming twice is a conflict, not a silent success.
    const twice = await request(h.app)
      .post('/api/v1/auth/mfa/confirm')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: totp(secret) });
    expect(twice.status).toBe(409);
  });

  it('creates no session on the password alone, and completes login with a code', async () => {
    const h = createHarness();
    const owner = await createAccount(h, 'mfa-login@a.example');
    const { secret } = await enroll(h, owner.accessToken);
    await request(h.app)
      .post('/api/v1/auth/mfa/confirm')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: totp(secret) })
      .expect(200);

    const login = await request(h.app)
      .post('/api/v1/auth/login')
      .send({ email: owner.email, password: 'Str0ngPassword!23' });
    expect(login.status).toBe(401);
    expect(login.body.error.code).toBe('MFA_REQUIRED');
    const mfaToken = login.body.error.details.mfaToken as string;
    expect(mfaToken).toBeTruthy();
    // No refresh cookie was set, because no session exists yet.
    expect(login.headers['set-cookie']).toBeUndefined();
    // The challenge token is not an access token.
    await request(h.app)
      .get(`/api/v1/tenants/${owner.tenantId}/products`)
      .set('authorization', `Bearer ${mfaToken}`)
      .expect(401);

    const badCode = await request(h.app)
      .post('/api/v1/auth/mfa/verify-login')
      .send({ mfaToken, code: '000000' });
    expect(badCode.status).toBe(401);

    const completed = await request(h.app)
      .post('/api/v1/auth/mfa/verify-login')
      .send({ mfaToken, code: totp(secret) });
    expect(completed.status).toBe(200);
    expect(completed.body.accessToken).toBeTruthy();
    const cookies = completed.headers['set-cookie'];
    expect(Array.isArray(cookies) ? cookies.join(';') : String(cookies)).toContain('of_rt=');

    await request(h.app)
      .get(`/api/v1/tenants/${owner.tenantId}/products`)
      .set('authorization', `Bearer ${completed.body.accessToken}`)
      .expect(200);
  });

  it('spends a recovery code once and counts down what is left', async () => {
    const h = createHarness();
    const owner = await createAccount(h, 'mfa-recovery@a.example');
    const { secret, recoveryCodes } = await enroll(h, owner.accessToken);
    await request(h.app)
      .post('/api/v1/auth/mfa/confirm')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: totp(secret) })
      .expect(200);

    const challenge = await request(h.app)
      .post('/api/v1/auth/login')
      .send({ email: owner.email, password: 'Str0ngPassword!23' });
    const mfaToken = challenge.body.error.details.mfaToken as string;

    // Typed the way a person would: upper case, with the dash.
    const first = await request(h.app)
      .post('/api/v1/auth/mfa/verify-login')
      .send({ mfaToken, code: recoveryCodes[0]!.toUpperCase() });
    expect(first.status).toBe(200);

    const replay = await request(h.app)
      .post('/api/v1/auth/mfa/verify-login')
      .send({ mfaToken, code: recoveryCodes[0]! });
    expect(replay.status).toBe(401);

    const status = await request(h.app)
      .get('/api/v1/auth/mfa')
      .set('authorization', `Bearer ${first.body.accessToken}`)
      .expect(200);
    expect(status.body.recoveryCodesRemaining).toBe(9);
  });

  it('needs a working code to turn the factor off', async () => {
    const h = createHarness();
    const owner = await createAccount(h, 'mfa-disable@a.example');
    const { secret } = await enroll(h, owner.accessToken);
    await request(h.app)
      .post('/api/v1/auth/mfa/confirm')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: totp(secret) })
      .expect(200);

    const wrong = await request(h.app)
      .post('/api/v1/auth/mfa/disable')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: '000000' });
    expect(wrong.status).toBe(401);
    const stillOn = await request(h.app)
      .get('/api/v1/auth/mfa')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(stillOn.body.enabled).toBe(true);

    await request(h.app)
      .post('/api/v1/auth/mfa/disable')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: totp(secret) })
      .expect(204);

    const off = await request(h.app)
      .get('/api/v1/auth/mfa')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(off.body).toMatchObject({ enabled: false, recoveryCodesRemaining: 0 });

    // With the factor off, the password alone is enough again.
    const login = await request(h.app)
      .post('/api/v1/auth/login')
      .send({ email: owner.email, password: 'Str0ngPassword!23' });
    expect(login.status).toBe(200);
  });

  it('blocks a privileged role without a factor when enforcement is on', async () => {
    // The account is built with enforcement off (its own setup needs tenant routes), then the
    // same store is served by an app that enforces it, which is how a policy change reaches a
    // running deployment.
    const h = createHarness();
    const owner = await createAccount(h, 'mfa-enforced@a.example');
    const strict = createApp(
      createContainer({
        config: testConfig({ MFA_REQUIRED_FOR_PRIVILEGED: 'true' }),
        store: h.store,
        logger: createLogger('silent'),
      }),
    );

    const blocked = await request(strict)
      .get(`/api/v1/tenants/${owner.tenantId}/products`)
      .set('authorization', `Bearer ${owner.accessToken}`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.message).toMatch(/Two-factor/);

    // Account routes still work, so the user can enrol.
    const { secret } = await enroll(h, owner.accessToken);
    await request(h.app)
      .post('/api/v1/auth/mfa/confirm')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: totp(secret) })
      .expect(200);

    await request(strict)
      .get(`/api/v1/tenants/${owner.tenantId}/products`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
  });

  it('rejects a code that is valid but outside the window', async () => {
    const h = createHarness();
    const owner = await createAccount(h, 'mfa-window@a.example');
    const { secret } = await enroll(h, owner.accessToken);
    const stale = totp(secret, Date.now() - 5 * 60 * 1000);
    expect(verifyTotp(secret, stale, { at: Date.now() })).toBe(false);
    const response = await request(h.app)
      .post('/api/v1/auth/mfa/confirm')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: stale });
    expect(response.status).toBe(401);
  });
});
