import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { Loading } from './components/ui';
import { useSession } from './lib/session';
import { t } from './lib/i18n';
import { AnalyticsPage } from './pages/Analytics';
import { AuditPage } from './pages/Audit';
import { DashboardPage } from './pages/Dashboard';
import { DiscountsPage } from './pages/Discounts';
import { InventoryPage } from './pages/Inventory';
import { InvoicePage } from './pages/Invoice';
import { LoginPage } from './pages/Login';
import { MorePage } from './pages/More';
import { OrderDetailPage } from './pages/OrderDetail';
import { OrdersPage } from './pages/Orders';
import { ProductsPage } from './pages/Products';
import { SettingsPage } from './pages/Settings';
import { TeamPage } from './pages/Team';

export function App() {
  const { user, ready, activeTenant } = useSession();

  if (!ready) {
    return (
      <div className="flex min-h-full items-center justify-center">
        <Loading label={t('common.starting')} />
      </div>
    );
  }

  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <Routes>
      {/* The printable invoice sits outside the shell: what goes on paper is the document. */}
      <Route path="/orders/:orderId/invoice" element={<InvoicePage />} />
      <Route element={<AppShell />}>
        <Route path="/" element={activeTenant ? <DashboardPage /> : <Navigate to="/login" replace />} />
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/orders/:orderId" element={<OrderDetailPage />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/stock" element={<InventoryPage />} />
        <Route path="/more" element={<MorePage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/team" element={<TeamPage />} />
        <Route path="/audit" element={<AuditPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/discounts" element={<DiscountsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
