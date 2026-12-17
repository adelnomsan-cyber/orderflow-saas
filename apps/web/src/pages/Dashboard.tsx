import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Badge, Card, Empty, ErrorNote, Loading, Section } from '../components/ui';
import { api, money } from '../lib/api';
import { useSession } from '../lib/session';
import type { Dashboard, Product, SalesReport } from '../lib/types';
import { t } from '../lib/i18n';

export function DashboardPage() {
  const { activeTenant, can } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const dashboard = useQuery({ queryKey: ['dashboard', tenantId], queryFn: () => api<Dashboard>(`/tenants/${tenantId}/reports/dashboard`), enabled: Boolean(tenantId) });
  const sales = useQuery({
    queryKey: ['sales', tenantId],
    queryFn: () => api<SalesReport>(`/tenants/${tenantId}/reports/sales`),
    enabled: Boolean(tenantId) && can('reports.financial.read'),
  });
  const products = useQuery({ queryKey: ['products', tenantId, 'all'], queryFn: () => api<{ items: Product[] }>(`/tenants/${tenantId}/products?limit=100`), enabled: Boolean(tenantId) });

  if (!tenantId) return <Empty title={t('dashboard.noWorkspace')} hint={t('dashboard.noWorkspaceHint')} />;
  if (dashboard.isLoading) return <Loading />;
  if (dashboard.error) return <ErrorNote error={dashboard.error} />;

  const data = dashboard.data!;
  const nameOf = (productId: string) => products.data?.items.find((product) => product.id === productId)?.name ?? productId.slice(0, 8);

  return (
    <div className="space-y-6">
      <Section title={t('dashboard.today')}>
        <div className="grid grid-cols-2 gap-3">
          <Card>
            <p className="text-xs uppercase tracking-wide text-muted">{t('dashboard.orders')}</p>
            <p className="mt-1 text-2xl font-semibold">{data.orders.total}</p>
          </Card>
          <Card>
            <p className="text-xs uppercase tracking-wide text-muted">{t('dashboard.lowStock')}</p>
            <p className="mt-1 text-2xl font-semibold">{data.lowStock.length}</p>
          </Card>
        </div>
      </Section>

      {can('reports.financial.read') ? (
        <Section
          title={t('dashboard.money')}
          action={<Link className="text-sm text-brand-strong" to="/analytics">{t('analytics.title')}</Link>}
        >
          {sales.isLoading ? <Loading /> : sales.error ? <ErrorNote error={sales.error} /> : (
            <Card className="space-y-2">
              <div className="flex items-baseline justify-between">
                <span className="text-sm text-muted">{t('dashboard.net30')}</span>
                <span className="text-xl font-semibold">{money(sales.data!.netMinor, activeTenant?.currency)}</span>
              </div>
              <div className="flex justify-between text-xs text-muted">
                <span>{t('dashboard.captured')} {money(sales.data!.capturedMinor, activeTenant?.currency)}</span>
                <span>{t('dashboard.refunded')} {money(sales.data!.refundedMinor, activeTenant?.currency)}</span>
              </div>
              <p className="text-xs text-muted">
                {sales.data!.ordersPaid} {sales.data!.ordersPaid === 1 ? t('dashboard.paidOrderOne') : t('dashboard.paidOrders')}
              </p>
            </Card>
          )}
        </Section>
      ) : null}

      <Section title={t('dashboard.byState')}>
        <Card>
          <div className="flex flex-wrap gap-2">
            {Object.entries(data.orders.byState).length === 0 ? (
              <p className="text-sm text-muted">{t('dashboard.noOrders')}</p>
            ) : (
              Object.entries(data.orders.byState).map(([state, count]) => (
                <span key={state} className="flex items-center gap-2 text-sm">
                  <Badge value={state} /> {count}
                </span>
              ))
            )}
          </div>
        </Card>
      </Section>

      <Section title={t('dashboard.lowStock')} action={<Link className="text-sm text-brand-strong" to="/stock">{t('dashboard.stock')}</Link>}>
        {data.lowStock.length === 0 ? (
          <Empty title={t('dashboard.stocked')} hint={t('dashboard.lowStockHint')} />
        ) : (
          <div className="space-y-2">
            {data.lowStock.map((row) => (
              <Card key={`${row.warehouseId}-${row.productId}`} className="flex items-center justify-between">
                <span className="text-sm">{nameOf(row.productId)}</span>
                <span className="text-sm font-semibold text-amber-700">{t('dashboard.left', { count: row.available })}</span>
              </Card>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
