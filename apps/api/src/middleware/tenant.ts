import { DomainError, assertCan, type Capability } from '@orderflow/domain';
import type { Store } from '@orderflow/db';
import type { RequestHandler } from 'express';
import { notFound } from '@orderflow/domain';
import { forbidden } from '@orderflow/domain';

/**
 * Membership is verified on every tenant request (spec 02/09): an unknown tenant and a
 * tenant the caller does not belong to both return 404, so existence is not leaked.
 */
export function resolveTenant(store: Store, options: { mfaRequiredForPrivileged?: boolean } = {}): RequestHandler {
  return async (req, _res, next) => {
    try {
      const actor = req.actor;
      if (!actor) throw new DomainError('UNAUTHENTICATED', 'Authentication required');
      const rawTenantId = req.params.tenantId;
      const tenantId = Array.isArray(rawTenantId) ? rawTenantId[0] : rawTenantId;
      if (!tenantId) throw notFound('Tenant not found');
      // The tenant in the path is the row level security context for this lookup: a membership
      // row belongs to a tenant, so with the application role the query must name it. Without a
      // context the policy denies everything and every tenant route would answer 404.
      const { membership, tenant } = await store.transaction(
        async (repos) => ({
          membership: await repos.memberships.find(tenantId, actor.userId),
          tenant: await repos.tenants.findById(tenantId),
        }),
        { tenantId },
      );
      if (!membership) throw notFound('Tenant not found');
      if (membership.status !== 'ACTIVE') throw forbidden('Your membership in this organization is suspended');
      // Privileged roles can be held to a second factor (MFA_REQUIRED_FOR_PRIVILEGED). The check
      // sits here because every tenant route passes through it, so no route can be forgotten.
      if (options.mfaRequiredForPrivileged && (membership.role === 'OWNER' || membership.role === 'MANAGER')) {
        const mfa = await store.transaction((repos) => repos.mfa.findByUser(actor.userId), { system: true });
        if (!mfa?.confirmedAt) {
          throw forbidden('Two-factor authentication is required for your role; enrol in the account settings');
        }
      }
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
