import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Badge, Button, Card, ErrorNote, Field, Loading, Section } from '../components/ui';
import { api, dateTime, money } from '../lib/api';
import { useSession } from '../lib/session';
import type { Order, Payment } from '../lib/types';

export function OrderDetailPage() {
  const { orderId } = useParams();
  const { activeTenant, can } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const [refundAmount, setRefundAmount] = useState('');

  const order = useQuery({
    queryKey: ['order', tenantId, orderId],
    queryFn: () => api<Order>(`/tenants/${tenantId}/orders/${orderId}`),
    enabled: Boolean(tenantId && orderId),
  });
  const payments = useQuery({
    queryKey: ['payments', tenantId, orderId],
    queryFn: () => api<{ items: Payment[] }>(`/tenants/${tenantId}/orders/${orderId}/payments`),
    enabled: Boolean(tenantId && orderId) && can('orders.write'),
    retry: false,
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['order', tenantId, orderId] });
    await queryClient.invalidateQueries({ queryKey: ['payments', tenantId, orderId] });
    await queryClient.invalidateQueries({ queryKey: ['inventory', tenantId] });
  };

  const action = (path: string, body: unknown = {}) => async () => {
    try {
      setError(null);
      await api(`/tenants/${tenantId}${path}`, { method: 'POST', body });
      await refresh();
    } catch (caught) {
      setError(caught);
    }
  };

  const refund = useMutation({
    mutationFn: () =>
      api(`/tenants/${tenantId}/payments/${payments.data!.items[0]?.id}/refunds`, {
        method: 'POST',
        body: { amountMinor: String(Math.round(Number(refundAmount) * 100)), reason: 'requested in app' },
      }),
    onSuccess: async () => {
      setRefundAmount('');
      await refresh();
    },
    onError: setError,
  });

  if (order.isLoading) return <Loading />;
  if (order.error) return <ErrorNote error={order.error} />;
  const data = order.data!;
  const payment = payments.data?.items[0];
  const expiring = data.state === 'PENDING_PAYMENT' ? dateTime(data.expiresAt) : null;

  return (
    <div className="space-y-4">
      <button type="button" className="text-sm text-blue-600" onClick={() => navigate(-1)}>
        ← Back
      </button>

      <Card className="space-y-2">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-semibold">Order #{data.number}</h1>
          <Badge value={data.state} />
        </div>
        <p className="text-2xl font-semibold">{money(data.totalMinor, data.currency)}</p>
        <p className="text-xs text-slate-500">
          Created {dateTime(data.createdAt)}
          {expiring ? ` · reservation expires ${expiring}` : ''}
        </p>
        {data.shippedAt ? <p className="text-xs text-slate-500">Shipped {dateTime(data.shippedAt)}</p> : null}
        {data.deliveredAt ? <p className="text-xs text-slate-500">Delivered {dateTime(data.deliveredAt)}</p> : null}
      </Card>

      <Section title="Items">
        <Card className="divide-y divide-slate-100">
          {data.items.map((item) => (
            <div key={item.productId} className="flex items-center justify-between py-2 text-sm">
              <div>
                <p className="font-medium">{item.name}</p>
                <p className="text-xs text-slate-500">
                  {item.sku} · {item.quantity} × {money(item.unitPriceMinor, data.currency)}
                </p>
              </div>
              <span>{money(item.lineTotalMinor, data.currency)}</span>
            </div>
          ))}
        </Card>
      </Section>

      {can('orders.write') ? (
        <Section title="Payments">
          {payments.isLoading ? (
            <Loading />
          ) : payment ? (
            <Card className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Attempt {payment.attemptNo}</span>
                <Badge value={payment.status} />
              </div>
              <p className="text-xs text-slate-500">
                {payment.provider} · {money(payment.amountMinor, payment.currency)}
                {payment.failureCode ? ` · ${payment.failureCode}` : ''}
              </p>
            </Card>
          ) : (
            <p className="text-sm text-slate-500">No payment attempt yet.</p>
          )}
        </Section>
      ) : null}

      <Section title="Actions">
        <div className="flex flex-wrap gap-2">
          {data.state === 'PENDING_PAYMENT' ? (
            <>
              <Button onClick={action(`/orders/${data.id}/payments`, { outcome: 'SUCCESS' })}>Take payment</Button>
              <Button variant="ghost" onClick={action(`/orders/${data.id}/payments`, { outcome: 'FAILURE' })}>
                Simulate decline
              </Button>
              <Button variant="danger" onClick={action(`/orders/${data.id}/cancel`)}>
                Cancel order
              </Button>
            </>
          ) : null}
          {data.state === 'PAID' && can('orders.fulfill') ? (
            <Button onClick={action(`/orders/${data.id}/process`)}>Start processing</Button>
          ) : null}
          {data.state === 'PROCESSING' && can('orders.fulfill') ? (
            <Button onClick={action(`/orders/${data.id}/ship`)}>Mark shipped</Button>
          ) : null}
          {data.state === 'SHIPPED' && can('orders.fulfill') ? (
            <Button onClick={action(`/orders/${data.id}/deliver`)}>Mark delivered</Button>
          ) : null}
        </div>
        {data.state !== 'PENDING_PAYMENT' && !['PAID', 'PROCESSING', 'SHIPPED'].includes(data.state) ? (
          <p className="text-sm text-slate-500">This order is closed. Nothing left to do.</p>
        ) : null}

        {can('refunds.write') && payment?.status === 'CAPTURED' ? (
          <Card className="space-y-2">
            <Field
              label={`Refund amount (${data.currency})`}
              name="refund"
              inputMode="decimal"
              value={refundAmount}
              onChange={(event) => setRefundAmount(event.target.value)}
              hint="A full refund cancels a paid order through the refund workflow."
            />
            <Button variant="ghost" className="w-full" disabled={!refundAmount || refund.isPending} onClick={() => refund.mutate()}>
              {refund.isPending ? 'Refunding...' : 'Refund'}
            </Button>
          </Card>
        ) : null}
        <ErrorNote error={error} />
      </Section>
    </div>
  );
}
