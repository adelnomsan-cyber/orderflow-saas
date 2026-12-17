import { useQuery } from '@tanstack/react-query';
import { Card, Empty, ErrorNote, Loading, Section } from '../components/ui';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import type { AuditEntry, Page } from '../lib/types';
import { formatDateTime, t } from '../lib/i18n';

export function AuditPage() {
  const { activeTenant, can } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const audit = useQuery({
    queryKey: ['audit', tenantId],
    queryFn: () => api<Page<AuditEntry>>(`/tenants/${tenantId}/audit-logs?limit=50`),
    enabled: Boolean(tenantId) && can('audit.read'),
  });

  if (!can('audit.read')) return <Empty title={t('audit.noAccess')} />;
  if (audit.isLoading) return <Loading />;
  if (audit.error) return <ErrorNote error={audit.error} />;

  return (
    <Section title={t('audit.title')}>
      {audit.data!.items.length === 0 ? (
        <Empty title={t('audit.nothing')} />
      ) : (
        <div className="space-y-2">
          {audit.data!.items.map((entry) => (
            <Card key={entry.id} className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{entry.action}</span>
                <span className="text-xs text-muted">{formatDateTime(entry.createdAt)}</span>
              </div>
              <p className="text-xs text-muted">
                {entry.entityType} {entry.entityId.slice(0, 8)} · request {entry.requestId.slice(0, 8)}
              </p>
            </Card>
          ))}
        </div>
      )}
    </Section>
  );
}
