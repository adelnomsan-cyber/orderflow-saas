import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Badge, Button, Card, ErrorNote, Field, Loading, Section } from '../components/ui';
import { api, money } from '../lib/api';
import { useSession } from '../lib/session';
import type { Order, Payment } from '../lib/types';
import { formatDateTime, t } from '../lib/i18n';
import { canPrintInvoice } from '../lib/invoice';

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
  const expiring = data.state === 'PENDING_PAYMENT' ? formatDateTime(data.expiresAt) : null;

  return (
    <div className="space-y-4">
      <button type="button" className="text-sm text-brand-strong" onClick={() => navigate(-1)}>
        <span aria-hidden className="inline-block rtl:rotate-180">←</span> {t('common.back')}
      </button>

      <Card className="space-y-2">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-semibold">
            {t('orders.number')} <span dir="ltr">#{data.number}</span>
          </h1>
          <Badge value={data.state} />
        </div>
        {data.discountMinor !== '0' ? (
          <div data-testid="discount-line" className="space-y-1 border-b border-line pb-2">
            <div className="flex justify-between text-xs text-muted">
              <span>{t('discounts.subtotal')}</span>
              <span>{money(data.subtotalMinor, data.currency)}</span>
            </div>
            <div className="flex justify-between text-xs text-emerald-700 dark:text-emerald-300">
              <span>
                {t('discounts.applied')} {data.discountCode ? `· ${data.discountCode}` : ''}
              </span>
              {/* An LTR island: in Arabic a leading minus sign otherwise jumps to the end. */}
              <span dir="ltr">-{money(data.discountMinor, data.currency)}</span>
            </div>
          </div>
        ) : null}
        <p className="text-2xl font-semibold">{money(data.totalMinor, data.currency)}</p>
        <p className="text-xs text-muted">
          {t('orders.createdAt', { date: formatDateTime(data.createdAt) })}
          {expiring ? ` · ${t('orders.expiresAt', { date: expiring })}` : ''}
        </p>
        {data.shippedAt ? <p className="text-xs text-muted">{t('orders.shippedOn')} {formatDateTime(data.shippedAt)}</p> : null}
        {data.deliveredAt ? <p className="text-xs text-muted">{t('orders.deliveredOn')} {formatDateTime(data.deliveredAt)}</p> : null}
      </Card>

      <Section title={t('orders.items')}>
        <Card className="divide-y divide-line">
          {data.items.map((item) => (
            <div key={item.productId} className="flex items-center justify-between py-2 text-sm">
              <div>
                <p className="font-medium">{item.name}</p>
                <p className="text-xs text-muted">
                  {item.sku} · {item.quantity} × {money(item.unitPriceMinor, data.currency)}
                </p>
              </div>
              <span>{money(item.lineTotalMinor, data.currency)}</span>
            </div>
          ))}
        </Card>
      </Section>

      {can('orders.write') ? (
        <Section title={t('orders.payments')}>
          {payments.isLoading ? (
            <Loading />
          ) : payment ? (
            <Card className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">{t('orders.attempt')} {payment.attemptNo}</span>
                <Badge value={payment.status} />
              </div>
              <p className="text-xs text-muted">
                {payment.provider} · {money(payment.amountMinor, payment.currency)}
                {payment.failureCode ? ` · ${payment.failureCode}` : ''}
              </p>
            </Card>
          ) : (
            <p className="text-sm text-muted">{t('orders.noPayment')}</p>
          )}
        </Section>
      ) : null}

      <Section title={t('common.actions')}>
        <div className="flex flex-wrap gap-2">
          {canPrintInvoice(data) ? (
            <Link className="rounded-xl bg-surface-2 px-4 py-2 text-sm font-medium text-ink" to={`/orders/${data.id}/invoice`}>
              {t('orders.invoice')}
            </Link>
          ) : null}
          {data.state === 'PENDING_PAYMENT' ? (
            <>
              <Button onClick={action(`/orders/${data.id}/payments`, { outcome: 'SUCCESS' })}>{t('orders.takePayment')}</Button>
              <Button variant="ghost" onClick={action(`/orders/${data.id}/payments`, { outcome: 'FAILURE' })}>
                Simulate decline
              </Button>
              <Button variant="danger" onClick={action(`/orders/${data.id}/cancel`)}>
                Cancel order
              </Button>
            </>
          ) : null}
          {data.state === 'PAID' && can('orders.fulfill') ? (
            <Button onClick={action(`/orders/${data.id}/process`)}>{t('orders.startProcessing')}</Button>
          ) : null}
          {data.state === 'PROCESSING' && can('orders.fulfill') ? (
            <Button onClick={action(`/orders/${data.id}/ship`)}>{t('orders.markShipped')}</Button>
          ) : null}
          {data.state === 'SHIPPED' && can('orders.fulfill') ? (
            <Button onClick={action(`/orders/${data.id}/deliver`)}>{t('orders.markDelivered')}</Button>
          ) : null}
        </div>
        {data.state !== 'PENDING_PAYMENT' && !['PAID', 'PROCESSING', 'SHIPPED'].includes(data.state) ? (
          <p className="text-sm text-muted">{t('orders.closed')}</p>
        ) : null}

        {can('refunds.write') && payment?.status === 'CAPTURED' ? (
          <Card className="space-y-2">
            <Field
              label={t('orders.refundAmount', { currency: data.currency })}
              name="refund"
              inputMode="decimal"
              value={refundAmount}
              onChange={(event) => setRefundAmount(event.target.value)}
              hint={t('orders.refundHint')}
            />
            <Button variant="ghost" className="w-full" disabled={!refundAmount || refund.isPending} onClick={() => refund.mutate()}>
              {refund.isPending ? t('common.refunding') : t('orders.refund')}
            </Button>
          </Card>
        ) : null}
        <ErrorNote error={error} />
      </Section>
    </div>
  );
}
