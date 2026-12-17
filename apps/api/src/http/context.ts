import type { Request } from 'express';
import type { TenantContext } from '../core/context';

/** The tenant context is only ever built from middleware-verified values. */
export function tenantContext(req: Request): TenantContext {
  if (!req.tenant || !req.actor || !req.role) {
    throw new Error('tenant context requested before resolveTenant ran');
  }
  return {
    tenantId: req.tenant.id,
    tenantCurrency: req.tenant.currency,
    actorId: req.actor.userId,
    role: req.role,
    requestId: req.requestId ?? 'unknown',
  };
}

export function requestMeta(req: Request) {
  return {
    requestId: req.requestId ?? 'unknown',
    ...(req.ip ? { ip: req.ip } : {}),
    ...(req.header('user-agent') ? { userAgent: req.header('user-agent') as string } : {}),
  };
}

export const requestIdOf = (req: Request): string => req.requestId ?? 'unknown';
