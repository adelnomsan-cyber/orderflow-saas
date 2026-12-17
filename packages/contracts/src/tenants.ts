import { z } from 'zod';
import { isoCurrency, uuid } from './common';

export const createTenantBody = z.object({
  name: z.string().trim().min(1).max(120),
  currency: isoCurrency,
});

export const inviteMemberBody = z.object({
  email: z.string().email().max(320),
  role: z.enum(['MANAGER', 'STAFF', 'VIEWER']),
});

export const updateMemberBody = z.object({
  role: z.enum(['OWNER', 'MANAGER', 'STAFF', 'VIEWER']).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
});

export const acceptInvitationBody = z.object({ token: z.string().min(20).max(400) });

export const tenantIdParam = z.object({ tenantId: uuid });
