import { DomainError, assertCan, type Capability } from '@orderflow/domain';
import type { Store } from '@orderflow/db';
import type { RequestHandler } from 'express';
import { notFound } from '@orderflow/domain';
import { forbidden } from '@orderflow/domain';

/**
 * Membership is verified on every tenant request (spec 02/09): an unknown tenant and a
 * tenant the caller does not belong to both return 404, so existence is not leaked.
 */
export function resolveTenant(store: Store): RequestHandler {
  return async (req, _res, next) => {
    try {
      const actor = req.actor;
      if (!actor) throw new DomainError('UNAUTHENTICATED', 'Authentication required');
      const rawTenantId = req.params.tenantId;
      const tenantId = Array.isArray(rawTenantId) ? rawTenantId[0] : rawTenantId;
      if (!tenantId) throw notFound('Tenant not found');
      const membership = await store.repos.memberships.find(tenantId, actor.userId);
      if (!membership) throw notFound('Tenant not found');
      if (membership.status !== 'ACTIVE') throw forbidden('Your membership in this organization is suspended');
      const tenant = await store.repos.tenants.findById(tenantId);
      if (!tenant) throw notFound('Tenant not found');
      req.tenant = tenant;
      req.membership = membership;
      req.role = membership.role;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requireCapability(capability: Capability): RequestHandler {
  return (req, _res, next) => {
    try {
      if (!req.role) throw forbidden('No role for this organization');
      assertCan(req.role, capability);
      next();
    } catch (error) {
      next(error);
    }
  };
}
