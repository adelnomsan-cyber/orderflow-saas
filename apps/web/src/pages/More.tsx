import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Card, Section } from '../components/ui';
import { api, money } from '../lib/api';
import { useSession } from '../lib/session';
import type { SalesReport } from '../lib/types';
import { t } from '../lib/i18n';

export function MorePage() {
  const { activeTenant, can, user, role } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const sales = useQuery({
    queryKey: ['sales', tenantId],
    queryFn: () => api<SalesReport>(`/tenants/${tenantId}/reports/sales`),
    enabled: Boolean(tenantId) && can('reports.financial.read'),
  });

  const links = [
    { to: '/analytics', label: t('analytics.title'), visible: can('reports.financial.read') },
    { to: '/discounts', label: t('discounts.open'), visible: can('discounts.read') },
    { to: '/settings', label: t('settings.open'), visible: true },
    { to: '/team', label: t('team.title'), visible: true },
    { to: '/audit', label: t('audit.title'), visible: can('audit.read') },
  ].filter((link) => link.visible);

  return (
    <div className="space-y-4">
      <Section title={t('more.workspace')}>
        <Card className="space-y-1">
          <p className="text-sm font-medium">{activeTenant?.name}</p>
          <p className="text-xs text-muted">
            {user?.email} · {role ? t(`role.${role}`) : ''} · {activeTenant?.currency}
          </p>
        </Card>
      </Section>

      {can('reports.financial.read') && sales.data ? (
        <Section title={t('more.last30')}>
          <Card className="space-y-1">
            <div className="flex justify-between text-sm">
              <span>{t('dashboard.captured')}</span>
              <span>{money(sales.data.capturedMinor, activeTenant?.currency)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span>{t('dashboard.refunded')}</span>
              <span>-{money(sales.data.refundedMinor, activeTenant?.currency)}</span>
            </div>
            <div className="flex justify-between border-t border-line pt-1 text-sm font-semibold">
              <span>{t('more.net')}</span>
              <span>{money(sales.data.netMinor, activeTenant?.currency)}</span>
            </div>
          </Card>
        </Section>
      ) : null}

      <Section title={t('nav.more')}>
        <div className="space-y-2">
          {links.map((link) => (
            <Link key={link.to} to={link.to} className="block">
              <Card className="flex items-center justify-between">
                <span className="text-sm">{link.label}</span>
                <span aria-hidden>›</span>
              </Card>
            </Link>
          ))}
        </div>
      </Section>
    </div>
  );
}
