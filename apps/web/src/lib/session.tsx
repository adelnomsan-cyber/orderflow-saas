import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, refreshSession, setAccessToken, setTokenListener } from './api';
import { usePrefs } from './prefs';
import type { Member, Role, SessionUser, Tenant } from './types';

/**
 * Session state: the signed-in user, the workspaces they belong to, the active workspace and
 * the role in it. The role drives which actions the UI offers; the server enforces the same
 * matrix independently, so a hidden button is never the only control.
 */
interface SessionValue {
  user: SessionUser | null;
  tenants: Tenant[];
  activeTenant: Tenant | null;
  role: Role | null;
  ready: boolean;
  login(email: string, password: string): Promise<void>;
  register(input: { email: string; password: string; displayName: string; organizationName?: string }): Promise<{ verificationToken?: string }>;
  verifyEmail(token: string): Promise<void>;
  logout(): Promise<void>;
  switchTenant(tenantId: string): Promise<void>;
  refreshTenants(): Promise<void>;
  can(capability: Capability): boolean;
}

export type Capability =
  | 'products.write'
  | 'customers.write'
  | 'orders.write'
  | 'orders.fulfill'
  | 'inventory.write'
  | 'refunds.write'
  | 'reports.financial.read'
  | 'members.write'
  | 'audit.read'
  | 'discounts.read'
  | 'discounts.write';

const MATRIX: Record<Role, Capability[]> = {
  OWNER: ['products.write', 'customers.write', 'orders.write', 'orders.fulfill', 'inventory.write', 'refunds.write', 'reports.financial.read', 'members.write', 'audit.read', 'discounts.read', 'discounts.write'],
  MANAGER: ['products.write', 'customers.write', 'orders.write', 'orders.fulfill', 'inventory.write', 'refunds.write', 'reports.financial.read', 'audit.read', 'discounts.read', 'discounts.write'],
  STAFF: ['orders.write', 'orders.fulfill', 'inventory.write'],
  VIEWER: [],
};

const TENANT_KEY = 'orderflow.activeTenant';
const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const { load: loadPreferences } = usePrefs();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [activeTenantId, setActiveTenantId] = useState<string | null>(() => localStorage.getItem(TENANT_KEY));
  const [role, setRole] = useState<Role | null>(null);
  const [ready, setReady] = useState(false);

  const loadRole = useCallback(async (tenantId: string) => {
    const members = await api<{ items: Member[] }>(`/tenants/${tenantId}/members`).catch(() => ({ items: [] }));
    const me = members.items.find((member) => member.userId === user?.id);
    setRole(me?.role ?? null);
  }, [user?.id]);

  const adoptPreferences = useCallback(async () => {
    // Theme and language live on the user, so a new device picks them up at sign-in.
    await loadPreferences();
  }, [loadPreferences]);

  const refreshTenants = useCallback(async () => {
    const result = await api<{ items: Tenant[] }>('/tenants');
    setTenants(result.items);
    if (result.items.length > 0) {
      const stored = localStorage.getItem(TENANT_KEY);
      const chosen = result.items.find((tenant) => tenant.id === stored) ?? result.items[0]!;
      setActiveTenantId(chosen.id);
      localStorage.setItem(TENANT_KEY, chosen.id);
    }
  }, []);

  // On first load, try the refresh cookie: a returning visitor lands signed in.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Single-flight: a page that mounts twice must not consume the refresh token twice.
        const restored = await refreshSession();
        if (!restored || cancelled) return;
        setUser(restored.user);
        // A returning visitor: the account's theme and language replace whatever this device
        // had cached, which is what makes a change from another device show up here.
        await adoptPreferences();
        await refreshTenants();
      } catch {
        // no session; the login screen is correct
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adoptPreferences, refreshTenants]);

  useEffect(() => {
    setTokenListener((token) => {
      if (!token) setUser(null);
    });
  }, []);

  useEffect(() => {
    if (activeTenantId && user) void loadRole(activeTenantId);
    if (!activeTenantId) setRole(null);
  }, [activeTenantId, user, loadRole]);

  const login = useCallback(
    async (email: string, password: string) => {
      const result = await api<{ user: SessionUser; accessToken: string; tenants: Tenant[] }>('/auth/login', {
        method: 'POST',
        body: { email, password },
        retry: false,
      });
      setAccessToken(result.accessToken);
      setUser(result.user);
      setTenants(result.tenants);
      const stored = localStorage.getItem(TENANT_KEY);
      const chosen = result.tenants.find((tenant) => tenant.id === stored) ?? result.tenants[0];
      if (chosen) {
        setActiveTenantId(chosen.id);
        localStorage.setItem(TENANT_KEY, chosen.id);
      }
      await adoptPreferences();
    },
    [adoptPreferences],
  );

  const register = useCallback(
    async (input: { email: string; password: string; displayName: string; organizationName?: string }) => {
      const result = await api<{ user: SessionUser; accessToken: string; tenants: Tenant[]; devVerificationToken?: string }>(
        '/auth/register',
        { method: 'POST', body: input, retry: false },
      );
      setAccessToken(result.accessToken);
      setUser(result.user);
      setTenants(result.tenants);
      if (result.tenants[0]) {
        setActiveTenantId(result.tenants[0].id);
        localStorage.setItem(TENANT_KEY, result.tenants[0].id);
      }
      return { ...(result.devVerificationToken ? { verificationToken: result.devVerificationToken } : {}) };
    },
    [],
  );

  const verifyEmail = useCallback(async (token: string) => {
    await api('/auth/verify-email', { method: 'POST', body: { token }, retry: false });
  }, []);

  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST', body: {} }).catch(() => undefined);
    setAccessToken(null);
    setUser(null);
    setTenants([]);
    setRole(null);
    localStorage.removeItem(TENANT_KEY);
  }, []);

  const switchTenant = useCallback(
    async (tenantId: string) => {
      setActiveTenantId(tenantId);
      localStorage.setItem(TENANT_KEY, tenantId);
      await loadRole(tenantId);
    },
    [loadRole],
  );

  const value = useMemo<SessionValue>(
    () => ({
      user,
      tenants,
      activeTenant: tenants.find((tenant) => tenant.id === activeTenantId) ?? null,
      role,
      ready,
      login,
      register,
      verifyEmail,
      logout,
      switchTenant,
      refreshTenants,
      can: (capability) => (role ? MATRIX[role].includes(capability) : false),
    }),
    [user, tenants, activeTenantId, role, ready, login, register, verifyEmail, logout, switchTenant, refreshTenants],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const context = useContext(SessionContext);
  if (!context) throw new Error('useSession must be used inside SessionProvider');
  return context;
}

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError;
