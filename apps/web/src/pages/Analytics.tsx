import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, Empty, ErrorNote, Loading, Section } from '../components/ui';
import { api, money } from '../lib/api';
import { useSession } from '../lib/session';
import { formatDate, formatPercent, formatRate, t, unitCountLabel } from '../lib/i18n';
import type { AnalyticsReport } from '../lib/types';

const RANGES = [
  { days: 7, labelKey: 'analytics.range7' },
  { days: 30, labelKey: 'analytics.range30' },
  { days: 90, labelKey: 'analytics.range90' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** A figure, or an honest dash when the data cannot support one. */
function Figure({ label, value }: { label: string; value: string | null }) {
  return (
    <Card>
      <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
      {value === null ? (
        <p className="mt-1 text-2xl font-semibold text-muted" aria-label={t('analytics.noValue')}>
          —
        </p>
      ) : (
        <p className="mt-1 text-2xl font-semibold text-ink">{value}</p>
      )}
    </Card>
  );
}

/**
 * A bar per day, scaled to the best day in the period. No chart library and no smoothing: the
 * height of a bar is the money that came in that day, and a day with nothing is drawn as a flat
 * mark so a gap reads as a gap rather than as a missing row.
 */
function DailyChart({ daily, currency }: { daily: AnalyticsReport['daily']; currency: string }) {
  const values = daily.map((day) => Number(day.amountMinor));
  const peak = Math.max(0, ...values);
  const peakDay = daily.find((day) => Number(day.amountMinor) === peak);
  const summary = peakDay && peak > 0 ? t('analytics.peak', { amount: money(peakDay.amountMinor, currency) }) : t('analytics.nothingSold');

  return (
    <Card className="space-y-2">
      <div className="flex h-28 items-end gap-[2px]" role="img" aria-label={summary}>
        {daily.map((day) => {
          const amount = Number(day.amountMinor);
          const share = peak > 0 ? Math.max(0, amount) / peak : 0;
          return (
            <div
              key={day.date}
              className="flex h-full flex-1 items-end overflow-hidden rounded-sm bg-surface-2"
              title={t('analytics.dayAmount', { date: formatDate(day.date), amount: money(day.amountMinor, currency) })}
            >
              {amount > 0 ? (
                <span className="w-full rounded-sm bg-brand" style={{ height: `${Math.max(4, Math.round(share * 100))}%` }} />
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="flex justify-between text-xs text-muted">
        <span>{daily[0] ? formatDate(daily[0].date) : ''}</span>
        <span>{daily.length > 0 ? formatDate(daily[daily.length - 1]!.date) : ''}</span>
      </div>
      <p className="text-xs font-medium text-ink">{summary}</p>
      <p className="text-xs text-muted">{t('analytics.dailyHint')}</p>
    </Card>
  );
}

export function AnalyticsPage() {
  const { activeTenant, can } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const currency = activeTenant?.currency ?? 'USD';
  const [days, setDays] = useState(30);
  // The window is anchored once per mount so a re-render cannot move the period under the reader.
  const [anchor] = useState(() => new Date());
  const from = new Date(anchor.getTime() - days * DAY_MS).toISOString();
  const to = anchor.toISOString();

  const report = useQuery({
    queryKey: ['analytics', tenantId, days],
    queryFn: () => api<AnalyticsReport>(`/tenants/${tenantId}/reports/analytics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    enabled: Boolean(tenantId) && can('reports.financial.read'),
  });

  if (!can('reports.financial.read')) return <Empty title={t('analytics.noAccess')} />;
  if (!tenantId) return <Empty title={t('dashboard.noWorkspace')} hint={t('dashboard.noWorkspaceHint')} />;
  if (report.isLoading) return <Loading />;
  if (report.error) return <ErrorNote error={report.error} />;

  const data = report.data!;
  const change = data.revenue.netChangePct;

  return (
    <div className="space-y-6">
      <Section title={t('analytics.title')}>
        <div className="flex gap-2" role="group" aria-label={t('analytics.period')}>
          {RANGES.map((range) => (
            <button
              key={range.days}
              type="button"
              onClick={() => setDays(range.days)}
              aria-pressed={days === range.days}
              className={`min-h-11 flex-1 rounded-xl px-3 text-sm font-medium ring-1 transition ${
                days === range.days
                  ? 'bg-brand text-app ring-brand'
                  : 'bg-surface text-ink ring-line hover:bg-app'
              }`}
            >
              {t(range.labelKey)}
            </button>
          ))}
        </div>
      </Section>

      <Card className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-muted">{t('analytics.netRevenue')}</p>
        <p className="text-3xl font-semibold text-ink">{money(data.revenue.netMinor, currency)}</p>
        {change === null ? (
          <p className="text-xs text-muted">{t('analytics.noComparison')}</p>
        ) : (
          <p className={`text-sm font-medium ${change < 0 ? 'text-danger' : 'text-emerald-700 dark:text-emerald-300'}`}>
            {formatPercent(change)} <span className="font-normal text-muted">{t('analytics.vsPrevious')}</span>
          </p>
        )}
        <div className="flex justify-between border-t border-line pt-2 text-xs text-muted">
          <span>
            {t('dashboard.captured')} {money(data.revenue.capturedMinor, currency)}
          </span>
          <span>
            {t('dashboard.refunded')} {money(data.revenue.refundedMinor, currency)}
          </span>
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-3">
        <Figure label={t('analytics.averageOrder')} value={data.revenue.averageOrderMinor === null ? null : money(data.revenue.averageOrderMinor, currency)} />
        <Figure label={t('analytics.refundRate')} value={data.revenue.refundRatePct === null ? null : formatRate(data.revenue.refundRatePct)} />
        <Figure label={t('dashboard.paidOrders')} value={String(data.revenue.ordersPaid)} />
        <Figure label={t('analytics.repeatRate')} value={data.customers.ratePct === null ? null : formatRate(data.customers.ratePct)} />
      </div>

      <Section title={t('analytics.daily')}>
        <DailyChart daily={data.daily} currency={currency} />
      </Section>

      <Section title={t('analytics.topProducts')}>
        {data.topProducts.length === 0 ? (
          <Empty title={t('analytics.nothingSold')} hint={t('analytics.nothingSoldHint')} />
        ) : (
          <div className="space-y-2">
            {data.topProducts.map((product) => (
              <Card key={product.productId} className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">{product.name}</p>
                  <p className="truncate text-xs text-muted">
                    {product.sku} · {unitCountLabel(product.unitsSold)}
                  </p>
                </div>
                <span className="shrink-0 text-sm font-semibold text-ink">{money(product.revenueMinor, currency)}</span>
              </Card>
            ))}
          </div>
        )}
      </Section>

      <Section title={t('analytics.customers')}>
        <Card className="space-y-1">
          {data.customers.ratePct === null ? (
            <p className="text-sm text-muted">{t('analytics.noCustomers')}</p>
          ) : (
            <>
              <p className="text-sm text-ink">
                {t('analytics.customersBack', { repeat: data.customers.repeat, customers: data.customers.customers })}
              </p>
              <p className="text-xs text-muted">
                {t('analytics.repeatRate')} {formatRate(data.customers.ratePct)}
              </p>
            </>
          )}
        </Card>
      </Section>

      <Section title={t('analytics.stock')}>
        <Card className="space-y-1">
          <div className="flex justify-between text-sm">
            <span className="text-muted">{t('analytics.unitsOnHand')}</span>
            <span className="font-medium text-ink">{data.stock.units}</span>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-muted">{t('analytics.stockValue')}</span>
            <span className="font-medium text-ink">{money(data.stock.valueMinor, currency)}</span>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-muted">{t('dashboard.lowStock')}</span>
            <span className={`font-medium ${data.stock.lowStockCount > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-ink'}`}>
              {data.stock.lowStockCount}
            </span>
          </div>
        </Card>
      </Section>
    </div>
  );
}
