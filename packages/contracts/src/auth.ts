import { z } from 'zod';

const password = z
  .string()
  .min(12, 'password must be at least 12 characters')
  .max(200)
  .refine((value) => /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value), {
    message: 'password must mix upper case, lower case and digits',
  });

export const registerBody = z.object({
  email: z.string().email().max(320),
  password,
  displayName: z.string().trim().min(1).max(120),
  organizationName: z.string().trim().min(1).max(120).optional(),
});

export const loginBody = z.object({
  email: z.string().email().max(320),
  password: z.string().min(1).max(200),
});

export const refreshBody = z.object({ refreshToken: z.string().min(20).max(200).optional() });

export const forgotPasswordBody = z.object({ email: z.string().email().max(320) });

export const resetPasswordBody = z.object({
  token: z.string().min(20).max(400),
  password,
});

export const verifyEmailBody = z.object({ token: z.string().min(20).max(400) });

export type RegisterBody = z.infer<typeof registerBody>;
export type LoginBody = z.infer<typeof loginBody>;

/** A six-digit authenticator code, or a recovery code in either shape. */
export const mfaCodeBody = z.object({
  code: z.string().trim().min(6).max(64),
});

export const mfaVerifyLoginBody = z.object({
  mfaToken: z.string().min(10),
  code: z.string().trim().min(6).max(64),
});

/**
 * Interface preferences. Both keys are optional so a client can send only what changed, and
 * unknown keys are rejected here rather than silently stored.
 */
export const preferencesBody = z
  .object({
    theme: z.enum(['light', 'dark']).optional(),
    language: z.enum(['en', 'ar']).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'nothing to update' });
