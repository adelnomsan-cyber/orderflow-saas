import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, Empty, ErrorNote, Field, Loading, Section, Select } from '../components/ui';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import type { InventoryRow, Page, Product, Warehouse } from '../lib/types';

export function InventoryPage() {
  const { activeTenant, can } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ productId: '', warehouseId: '', quantity: '', reason: 'supplier delivery' });
  const [error, setError] = useState<unknown>(null);

  const inventory = useQuery({
    queryKey: ['inventory', tenantId],
    queryFn: () => api<Page<InventoryRow>>(`/tenants/${tenantId}/inventory?limit=100`),
    enabled: Boolean(tenantId),
  });
  const products = useQuery({
    queryKey: ['products', tenantId, 'all'],
    queryFn: () => api<Page<Product>>(`/tenants/${tenantId}/products?limit=100`),
    enabled: Boolean(tenantId),
  });
  const warehouses = useQuery({
    queryKey: ['warehouses', tenantId],
    queryFn: () => api<{ items: Warehouse[] }>(`/tenants/${tenantId}/warehouses`),
    enabled: Boolean(tenantId),
  });

  const adjust = useMutation({
    mutationFn: () =>
      api(`/tenants/${tenantId}/inventory/adjustments`, {
        method: 'POST',
        body: {
          productId: form.productId,
          warehouseId: form.warehouseId || warehouses.data?.items[0]?.id,
          onHandDelta: Number(form.quantity),
          reason: form.reason,
        },
      }),
    onSuccess: async () => {
      setForm({ ...form, quantity: '' });
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['inventory', tenantId] });
    },
    onError: setError,
  });

  const nameOf = (productId: string) => products.data?.items.find((product) => product.id === productId)?.name ?? productId.slice(0, 8);

  // One quiet line that says what the disabled button is waiting for.
  const missing = !form.productId
    ? 'Choose a product first'
    : !form.warehouseId && !(warehouses.data?.items.length ?? 0)
      ? 'Choose a warehouse first'
      : !form.quantity
        ? 'Enter a quantity'
        : null;

  return (
    <div className="space-y-4">
      <Section title="Stock">
        {inventory.isLoading ? (
          <Loading />
        ) : inventory.error ? (
          <ErrorNote error={inventory.error} />
        ) : inventory.data!.items.length === 0 ? (
          <Empty title="No stock recorded" hint="Receive stock below and it shows up here." />
        ) : (
          <div className="space-y-2">
            {inventory.data!.items.map((row) => (
              <Card key={`${row.warehouseId}-${row.productId}`} className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">{nameOf(row.productId)}</p>
                  <p className="text-xs text-slate-500">
                    on hand {row.onHand} · reserved {row.reserved}
                  </p>
                </div>
                <span className={`text-sm font-semibold ${row.available <= 5 ? 'text-amber-700' : 'text-slate-800'}`}>
                  {row.available} available
                </span>
              </Card>
            ))}
          </div>
        )}
      </Section>

      {can('inventory.write') ? (
        <Section title="Receive or adjust">
          <Card className="space-y-3">
            <Select label="Product" value={form.productId} onChange={(event) => setForm({ ...form, productId: event.target.value })}>
              <option value="">Choose a product</option>
              {products.data?.items.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name} ({product.sku})
                </option>
              ))}
            </Select>
            <Select label="Warehouse" value={form.warehouseId} onChange={(event) => setForm({ ...form, warehouseId: event.target.value })}>
              {(warehouses.data?.items ?? []).map((warehouse) => (
                <option key={warehouse.id} value={warehouse.id}>
                  {warehouse.name}
                </option>
              ))}
            </Select>
            <Field
              label="Quantity"
              name="quantity"
              inputMode="numeric"
              hint="Positive to receive, negative to write off."
              value={form.quantity}
              onChange={(event) => setForm({ ...form, quantity: event.target.value })}
            />
            <Field label="Reason" name="reason" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} />
            <ErrorNote error={error} />
            <Button
              className="w-full"
              disabled={adjust.isPending || !form.productId || !form.quantity}
              onClick={() => adjust.mutate()}
            >
              {adjust.isPending ? 'Saving...' : 'Apply adjustment'}
            </Button>
            {missing ? <p className="text-center text-xs text-slate-500">{missing}</p> : null}
          </Card>
        </Section>
      ) : null}
    </div>
  );
}
