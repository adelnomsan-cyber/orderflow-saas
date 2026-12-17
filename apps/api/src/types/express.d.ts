import type { MembershipRecord, TenantRecord } from '@orderflow/db';
import type { Role } from '@orderflow/domain';

export interface RequestActor {
  readonly userId: string;
  readonly email: string;
  readonly sessionId: string;
}

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      actor?: RequestActor;
      tenant?: TenantRecord;
      membership?: MembershipRecord;
      role?: Role;
      rawBody?: Buffer;
    }
  }
}

export {};
