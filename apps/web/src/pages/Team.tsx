import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, ErrorNote, Field, Loading, Section, Select } from '../components/ui';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import type { Member, Role } from '../lib/types';
import { t } from '../lib/i18n';

export function TeamPage() {
  const { activeTenant, can, user } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'MANAGER' | 'STAFF' | 'VIEWER'>('STAFF');
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const members = useQuery({
    queryKey: ['members', tenantId],
    queryFn: () => api<{ items: Member[] }>(`/tenants/${tenantId}/members`),
    enabled: Boolean(tenantId),
  });

  const invite = useMutation({
    mutationFn: () =>
      api<{ invitationId: string; devInvitationToken?: string }>(`/tenants/${tenantId}/invitations`, {
        method: 'POST',
        body: { email, role },
      }),
    onSuccess: (result) => {
      setEmail('');
      setError(null);
      setNotice(
        result.devInvitationToken
          ? `Invitation created. Demo token: ${result.devInvitationToken}`
          : t('team.invitationSent'),
      );
    },
    onError: setError,
  });

  const updateRole = useMutation({
    mutationFn: (input: { id: string; role: Role }) =>
      api(`/tenants/${tenantId}/members/${input.id}`, { method: 'PATCH', body: { role: input.role } }),
    onSuccess: async () => {
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['members', tenantId] });
    },
    onError: setError,
  });

  return (
    <div className="space-y-4">
      <Section title={t('team.members')}>
        {members.isLoading ? (
          <Loading />
        ) : members.error ? (
          <ErrorNote error={members.error} />
        ) : (
          <div className="space-y-2">
            {members.data!.items.map((member) => (
              <Card key={member.id} className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{member.displayName ?? member.email}</p>
                  <p className="truncate text-xs text-muted">{member.email}</p>
                </div>
                {can('members.write') && member.userId !== user?.id ? (
                  <select
                    aria-label={`Role for ${member.email}`}
                    value={member.role}
                    onChange={(event) => updateRole.mutate({ id: member.id, role: event.target.value as Role })}
                    className="min-h-11 rounded-xl border border-line bg-surface px-2 text-sm"
                  >
                    {(['OWNER', 'MANAGER', 'STAFF', 'VIEWER'] as Role[]).map((option) => (
                      <option key={option} value={option}>
                        {option.toLowerCase()}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Badge value={member.status === 'ACTIVE' ? member.role : 'SUSPENDED'} />
                )}
              </Card>
            ))}
          </div>
        )}
      </Section>

      {can('members.write') ? (
        <Section title={t('team.invite')}>
          <Card className="space-y-3">
            <Field label={t('common.email')} name="inviteEmail" type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
            <Select label={t('common.role')} value={role} onChange={(event) => setRole(event.target.value as typeof role)}>
              <option value="MANAGER">{t('role.MANAGER')}</option>
              <option value="STAFF">{t('role.STAFF')}</option>
              <option value="VIEWER">{t('role.VIEWER')}</option>
            </Select>
            <ErrorNote error={error} />
            {notice ? <p className="rounded-xl bg-emerald-50 p-3 text-xs text-emerald-800">{notice}</p> : null}
            <Button className="w-full" disabled={!email || invite.isPending} onClick={() => invite.mutate()}>
              {invite.isPending ? t('common.sending') : 'Send invitation'}
            </Button>
          </Card>
        </Section>
      ) : null}
    </div>
  );
}
