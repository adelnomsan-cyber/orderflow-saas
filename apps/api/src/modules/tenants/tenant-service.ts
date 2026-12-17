import {
  assertCan,
  assertOwnerChangeAllowed,
  conflict,
  forbidden,
  notFound,
  validationFailed,
} from '@orderflow/domain';
import type { InvitationRecord, MembershipRecord, Repositories, TenantRecord } from '@orderflow/db';
import type { Mailer } from '../../core/mailer';
import type { TenantContext } from '../../core/context';
import type { TokenService } from '../../security/tokens';
import { writeAudit } from '../audit/audit-service';

export interface MemberView {
  readonly id: string;
  readonly userId: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly role: string;
  readonly status: string;
  readonly createdAt: string;
}

/**
 * Organizations, membership and invitations (FR-02). Only owners change membership and the
 * last active owner can never be removed or demoted.
 */
export class TenantService {
  constructor(
    private readonly tokens: TokenService,
    private readonly mailer: Mailer,
  ) {}

  async create(
    repos: Repositories,
    userId: string,
    requestId: string,
    input: { name: string; currency: string },
  ): Promise<TenantRecord> {
    const slug = await this.uniqueSlug(repos, input.name);
    const tenant = await repos.tenants.create({ name: input.name.trim(), slug, currency: input.currency });
    await repos.memberships.create({ tenantId: tenant.id, userId, role: 'OWNER' });
    await repos.warehouses.create({ tenantId: tenant.id, code: 'MAIN', name: 'Main warehouse', isDefault: true });
    await writeAudit(repos, {
      tenantId: tenant.id,
      actorId: userId,
      action: 'tenant.create',
      entityType: 'tenant',
      entityId: tenant.id,
      requestId,
      metadata: { name: tenant.name, currency: tenant.currency },
    });
    return tenant;
  }

  listForUser(repos: Repositories, userId: string): Promise<TenantRecord[]> {
    return repos.tenants.listForUser(userId);
  }

  async listMembers(repos: Repositories, tenantId: string): Promise<MemberView[]> {
    const memberships = await repos.memberships.listByTenant(tenantId);
    const views: MemberView[] = [];
    for (const membership of memberships) {
      const user = await repos.users.findById(membership.userId);
      views.push({
        id: membership.id,
        userId: membership.userId,
        email: user?.email ?? null,
        displayName: user?.displayName ?? null,
        role: membership.role,
        status: membership.status,
        createdAt: membership.createdAt.toISOString(),
      });
    }
    return views;
  }

  async invite(
    repos: Repositories,
    ctx: TenantContext,
    input: { email: string; role: 'MANAGER' | 'STAFF' | 'VIEWER' },
  ): Promise<{ invitationId: string; token?: string }> {
    assertCan(ctx.role, 'members.write');
    const email = input.email.trim().toLowerCase();
    const existing = await repos.users.findByNormalizedEmail(email);
    if (existing) {
      const membership = await repos.memberships.find(ctx.tenantId, existing.id);
      if (membership) throw conflict('This user is already a member of the organization');
    }
    const invitation = this.tokens.issueOpaqueToken();
    const record = await repos.invitations.create({
      tenantId: ctx.tenantId,
      email,
      role: input.role,
      tokenHash: invitation.tokenHash,
      invitedById: ctx.actorId,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    await this.mailer.send({
      to: email,
      subject: 'You have been invited to an OrderFlow organization',
      text: `Accept your invitation with this token: ${invitation.token}`,
    });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'membership.invite',
      entityType: 'invitation',
      entityId: record.id,
      requestId: ctx.requestId,
      metadata: { email, role: input.role },
    });
    return { invitationId: record.id, token: invitation.token };
  }

  listInvitations(repos: Repositories, ctx: TenantContext): Promise<InvitationRecord[]> {
    assertCan(ctx.role, 'members.write');
    return repos.invitations.listByTenant(ctx.tenantId);
  }

  async updateMember(
    repos: Repositories,
    ctx: TenantContext,
    membershipId: string,
    patch: { role?: MembershipRecord['role']; status?: MembershipRecord['status'] },
  ): Promise<MembershipRecord> {
    assertCan(ctx.role, 'members.write');
    const membership = await repos.memberships.findById(membershipId);
    if (!membership || membership.tenantId !== ctx.tenantId) throw notFound('Member not found');
    if (patch.role === undefined && patch.status === undefined) throw validationFailed('nothing to update');
    const activeOwnerCount = await repos.memberships.countActiveOwners(ctx.tenantId);
    if (patch.role !== undefined) {
      assertOwnerChangeAllowed({
        actorRole: ctx.role,
        targetRole: membership.role,
        nextRole: patch.role,
        activeOwnerCount,
      });
    }
    if (patch.status === 'SUSPENDED' && membership.role === 'OWNER') {
      assertOwnerChangeAllowed({
        actorRole: ctx.role,
        targetRole: membership.role,
        nextRole: undefined,
        activeOwnerCount,
      });
    }
    const updated = await repos.memberships.update(membershipId, patch);
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'membership.update',
      entityType: 'membership',
      entityId: membershipId,
      requestId: ctx.requestId,
      metadata: { from: { role: membership.role, status: membership.status }, to: patch },
    });
    return updated;
  }

  async acceptInvitation(
    repos: Repositories,
    userId: string,
    email: string,
    token: string,
    requestId: string,
  ): Promise<MembershipRecord> {
    const invitation = await repos.invitations.findByTokenHash(this.tokens.hashRefreshToken(token));
    if (!invitation) throw validationFailed('This invitation is invalid or has expired');
    if (invitation.usedAt) throw validationFailed('This invitation has already been used');
    if (invitation.expiresAt.getTime() <= Date.now()) throw validationFailed('This invitation has expired');
    if (invitation.email.toLowerCase() !== email.trim().toLowerCase()) {
      throw forbidden('This invitation was issued to a different email address');
    }
    await repos.invitations.markUsed(invitation.id);
    const membership = await repos.memberships.create({
      tenantId: invitation.tenantId,
      userId,
      role: invitation.role,
    });
    await writeAudit(repos, {
      tenantId: invitation.tenantId,
      actorId: userId,
      action: 'membership.update',
      entityType: 'membership',
      entityId: membership.id,
      requestId,
      metadata: { acceptedInvitation: invitation.id, role: invitation.role },
    });
    return membership;
  }

  private async uniqueSlug(repos: Repositories, name: string): Promise<string> {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'workspace';
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;
      if (!(await repos.tenants.findBySlug(candidate))) return candidate;
    }
    throw conflict('Could not allocate a unique workspace slug');
  }
}
