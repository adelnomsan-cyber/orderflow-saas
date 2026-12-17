import pino, { type Logger } from 'pino';

/** Pino JSON logs with correlation ids and redaction of anything secret-shaped (spec 09). */
export function createLogger(level = 'info'): Logger {
  return pino({
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.passwordHash',
        '*.token',
        '*.refreshToken',
        '*.card',
      ],
      censor: '[redacted]',
    },
    base: { service: 'orderflow-api' },
  });
}

export type { Logger };
