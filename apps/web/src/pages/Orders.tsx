import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, Empty, ErrorNote, Field, Loading, Section, Select } from '../components/ui';
import { api, money } from '../lib/api';
import { useSession } from '../lib/session';
import type { Customer, Order, OrderState, Page, Product } from '../lib/types';

const STATES: (OrderState | '')[] = ['', 'PENDING_PAYMENT', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'EXPIRED'];

export function OrdersPage() {
  const { activeTenant, can } = useSession();
  const tenantId = activeTenant?.id ?? '';
  const queryClient = useQueryClient();
  const [state, setState] = useState<OrderState | ''>('');
  const [showForm, setShowForm] = useState(false);
  const [customerId, setCustomerId] = useState('');
  const [productId, setProductId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [newCustomer, setNewCustomer] = useState('');
  const [error, setError] = useState<unknown>(null);

  const orders = useQuery({
    queryKey: ['orders', tenantId, state],
    queryFn: () => api<Page<Order>>(`/tenants/${tenantId}/orders?limit=50${state ? `&state=${state}` : ''}`),
    enabled: Boolean(tenantId),
  });
  const customers = useQuery({
    queryKey: ['customers', tenantId],
    queryFn: () => api<Page<Customer>>(`/tenants/${tenantId}/customers?limit=100`),
    enabled: Boolean(tenantId),
  });
  const products = useQuery({
    queryKey: ['products', tenantId, 'all'],
    queryFn: () => api<Page<Product>>(`/tenants/${tenantId}/products?limit=100`),
    enabled: Boolean(tenantId),
  });

  const addCustomer = useMutation({
    mutationFn: () => api<Customer>(`/tenants/${tenantId}/customers`, { method: 'POST', body: { name: newCustomer } }),
    onSuccess: async (customer) => {
      setCustomerId(customer.id);
      setNewCustomer('');
      await queryClient.invalidateQueries({ queryKey: ['customers', tenantId] });
    },
    onError: setError,
  });

  const createOrder = useMutation({
    mutationFn: () =>
      api<Order>(`/tenants/${tenantId}/orders`, {
        method: 'POST',
        body: { customerId, items: [{ productId, quantity: Number(quantity) }] },
      }),
    onSuccess: async () => {
      setShowForm(false);
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['orders', tenantId] });
      await queryClient.invalidateQueries({ queryKey: ['inventory', tenantId] });
    },
    onError: setError,
  });

  return (
    <div className="space-y-4">
      <Section
        title="Orders"
        action={
          can('orders.write') ? (
            <Button variant="ghost" onClick={() => setShowForm((open) => !open)}>
              {showForm ? 'Close' : 'New order'}
            </Button>
          ) : null
        }
      >
        <Select label="Filter by state" value={state} onChange={(event) => setState(event.target.value as OrderState | '')}>
          {STATES.map((option) => (
            <option key={option || 'all'} value={option}>
              {option === '' ? 'All states' : option.replace(/_/g, ' ').toLowerCase()}
            </option>
          ))}
        </Select>
      </Section>

      {showForm ? (
        <Card className="space-y-3">
          <Select label="Customer" value={customerId} onChange={(event) => setCustomerId(event.target.value)}>
            <option value="">Choose a customer</option>
            {customers.data?.items.map((customer) => (
              <option key={customer.id} value={customer.id}>
                {customer.name}
              </option>
            ))}
          </Select>
          <div className="flex gap-2">
            <div className="flex-1">
              <Field label="New customer" name="newCustomer" value={newCustomer} onChange={(event) => setNewCustomer(event.target.value)} />
            </div>
            <Button variant="ghost" className="mt-6" disabled={!newCustomer || addCustomer.isPending} onClick={() => addCustomer.mutate()}>
              Add
            </Button>
          </div>
          <Select label="Product" value={productId} onChange={(event) => setProductId(event.target.value)}>
            <option value="">Choose a product</option>
            {products.data?.items.map((product) => (
              <option key={product.id} value={product.id}>
                {product.name} ({money(product.priceMinor, activeTenant?.currency)})
              </option>
            ))}
          </Select>
          <Field label="Quantity" name="quantity" inputMode="numeric" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
          <ErrorNote error={error} />
          <Button className="w-full" disabled={createOrder.isPending || !customerId || !productId} onClick={() => createOrder.mutate()}>
            {createOrder.isPending ? 'Creating...' : 'Create order and reserve stock'}
          </Button>
        </Card>
      ) : null}

      {orders.isLoading ? (
        <Loading />
      ) : orders.error ? (
        <ErrorNote error={orders.error} />
      ) : orders.data!.items.length === 0 ? (
        <Empty title="No orders yet" hint="Create one above; stock is reserved in the same transaction." />
      ) : (
        <div className="space-y-2">
          {orders.data!.items.map((order) => (
            <Link key={order.id} to={`/orders/${order.id}`} className="block">
              <Card className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    #{order.number} · {money(order.totalMinor, order.currency)}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {order.items.length} item{order.items.length === 1 ? '' : 's'} · {new Date(order.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <Badge value={order.state} />
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
