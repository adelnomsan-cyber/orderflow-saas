import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, Empty, ErrorNote, Field, Loading, Section } from '../components/ui';
import { api, money, toMinorInput } from '../lib/api';
import { useSession } from '../lib/session';
import type { Page, Product } from '../lib/types';
import { t } from '../lib/i18n';

export function ProductsPage() {
  const { activeTenant, can } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ sku: '', name: '', price: '' });
  const [error, setError] = useState<unknown>(null);

  const products = useQuery({
    queryKey: ['products', tenantId, search],
    queryFn: () => api<Page<Product>>(`/tenants/${tenantId}/products?limit=50${search ? `&q=${encodeURIComponent(search)}` : ''}`),
    enabled: Boolean(tenantId),
  });

  const create = useMutation({
    mutationFn: () =>
      api<Product>(`/tenants/${tenantId}/products`, {
        method: 'POST',
        body: { sku: form.sku, name: form.name, priceMinor: toMinorInput(form.price) },
      }),
    onSuccess: async () => {
      setForm({ sku: '', name: '', price: '' });
      setShowForm(false);
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['products', tenantId] });
    },
    onError: setError,
  });

  const archive = useMutation({
    mutationFn: (id: string) => api<Product>(`/tenants/${tenantId}/products/${id}`, { method: 'DELETE' }),
    onSuccess: async () => queryClient.invalidateQueries({ queryKey: ['products', tenantId] }),
    onError: setError,
  });

  return (
    <div className="space-y-4">
      <Section
        title={t('products.title')}
        action={
          can('products.write') ? (
            <Button variant="ghost" onClick={() => setShowForm((open) => !open)}>
              {showForm ? t('common.close') : t('products.new')}
            </Button>
          ) : null
        }
      >
        <Field label={t('common.search')} name="search" placeholder={t('products.search')} value={search} onChange={(event) => setSearch(event.target.value)} />
      </Section>

      {showForm ? (
        <Card className="space-y-3">
          <Field label={t('products.sku')} name="sku" value={form.sku} onChange={(event) => setForm({ ...form, sku: event.target.value })} />
          <Field label={t('common.name')} name="name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          <Field label={`${t('products.price')} (${activeTenant?.currency})`} name="price" inputMode="decimal" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })} />
          <Button className="w-full" disabled={create.isPending || !form.sku || !form.name} onClick={() => create.mutate()}>
            {create.isPending ? t('common.saving') : t('products.save')}
          </Button>
        </Card>
      ) : null}

      <ErrorNote error={error} />

      {products.isLoading ? (
        <Loading />
      ) : products.error ? (
        <ErrorNote error={products.error} />
      ) : products.data!.items.length === 0 ? (
        <Empty title={t('products.empty')} hint={t('orders.emptyHint')} />
      ) : (
        <div className="space-y-2">
          {products.data!.items.map((product) => (
            <Card key={product.id} className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{product.name}</p>
                <p className="text-xs text-muted">
                  {product.sku} · {money(product.priceMinor, activeTenant?.currency)}
                  {product.active ? '' : ' · archived'}
                </p>
              </div>
              {can('products.write') && product.active ? (
                <Button variant="ghost" onClick={() => archive.mutate(product.id)} disabled={archive.isPending}>
                  Archive
                </Button>
              ) : null}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
