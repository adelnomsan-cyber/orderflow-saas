import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, Empty, ErrorNote, Field, Loading, Section, Select } from '../components/ui';
import { api, money, toMinorInput } from '../lib/api';
import { useSession } from '../lib/session';
import { formatDate, t } from '../lib/i18n';
import type { Discount, Page } from '../lib/types';

/**
 * Discount codes: create them, see how many live orders used them, switch them off.
 *
 * The value of a code is fixed when it is created: an order keeps its own copy of what it was
 * granted, so editing a percentage in place would make the same code mean two things on two
 * receipts. A wrong value is a new code and a deactivated old one, which is why the only
 * post-creation control here is active/inactive.
 */
export function DiscountsPage() {
  const { activeTenant, can } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const currency = activeTenant?.currency ?? 'USD';
  const queryClient = useQueryClient();

  const [showForm, setShowForm] = useState(false);
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<'PERCENTAGE' | 'FIXED_AMOUNT'>('PERCENTAGE');
  const [percent, setPercent] = useState('10');
  const [amount, setAmount] = useState('');
  const [minOrder, setMinOrder] = useState('');
  const [usageLimit, setUsageLimit] = useState('');
  const [perCustomer, setPerCustomer] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [error, setError] = useState<unknown>(null);

  const discounts = useQuery({
    queryKey: ['discounts', tenantId],
    queryFn: () => api<Page<Discount>>(`/tenants/${tenantId}/discounts?limit=50`),
    enabled: Boolean(tenantId) && can('discounts.read'),
  });

  const create = useMutation({
    mutationFn: () =>
      api<Discount>(`/tenants/${tenantId}/discounts`, {
        method: 'POST',
        body: {
          code,
          kind,
          ...(kind === 'PERCENTAGE' ? { percent: Number(percent) } : { amountMinor: toMinorInput(amount) }),
          ...(minOrder ? { minOrderMinor: toMinorInput(minOrder) } : {}),
          ...(usageLimit ? { usageLimit: Number(usageLimit) } : {}),
          ...(perCustomer ? { perCustomerLimit: Number(perCustomer) } : {}),
          ...(endsAt ? { endsAt: new Date(`${endsAt}T23:59:59`).toISOString() } : {}),
        },
      }),
    onSuccess: async () => {
      setShowForm(false);
      setCode('');
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['discounts', tenantId] });
    },
    onError: setError,
  });

  const toggle = useMutation({
    mutationFn: (discount: Discount) =>
      api<Discount>(`/tenants/${tenantId}/discounts/${discount.id}`, {
        method: 'PATCH',
        body: { active: !discount.active },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['discounts', tenantId] });
    },
    onError: setError,
  });

  if (!can('discounts.read')) return <Empty title={t('error.FORBIDDEN')} />;
  if (!tenantId) return <Empty title={t('dashboard.noWorkspace')} hint={t('dashboard.noWorkspaceHint')} />;

  const describe = (discount: Discount): string =>
    discount.kind === 'PERCENTAGE'
      ? `${(discount.percentBp ?? 0) / 100}%`
      : money(discount.amountMinor ?? '0', discount.currency);

  return (
    <div className="space-y-4">
      <Section
        title={t('discounts.title')}
        action={
          can('discounts.write') ? (
            <Button variant="ghost" onClick={() => setShowForm((open) => !open)}>
              {showForm ? t('common.close') : t('discounts.new')}
            </Button>
          ) : null
        }
      >
        <p className="text-xs text-muted">{t('discounts.hint')}</p>
      </Section>

      {showForm ? (
        <Card className="space-y-3">
          <Field
            label={t('discounts.code')}
            name="code"
            placeholder={t('discounts.codePlaceholder')}
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
          />
          <Select label={t('discounts.kind')} value={kind} onChange={(event) => setKind(event.target.value as 'PERCENTAGE' | 'FIXED_AMOUNT')}>
            <option value="PERCENTAGE">{t('discounts.percentage')}</option>
            <option value="FIXED_AMOUNT">{t('discounts.fixed')}</option>
          </Select>
          {kind === 'PERCENTAGE' ? (
            <Field label={t('discounts.percent')} name="percent" inputMode="decimal" value={percent} onChange={(event) => setPercent(event.target.value)} />
          ) : (
            <Field
              label={`${t('discounts.amount')} (${currency})`}
              name="amount"
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          )}
          <Field
            label={`${t('discounts.minOrder')} (${currency})`}
            name="minOrder"
            inputMode="decimal"
            value={minOrder}
            onChange={(event) => setMinOrder(event.target.value)}
          />
          <div className="flex gap-2">
            <div className="flex-1">
              <Field
                label={t('discounts.usageLimit')}
                name="usageLimit"
                inputMode="numeric"
                value={usageLimit}
                onChange={(event) => setUsageLimit(event.target.value)}
              />
            </div>
            <div className="flex-1">
              <Field
                label={t('discounts.perCustomer')}
                name="perCustomer"
                inputMode="numeric"
                value={perCustomer}
                onChange={(event) => setPerCustomer(event.target.value)}
              />
            </div>
          </div>
          <Field label={t('discounts.endsAt')} name="endsAt" type="date" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} />
          <ErrorNote error={error} />
          <Button
            className="w-full"
            disabled={create.isPending || code.trim().length < 2}
            onClick={() => create.mutate()}
          >
            {create.isPending ? t('common.creating') : t('discounts.create')}
          </Button>
        </Card>
      ) : null}

      {discounts.isLoading ? (
        <Loading />
      ) : discounts.error ? (
        <ErrorNote error={discounts.error} />
      ) : discounts.data!.items.length === 0 ? (
        <Empty title={t('discounts.empty')} hint={t('discounts.emptyHint')} />
      ) : (
        <div className="space-y-2">
          {discounts.data!.items.map((discount) => (
            <Card key={discount.id} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p data-testid="discount-code" className="truncate text-sm font-semibold text-ink">
                    {discount.code}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {describe(discount)}
                    {discount.minOrderMinor ? ` · ${t('discounts.minOrder')} ${money(discount.minOrderMinor, discount.currency)}` : ''}
                  </p>
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${discount.active ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-400/15 dark:text-emerald-200' : 'bg-surface-2 text-ink'}`}>
                  {discount.active ? t('discounts.active') : t('discounts.inactive')}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs text-muted">
                <span>
                  {discount.usageLimit === null
                    ? t('discounts.usedOnly', { used: discount.usage })
                    : t('discounts.usedOf', { used: discount.usage, limit: discount.usageLimit })}
                  {discount.endsAt ? ` · ${t('discounts.endsAt')} ${formatDate(discount.endsAt)}` : ''}
                </span>
                {can('discounts.write') ? (
                  <button
                    type="button"
                    className="text-xs font-medium text-brand-strong"
                    disabled={toggle.isPending}
                    onClick={() => toggle.mutate(discount)}
                  >
                    {discount.active ? t('discounts.deactivate') : t('discounts.activate')}
                  </button>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
