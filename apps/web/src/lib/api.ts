/**
 * API client.
 *
 * The access token lives in memory only (never localStorage, so an XSS cannot read it). The
 * refresh token is an HttpOnly cookie the browser sends to /auth/refresh on its own. A 401
 * triggers one silent refresh and one retry of the original request.
 */
export interface ApiErrorBody {
  error: { code: string; message: string; requestId: string; details?: unknown };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type TokenListener = (token: string | null) => void;

let accessToken: string | null = null;
let onTokenChange: TokenListener = () => {};
interface RefreshedSession {
  accessToken: string;
  user: { id: string; email: string; displayName: string; emailVerified: boolean };
}

/**
 * Single-flight refresh. Two concurrent callers must share one request: the refresh token
 * rotates on use, so a second parallel call would present an already-consumed token and the
 * API would (correctly) revoke the whole session family as a leak.
 */
let refreshInFlight: Promise<RefreshedSession | null> | null = null;

export const setTokenListener = (listener: TokenListener): void => {
  onTokenChange = listener;
};

export const setAccessToken = (token: string | null): void => {
  accessToken = token;
  onTokenChange(token);
};

export const getAccessToken = (): string | null => accessToken;

const baseUrl = '/api/v1';

export async function refreshSession(): Promise<RefreshedSession | null> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const response = await fetch(`${baseUrl}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        if (!response.ok) return null;
        const body = (await response.json()) as RefreshedSession;
        setAccessToken(body.accessToken);
        return body;
      } catch {
        return null;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

const refreshAccessToken = async (): Promise<string | null> => (await refreshSession())?.accessToken ?? null;

export interface RequestOptions {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
  readonly retry?: boolean;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;

  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  if (response.status === 401 && options.retry !== false) {
    const token = await refreshAccessToken();
    if (token) return api<T>(path, { ...options, retry: false });
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  const parsed: unknown = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const body = parsed as ApiErrorBody | null;
    throw new ApiError(
      response.status,
      body?.error.code ?? 'ERROR',
      body?.error.message ?? `Request failed with ${response.status}`,
      body?.error.requestId,
      body?.error.details,
    );
  }
  return parsed as T;
}

export const money = (minor: string, currency = 'USD'): string => {
  const value = Number(minor) / 100;
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
};

export const toMinorInput = (value: string): string => {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return '0';
  return String(Math.round(amount * 100));
};

export const dateTime = (value: string | null): string =>
  value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
