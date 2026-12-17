import type { Store } from '@orderflow/db';
import { createMemoryStore, createPrismaStore } from '@orderflow/db';
import type { AppConfig } from './config/env';
import { loadConfig } from './config/env';
import { createLogger, type Logger } from './core/logger';
import { LogMailer, SmtpMailer, type Mailer } from './core/mailer';
import { Argon2PasswordHasher, type PasswordHasher } from './security/password';
import { TokenService } from './security/tokens';
import { AuthService } from './modules/auth/auth-service';
import { TenantService } from './modules/tenants/tenant-service';
import { CatalogService } from './modules/catalog/catalog-service';
import { CustomerService } from './modules/customers/customer-service';
import { InventoryService } from './modules/inventory/inventory-service';
import { OrderService } from './modules/orders/order-service';
import { PaymentService } from './modules/payments/payment-service';
import { MockPaymentProvider } from './modules/payments/mock-payment-provider';
import { StripePaymentProvider } from './modules/payments/stripe-payment-provider';
import { PaymobPaymentProvider } from './modules/payments/paymob-payment-provider';
import type { PaymentProvider } from './modules/payments/payment-provider';
import { MockShippingProvider, type ShippingProvider } from './modules/shipping/shipping-provider';
import { ReportingService } from './modules/reporting/reporting-service';
import { MfaService } from './modules/auth/mfa-service';
import { DiscountService } from './modules/discounts/discount-service';

export interface Container {
  readonly config: AppConfig;
  readonly store: Store;
  readonly logger: Logger;
  readonly tokens: TokenService;
  readonly password: PasswordHasher;
  readonly mailer: Mailer;
  readonly payments: PaymentProvider;
  readonly shipping: ShippingProvider;
  readonly authService: AuthService;
  readonly tenantService: TenantService;
  readonly catalogService: CatalogService;
  readonly customerService: CustomerService;
  readonly inventoryService: InventoryService;
  readonly orderService: OrderService;
  readonly paymentService: PaymentService;
  readonly reportingService: ReportingService;
  readonly mfaService: MfaService;
  readonly discountService: DiscountService;
}

export interface ContainerOverrides {
  readonly config?: AppConfig;
  readonly store?: Store;
  readonly logger?: Logger;
  readonly password?: PasswordHasher;
  readonly mailer?: Mailer;
  readonly payments?: PaymentProvider;
  readonly shipping?: ShippingProvider;
}

const requireDatabaseUrl = (url: string | undefined): string => {
  if (!url) throw new Error('STORE=postgres requires DATABASE_URL');
  return url;
};

/** Payment provider factory (spec 07): the rest of the app only ever sees the interface. */
export function selectPaymentProvider(config: AppConfig): PaymentProvider {
  if (config.PAYMENT_PROVIDER === 'stripe') {
    if (!config.STRIPE_SECRET_KEY || !config.STRIPE_WEBHOOK_SECRET) {
      throw new Error('PAYMENT_PROVIDER=stripe requires STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET');
    }
    return new StripePaymentProvider({
      secretKey: config.STRIPE_SECRET_KEY,
      webhookSecret: config.STRIPE_WEBHOOK_SECRET,
      ...(config.STRIPE_API_BASE ? { apiBase: config.STRIPE_API_BASE } : {}),
    });
  }
  if (config.PAYMENT_PROVIDER === 'paymob') {
    if (!config.PAYMOB_SECRET_KEY || !config.PAYMOB_PUBLIC_KEY || !config.PAYMOB_HMAC_SECRET) {
      throw new Error('PAYMENT_PROVIDER=paymob requires PAYMOB_SECRET_KEY, PAYMOB_PUBLIC_KEY and PAYMOB_HMAC_SECRET');
    }
    return new PaymobPaymentProvider({
      secretKey: config.PAYMOB_SECRET_KEY,
      publicKey: config.PAYMOB_PUBLIC_KEY,
      hmacSecret: config.PAYMOB_HMAC_SECRET,
      ...(config.PAYMOB_INTEGRATION_ID ? { integrationId: config.PAYMOB_INTEGRATION_ID } : {}),
      mode: config.PAYMOB_MODE,
      allowLive: config.PAYMOB_ALLOW_LIVE,
      baseUrl: config.PAYMOB_BASE_URL,
      ...(config.PAYMOB_NOTIFICATION_URL ? { notificationUrl: config.PAYMOB_NOTIFICATION_URL } : {}),
      ...(config.PAYMOB_REDIRECTION_URL ? { redirectionUrl: config.PAYMOB_REDIRECTION_URL } : {}),
    });
  }
  return new MockPaymentProvider(config.PAYMENT_ACCOUNT, config.PAYMENT_WEBHOOK_SECRET);
}

/**
 * Composition root (spec 03: "inject dependencies at composition root"). Nothing below this
 * file constructs a provider or a store; tests override exactly the pieces they need.
 */
export function createContainer(overrides: ContainerOverrides = {}): Container {
  const config = overrides.config ?? loadConfig();
  const logger = overrides.logger ?? createLogger(config.LOG_LEVEL);
  const store =
    overrides.store ??
    (config.STORE === 'postgres'
      ? createPrismaStore(requireDatabaseUrl(config.DATABASE_URL), { poolMax: config.DATABASE_POOL_MAX })
      : createMemoryStore());
  const password = overrides.password ?? new Argon2PasswordHasher();
  const mailer =
    overrides.mailer ??
    (config.SMTP_URL ? new SmtpMailer(config.SMTP_URL, config.MAIL_FROM) : new LogMailer(logger));
  const tokens = new TokenService({
    secret: config.JWT_SECRET,
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    accessTtlSeconds: config.ACCESS_TOKEN_TTL_SECONDS,
  });
  const payments = overrides.payments ?? selectPaymentProvider(config);
  const shipping = overrides.shipping ?? new MockShippingProvider(config.SHIPPING_CARRIER);

  const orderService = new OrderService(config, shipping);
  const authService = new AuthService(config, password, tokens, mailer);

  return {
    config,
    store,
    logger,
    tokens,
    password,
    mailer,
    payments,
    shipping,
    authService,
    tenantService: new TenantService(tokens, mailer),
    catalogService: new CatalogService(),
    customerService: new CustomerService(),
    inventoryService: new InventoryService(),
    orderService,
    paymentService: new PaymentService(payments, orderService, config),
    reportingService: new ReportingService(),
    discountService: new DiscountService(),
    mfaService: new MfaService({
      encryptionKey: config.MFA_ENCRYPTION_KEY ?? config.JWT_SECRET,
      issuer: config.MFA_ISSUER,
    }),
  };
}
