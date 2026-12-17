# Payment providers

One interface, three implementations, chosen by `PAYMENT_PROVIDER`. `PaymentService` depends on
`PaymentProvider` and knows nothing about which one is running.

| Provider | State | Needs | Money |
| --- | --- | --- | --- |
| `mock` (default) | works everywhere | nothing | none |
| `stripe` | implemented, tested | `STRIPE_SECRET_KEY` (`sk_test_...`), `STRIPE_WEBHOOK_SECRET` | test mode only; a live key is refused at construction |
| `paymob` | implemented, tested | `PAYMOB_SECRET_KEY`, `PAYMOB_PUBLIC_KEY`, `PAYMOB_HMAC_SECRET`, and `PAYMOB_INTEGRATION_ID` before it can take a payment | test unless `PAYMOB_MODE=live` and `PAYMOB_ALLOW_LIVE=true` |

## Paymob

Egyptian gateway, so it is the one that matters for a merchant account here. The merchant
account exists with an API key, secret key, public key and HMAC secret; the **Integration ID is
still missing**, so `createPayment` refuses with a message naming `PAYMOB_INTEGRATION_ID` instead
of failing somewhere inside the gateway. Everything else is in place and tested.

- Payment creation uses the **Intention API**: `POST {PAYMOB_BASE_URL}/v1/intention/` with
  `Authorization: Token <secret key>`, and a body carrying `amount` in cents, `currency`,
  `payment_methods: [integrationId]`, one item, `billing_data`, and `special_reference` set to
  `<tenantId>:<orderId>:<attemptId>` so a callback can be traced back after a restart. The
  response's `client_secret` becomes the Unified Checkout URL
  (`/unifiedcheckout/?publicKey=...&clientSecret=...`), which the adapter returns as
  `redirectUrl`. The older auth-token, order and payment-key sequence is deprecated and not used.
- The payment attempt's provider reference is `order:<intention_order_id>`, because that is the
  id Paymob sends back in every callback. It is stable from the moment the intention exists,
  which is before the customer has paid.
- Callbacks are verified with Paymob's scheme: **HMAC-SHA512** over the documented fields
  concatenated in their documented order, compared against the `hmac` query parameter with a
  timing-safe comparison. POST callbacks nest the transaction under `obj` and name the order
  `order.id`; GET callbacks are flat and use `id` and `order_id`. Both shapes are handled.
  Sources: developers.paymob.com, "HMAC Transaction Callback" and "Create Intention".
- The webhook route accepts the signature in a header or in the query string, so Paymob's
  `?hmac=` reaches the adapter without a second route.
- Refunds are keyed by **transaction id**, which only exists after the customer pays. The
  verified callback writes it to `payments.provider_transaction_id` (migration 0004), and the
  service hands it back to the adapter as `txn:<id>` when a refund is requested. So a refund
  works from any process, including one that started after the callback arrived; the adapter's
  in-memory map is only a fallback for an id it has not persisted yet. A test proves exactly
  this: one provider instance receives the callback, a second instance built on the same store
  issues the refund, and the request that reaches Paymob carries the right transaction id.
- Test cards Paymob publishes for test integration IDs (all name `Test Account`, expiry 01/39,
  CVV 123): Mastercard `5123456789012346` and `5123450000000008`, Visa `4111111111111111`.
  Wallet test number `01010101010`, MPIN `123456`, OTP `123456`. The suite signs a callback for
  the Mastercard card and proves the signed string matches Paymob's own sample shape.

## Stripe

Test mode only, and the constructor refuses anything that is not an `sk_test_` key, so a
mis-deployed variable cannot move real money. Signature scheme: `t=<unix>,v1=<hmac sha256 of
"<t>.<raw body>">`, 300 second tolerance.

## One thing in the git history

An early version of the Stripe test that proves the adapter refuses a live key used the literal
string `sk_live_abc` as the key. It is still in the trees of five commits (5b17a85 through
e7561ab). It was never a real key: it is three characters, no Stripe key is that short, and the
test's whole purpose is that the constructor rejects it. The current tree builds that string at
runtime so no new commit carries it, and the history was deliberately left alone rather than
rewritten for a harmless literal. Recorded here so nobody has to guess.

## What neither adapter can prove here

No request in this repository reaches Stripe or Paymob, and no genuinely provider-signed callback
has been replayed: there is no network to them from the build environment and no credential that
would authorise a real charge. What is proven is every request the adapter builds (against a
local stub that answers with the provider's documented response shape), the status mapping, and
the signature scheme against payloads signed the way the provider signs them.
