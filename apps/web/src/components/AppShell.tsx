import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useSession } from '../lib/session';

const TABS = [
  { to: '/', label: 'Home', icon: '🏠' },
  { to: '/orders', label: 'Orders', icon: '📦' },
  { to: '/products', label: 'Products', icon: '🏷️' },
  { to: '/stock', label: 'Stock', icon: '📊' },
  { to: '/more', label: 'More', icon: '☰' },
];

/**
 * Layout shell.
 *
 * The tab bar is in normal flow and sticky to the bottom, not fixed: the content column ends
 * where the bar begins, so no page can render a control underneath it. A fixed bar needs
 * every page to carry the right bottom padding, and that is exactly the kind of thing that
 * regresses one page at a time.
 */
export function AppShell() {
  const { activeTenant, tenants, switchTenant, logout, role, user } = useSession();
  const navigate = useNavigate();

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-900">{activeTenant?.name ?? 'No workspace'}</p>
            <p className="truncate text-xs text-slate-500">
              {user?.email} {role ? `· ${role.toLowerCase()}` : null}
            </p>
          </div>
          {tenants.length > 1 ? (
            <select
              aria-label="Switch workspace"
              value={activeTenant?.id ?? ''}
              onChange={(event) => void switchTenant(event.target.value)}
              className="max-w-36 min-h-11 rounded-xl border border-slate-300 bg-white px-2 text-sm"
            >
              {tenants.map((tenant) => (
                <option key={tenant.id} value={tenant.id}>
                  {tenant.name}
                </option>
              ))}
            </select>
          ) : null}
          <button
            type="button"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
            className="min-h-11 rounded-xl px-3 text-sm text-slate-600 hover:bg-slate-100"
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-4">
        <Outlet />
      </main>

      <nav
        data-testid="tab-bar"
        className="sticky bottom-0 z-10 mt-auto border-t border-slate-200 bg-white"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="mx-auto flex max-w-3xl justify-between px-2">
          {TABS.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.to === '/'}
              className={({ isActive }) =>
                `flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-xs ${
                  isActive ? 'text-blue-600' : 'text-slate-500'
                }`
              }
            >
              <span aria-hidden className="text-lg leading-none">
                {tab.icon}
              </span>
              {tab.label}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}
