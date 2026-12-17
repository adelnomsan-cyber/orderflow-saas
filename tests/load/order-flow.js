import http from 'k6/http';
import { check, sleep } from 'k6';

/**
 * Load profile from spec 11: 50 virtual users for 5 minutes after a warmup, against a
 * seeded dataset (2 tenants, 10k products, 50k orders). The thresholds are the proposed
 * acceptance targets; they are only meaningful with the documented hardware baseline in
 * docs/benchmarks/README.md.
 */
export const options = {
  scenarios: {
    browse: {
      executor: 'constant-vus',
      vus: 50,
      duration: '5m',
      exec: 'browse',
    },
  },
  thresholds: {
    'http_req_duration{name:list_products}': ['p(95)<300'],
    'http_req_duration{name:list_orders}': ['p(95)<300'],
    'http_req_duration{name:dashboard}': ['p(95)<500'],
    http_req_failed: ['rate<0.01'],
  },
};

const BASE = __ENV.BASE_URL || 'http://localhost:3000';
const TOKEN = __ENV.ACCESS_TOKEN;
const TENANT = __ENV.TENANT_ID;

const headers = () => ({ authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' });

export function browse() {
  const products = http.get(`${BASE}/api/v1/tenants/${TENANT}/products?limit=25`, {
    headers: headers(),
    tags: { name: 'list_products' },
  });
  check(products, { 'products 200': (r) => r.status === 200 });

  const orders = http.get(`${BASE}/api/v1/tenants/${TENANT}/orders?limit=25`, {
    headers: headers(),
    tags: { name: 'list_orders' },
  });
  check(orders, { 'orders 200': (r) => r.status === 200 });

  const dashboard = http.get(`${BASE}/api/v1/tenants/${TENANT}/reports/dashboard`, {
    headers: headers(),
    tags: { name: 'dashboard' },
  });
  check(dashboard, { 'dashboard 200': (r) => r.status === 200 });

  sleep(1);
}
