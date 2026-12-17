import type { Express } from 'express';
import type { Response } from 'supertest';
import { createMemoryStore, type MemoryStore } from '@orderflow/db';
import { createApp } from '../../apps/api/src/app';
import { createContainer, type Container } from '../../apps/api/src/container';
import { loadConfig, type AppConfig } from '../../apps/api/src/config/env';
import { MockPaymentProvider } from '../../apps/api/src/modules/payments/mock-payment-provider';
import { createLogger } from '../../apps/api/src/core/logger';

export interface TestHarness {
  readonly app: Express;
  readonly store: MemoryStore;
  readonly container: Container;
  readonly provider: MockPaymentProvider;
  readonly config: AppConfig;
}

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    STORE: 'memory',
    JWT_SECRET: 'test-secret-value-that-is-long-enough-32',
    EXPOSE_DEV_TOKENS: 'true',
    LOG_LEVEL: 'silent',
    AUTH_RATE_LIMIT_MAX: '1000',
    RATE_LIMIT_MAX: '10000',
    PAYMENT_WEBHOOK_SECRET: 'whsec_test_secret_value',
    PAYMENT_ACCOUNT: 'acct_test',
    ...overrides,
  } as NodeJS.ProcessEnv);
}

export function createHarness(
  overrides: Record<string, string> = {},
  deps: { readonly payments?: import('../../apps/api/src/modules/payments/payment-provider').PaymentProvider } = {},
): TestHarness {
  const config = testConfig(overrides);
  const store = createMemoryStore();
  const provider = (deps.payments as MockPaymentProvider | undefined) ??
    new MockPaymentProvider(config.PAYMENT_ACCOUNT, config.PAYMENT_WEBHOOK_SECRET);
  const container = createContainer({
    config,
    store,
    payments: provider,
    logger: createLogger('silent'),
  });
  return { app: createApp(container), store, container, provider, config };
}

export const refreshCookie = (res: Response): string => {
  const cookies = res.headers['set-cookie'];
  const list = Array.isArray(cookies) ? cookies : cookies ? [cookies] : [];
  const match = list.map((cookie) => cookie.split(';')[0] ?? '').find((cookie) => cookie.startsWith('of_rt='));
  if (!match) throw new Error('no refresh cookie in response');
  return match.slice('of_rt='.length);
};

export interface Account {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly userId: string;
  readonly email: string;
  readonly tenantId: string;
  readonly warehouseId: string;
}

/** Registers, verifies, logs in and creates a workspace: the happy path every other test builds on. */
export async function createAccount(
  harness: TestHarness,
  email: string,
  options: { organizationName?: string; role?: never } = {},
): Promise<Account> {
  const { default: request } = await import('supertest');
  const password = 'Str0ngPassword!23';
  const register = await request(harness.app)
    .post('/api/v1/auth/register')
    .send({ email, password, displayName: email.split('@')[0] });
  if (register.status !== 201) throw new Error(`register failed: ${register.status} ${JSON.stringify(register.body)}`);
  const verificationToken = register.body.devVerificationToken as string;
  await request(harness.app).post('/api/v1/auth/verify-email').send({ token: verificationToken }).expect(204);
  const login = await request(harness.app).post('/api/v1/auth/login').send({ email, password });
  if (login.status !== 200) throw new Error(`login failed: ${login.status} ${JSON.stringify(login.body)}`);
  const accessToken = login.body.accessToken as string;
  const refreshToken = refreshCookie(login);

  const tenant = await request(harness.app)
    .post('/api/v1/tenants')
    .set('authorization', `Bearer ${accessToken}`)
    .send({ name: options.organizationName ?? `${email.split('@')[0]} co`, currency: 'USD' });
  if (tenant.status !== 201) throw new Error(`tenant failed: ${tenant.status} ${JSON.stringify(tenant.body)}`);
  const tenantId = tenant.body.id as string;
  const warehouses = await request(harness.app)
    .get(`/api/v1/tenants/${tenantId}/warehouses`)
    .set('authorization', `Bearer ${accessToken}`)
    .expect(200);
  return {
    accessToken,
    refreshToken,
    userId: login.body.user.id as string,
    email,
    tenantId,
    warehouseId: warehouses.body.items[0].id as string,
  };
}

export async function addMember(
  harness: TestHarness,
  owner: Account,
  email: string,
  role: 'MANAGER' | 'STAFF' | 'VIEWER',
): Promise<Account> {
  const { default: request } = await import('supertest');
  const invite = await request(harness.app)
    .post(`/api/v1/tenants/${owner.tenantId}/invitations`)
    .set('authorization', `Bearer ${owner.accessToken}`)
    .send({ email, role });
  if (invite.status !== 201) throw new Error(`invite failed: ${invite.status} ${JSON.stringify(invite.body)}`);
  const token = invite.body.devInvitationToken as string;

  const password = 'Str0ngPassword!23';
  const register = await request(harness.app)
    .post('/api/v1/auth/register')
    .send({ email, password, displayName: email.split('@')[0] });
  await request(harness.app)
    .post('/api/v1/auth/verify-email')
    .send({ token: register.body.devVerificationToken })
    .expect(204);
  const login = await request(harness.app).post('/api/v1/auth/login').send({ email, password }).expect(200);
  const accessToken = login.body.accessToken as string;
  await request(harness.app)
    .post(`/api/v1/tenants/${owner.tenantId}/invitations/accept`)
    .set('authorization', `Bearer ${accessToken}`)
    .send({ token })
    .expect(201);
  return {
    accessToken,
    refreshToken: refreshCookie(login),
    userId: login.body.user.id as string,
    email,
    tenantId: owner.tenantId,
    warehouseId: owner.warehouseId,
  };
}

export async function createProduct(
  harness: TestHarness,
  account: Account,
  input: { sku: string; name: string; priceMinor: string },
): Promise<string> {
  const { default: request } = await import('supertest');
  const res = await request(harness.app)
    .post(`/api/v1/tenants/${account.tenantId}/products`)
    .set('authorization', `Bearer ${account.accessToken}`)
    .send(input);
  if (res.status !== 201) throw new Error(`product failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.id as string;
}

export async function receiveStock(
  harness: TestHarness,
  account: Account,
  productId: string,
  quantity: number,
): Promise<void> {
  const { default: request } = await import('supertest');
  const res = await request(harness.app)
    .post(`/api/v1/tenants/${account.tenantId}/inventory/adjustments`)
    .set('authorization', `Bearer ${account.accessToken}`)
    .send({ productId, warehouseId: account.warehouseId, onHandDelta: quantity, reason: 'supplier delivery' });
  if (res.status !== 201) throw new Error(`stock failed: ${res.status} ${JSON.stringify(res.body)}`);
}

export async function createCustomer(harness: TestHarness, account: Account, name = 'Acme Buyer'): Promise<string> {
  const { default: request } = await import('supertest');
  const res = await request(harness.app)
    .post(`/api/v1/tenants/${account.tenantId}/customers`)
    .set('authorization', `Bearer ${account.accessToken}`)
    .send({ name, email: `${name.replace(/\s+/g, '.').toLowerCase()}@example.com` });
  if (res.status !== 201) throw new Error(`customer failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.id as string;
}

export async function createOrder(
  harness: TestHarness,
  account: Account,
  body: { customerId: string; items: { productId: string; quantity: number }[]; warehouseId?: string },
) {
  const { default: request } = await import('supertest');
  return request(harness.app)
    .post(`/api/v1/tenants/${account.tenantId}/orders`)
    .set('authorization', `Bearer ${account.accessToken}`)
    .send(body);
}
