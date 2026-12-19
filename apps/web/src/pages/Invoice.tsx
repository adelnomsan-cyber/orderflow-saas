import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { ErrorNote, Loading } from '../components/ui';
import { api, money } from '../lib/api';
import { formatDate, t } from '../lib/i18n';
import { invoiceDocument } from '../lib/invoice';
import { useSession } from '../lib/session';
import type { Customer, Order } from '../lib/types';

/**
 * A printable invoice for one order. Outside the app shell on purpose: what goes on paper is the
 * document, not the navigation. The amounts come from the order unchanged - see lib/invoice.ts.
 */
export function InvoicePage() {
  const { orderId } = useParams();
  const { activeTenant } = useSession();
  const tenantId = activeTenant?.id ?? '';

  const order = useQuery({
    queryKey: ['order', tenantId, orderId],
    queryFn: () => api<Order>(`/tenants/${tenantId}/orders/${orderId}`),
    enabled: Boolean(tenantId && orderId),
  });

  const customer = useQuery({
    queryKey: ['customer', tenantId, order.data?.customerId],
    queryFn: () => api<Customer>(`/tenants/${tenantId}/customers/${order.data!.customerId}`),
    enabled: Boolean(tenantId && order.data?.customerId),
  });

  if (order.isLoading) return <Loading label={t('common.loading')} />;
  if (order.error) return <ErrorNote error={order.error} />;

  const doc = invoiceDocument(order.data!, customer.data, activeTenant ?? undefined);
  const subtotalLabel = money(doc.subtotalMinor, doc.currency);

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 print:max-w-none print:p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Link className="text-sm text-brand-strong" to={`/orders/${orderId}`}>
          <span aria-hidden className="inline-block rtl:rotate-180">←</span> {t('invoice.back')}
        </Link>
        <button type="button" className="rounded-xl bg-brand px-4 py-2 text-sm font-medium text-app" onClick={() => window.print()}>
          {t('invoice.print')}
        </button>
      </div>

      <article className="invoice-sheet space-y-6 rounded-2xl bg-surface p-6 ring-1 ring-line print:rounded-none print:p-0 print:ring-0">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
          <div>
            <p className="text-lg font-semibold">{doc.seller}</p>
            <p className="text-sm text-muted">{t('invoice.title')}</p>
          </div>
          <div className="text-end text-sm">
            <p className="font-semibold" dir="ltr">
              #{doc.number}
            </p>
            <p className="text-muted">{formatDate(doc.issuedAt)}</p>
          </div>
        </header>

        <section className="space-y-1">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">{t('invoice.billTo')}</h2>
          <p className="text-sm font-medium">{doc.buyer}</p>
          {doc.buyerContact ? <p className="text-xs text-muted">{doc.buyerContact}</p> : null}
        </section>

        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-xs uppercase tracking-wide text-muted">
              <th className="py-2 text-start">{t('invoice.item')}</th>
              <th className="py-2 text-end">{t('invoice.qty')}</th>
              <th className="py-2 text-end">{t('invoice.unit')}</th>
              <th className="py-2 text-end">{t('invoice.line')}</th>
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((line) => (
              <tr key={line.productId} className="border-b border-line/60">
                <td className="py-2">
                  <p className="font-medium">{line.name}</p>
                  <p className="text-xs text-muted">{line.sku}</p>
                </td>
                <td className="py-2 text-end" dir="ltr">
                  {line.quantity}
                </td>
                <td className="py-2 text-end">{money(line.unitMinor, doc.currency)}</td>
                <td className="py-2 text-end">{money(line.lineMinor, doc.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <section className="ms-auto w-full max-w-xs space-y-1 text-sm">
          <div className="flex justify-between">
            <span className="text-muted">{t('invoice.subtotal')}</span>
            <span>{subtotalLabel}</span>
          </div>
          {doc.hasDiscount ? (
            <div className="flex justify-between text-emerald-700 dark:text-emerald-300">
              <span className="text-muted">
                {t('invoice.discount')}
                {doc.discountCode ? ` · ${doc.discountCode}` : ''}
              </span>
              <span dir="ltr">-{money(doc.discountMinor, doc.currency)}</span>
            </div>
          ) : null}
          <div className="flex justify-between border-t border-line pt-2 text-base font-semibold">
            <span>{t('invoice.total')}</span>
            <span>{money(doc.totalMinor, doc.currency)}</span>
          </div>
        </section>

        <footer className="border-t border-line pt-3 text-xs text-muted">{t('invoice.footer')}</footer>
      </article>
    </div>
  );
}
