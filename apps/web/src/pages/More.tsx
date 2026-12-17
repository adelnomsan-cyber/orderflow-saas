import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Card, Section } from '../components/ui';
import { api, money } from '../lib/api';
import { useSession } from '../lib/session';
import type { SalesReport } from '../lib/types';

export function MorePage() {
  const { activeTenant, can, user, role } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const sales = useQuery({
    queryKey: ['sales', tenantId],
    queryFn: () => api<SalesReport>(`/tenants/${tenantId}/reports/sales`),
    enabled: Boolean(tenantId) && can('reports.financial.read'),
  });

  const links = [
    { to: '/team', label: 'Team and roles', visible: true },
    { to: '/audit', label: 'Audit log', visible: can('audit.read') },
  ].filter((link) => link.visible);

  return (
    <div className="space-y-4">
      <Section title="Workspace">
        <Card className="space-y-1">
          <p className="text-sm font-medium">{activeTenant?.name}</p>
          <p className="text-xs text-slate-500">
            {user?.email} · {role?.toLowerCase()} · {activeTenant?.currency}
          </p>
        </Card>
      </Section>

      {can('reports.financial.read') && sales.data ? (
        <Section title="Last 30 days">
          <Card className="space-y-1">
            <div className="flex justify-between text-sm">
              <span>Captured</span>
              <span>{money(sales.data.capturedMinor, activeTenant?.currency)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span>Refunded</span>
              <span>-{money(sales.data.refundedMinor, activeTenant?.currency)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-1 text-sm font-semibold">
              <span>Net</span>
              <span>{money(sales.data.netMinor, activeTenant?.currency)}</span>
            </div>
          </Card>
        </Section>
      ) : null}

      <Section title="Settings">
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
