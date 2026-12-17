import { Algorithm, hash, verify } from '@node-rs/argon2';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(passwordHash: string, password: string): Promise<boolean>;
}

/**
 * Argon2id at the OWASP minimum (19 MiB, t=2, p=1) as the spec requires; the cost
 * parameters are injectable so a benchmark can tune them without touching call sites.
 */
export class Argon2PasswordHasher implements PasswordHasher {
  constructor(private readonly options: { memoryCost?: number; timeCost?: number; parallelism?: number } = {}) {}

  hash(password: string): Promise<string> {
    return hash(password, {
      algorithm: Algorithm.Argon2id,
      memoryCost: this.options.memoryCost ?? 19_456,
      timeCost: this.options.timeCost ?? 2,
      parallelism: this.options.parallelism ?? 1,
    });
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password, { algorithm: Algorithm.Argon2id });
    } catch {
      return false;
    }
  }
}
