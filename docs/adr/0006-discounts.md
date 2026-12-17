# ADR 0006: Discounts

Status: accepted (P2, FR-10 "advanced discounts")

## Context

The spec names "advanced discounts" as a P2 item and lists, in its design-patterns table, a
Strategy pattern for "discount policies when multiple policies exist". It does not say what a
discount is, whether codes stack, when the money is taken off, or what a refund returns on a
discounted order. Those are the decisions that make the feature safe or unsafe, because a
discount changes what the customer owes, what the provider captures, what a refund can return,
and what every report sums.

The existing system has one place where an order gets its price: `OrderService.create`, inside
the same transaction that reserves stock. Payments read `order.totalMinor`. Refunds are capped
at the captured payment amount. Reports sum captured payments minus successful refunds.

## Decision

**A discount is a code with a value, a window and two limits.** `discounts` holds the code, its
kind (`PERCENTAGE` or `FIXED_AMOUNT`), its value (basis points or minor units), an optional
validity window, an optional minimum order value, an optional total usage limit and an optional
per-customer limit. A percentage is stored in basis points so all arithmetic is integer
arithmetic on the server; the interface accepts a human number and converts once.

**An order carries at most one discount, and nothing is applied automatically.** The person
names the code at order creation, or applies one to an unpaid order. A second code on the same
order is refused with `DISCOUNT_ALREADY_APPLIED`. The spec's Strategy hint anticipates several
policies being able to apply; this system resolves that by letting a human choose, not by
running a chain of policies and picking a winner. Stacking is where "what does the customer owe"
stops being explainable on a receipt and where a refund stops being reversible: with two
discounts you must decide which one a partial refund reverses first. `priceOrder` is the single
seam where a policy chain could later be introduced, without changing the rest of the money path.

**The discount applies to the subtotal and never exceeds it.** A fixed amount larger than the
order discounts it to the maximum the order is worth. A percentage rounds half up to the minor
unit, once, on the order, never per line.

**The minimum order value compares against the subtotal before the discount.** A "spend 100, get
10% off" code is about what the customer chose to buy, not about what they pay afterwards.

**The validity window is half-open: `startsAt <= now < endsAt`.** A code with no window is valid
while it is active. An inactive code is refused with `DISCOUNT_INACTIVE`, which is distinct from
`DISCOUNT_EXPIRED` and `DISCOUNT_NOT_STARTED`, because "not yet", "no longer" and "switched off"
are three different conversations with a customer.

**Usage is counted on order creation, and released when an order is cancelled or expired.** The
count is taken over live orders (`state NOT IN ('CANCELLED','EXPIRED')`), so a burst of unpaid
orders cannot overshoot a limit, and a cancelled attempt does not burn a customer's single use.
The count and the redemption happen inside one transaction with the discount row locked
(`SELECT ... FOR UPDATE` in PostgreSQL; serialized transactions in the in-memory store), so the
last permitted use cannot be sold twice.

**The amount granted is frozen on the order and on the redemption row.** `orders.subtotal_minor`,
`orders.discount_minor` and `orders.discount_code` are copies taken at the time, with a database
check that `total_minor = subtotal_minor - discount_minor`. The redemption row stores the money
taken off. Editing a code's value later cannot rewrite a past order, which is why the value, the
kind and the currency are not editable at all: a wrong value is a new code and a deactivated old
one.

**Refunds need no new arithmetic.** A payment is created for `order.totalMinor`, which is already
the discounted total, and the refund ceiling is the captured amount. A refund of a discounted
order therefore returns what was actually paid, and can never return more. This was checked
before building: the refund path reads the payment, not the order, so nothing had to change.

**Reports agree by construction, and product revenue is net of the discount.** Revenue comes from
captured payments, which are post-discount. Both the sales report and analytics carry
`discountMinor` (discounts granted on the paid orders in the period), so `captured + discount` is
the gross value of what was ordered. Per-product revenue is the money actually paid for the line:
an order-level discount is spread across the lines proportionally by largest remainder, so the
shares add up to the discount exactly and the products sum back to the captured amount.

**A code that would leave nothing to pay is refused (`DISCOUNT_ZERO_TOTAL`).** A payment is a
positive amount in every provider, and this system has no settlement path that marks an order
PAID without one. Allowing a 100% discount would leave a free order stuck in PENDING_PAYMENT
until it expired. Free orders need their own settlement path; until that exists, the code is
refused rather than silently creating an order that can never complete.

**Codes are tenant-scoped, unique case-insensitively per tenant, and covered by row level
security** like every other tenant-owned table.

## Consequences

- The order's price is decided in one place, in the same transaction as the stock reservation, so
  there is no window in which an order exists with a price that was never checked.
- An order can be repriced only before any money moves: after a payment attempt exists, the
  amount is what the provider was told. Applying a code then is refused with
  `INVALID_STATE_TRANSITION`, not silently applied to a receipt.
- A code that rounds to nothing (a 1-minor-unit order at 1%) is not recorded as a redemption, so
  it does not consume a limited use for a discount nobody received. The order carries no code.
- Changing a code's value means creating a new code. This is a deliberate limitation: it keeps
  history honest at the cost of a little more administration.
- Per-product revenue after a discount is an allocation, not an observation. It sums to the money
  that was captured, which is the property that matters for reporting, but no single line of it
  was ever charged to a customer on its own.
- Free orders are not supported yet (see `DISCOUNT_ZERO_TOTAL`).

## Alternatives rejected

- **Stacking multiple codes with a defined order of application.** Rejected: it makes refunds
  ambiguous and the receipt unreadable, and the spec's Strategy hint does not require it.
- **Auto-applying the best available code.** Rejected: it silently changes what a customer is
  charged based on rules they did not choose, and it makes the price depend on every code in the
  tenant at the moment of ordering.
- **Storing the discount only on the order, not in its own table.** Rejected: usage limits and
  the per-customer limit need a countable record, and a report needs to know which code produced
  which money.
- **Applying the discount to each line and summing.** Rejected: per-line rounding drifts from the
  order total, and the drift has to be absorbed somewhere, which is exactly the class of bug that
  makes a receipt disagree with a payment.
- **Editing a code's value in place.** Rejected: two receipts with the same code and different
  money is worse than making an administrator create a second code.
