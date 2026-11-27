import pino from 'pino';

/** Redact secrets: cookies, auth headers, CSRF tokens, passwords and audience tokens in URLs. */
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.newPassword',
  '*.currentPassword',
  '*.token',
  '*.pin',
  '*.passwordHash',
  '*.csrfToken',
];

const TOKEN_PATH_RE = /\/(live|reset)\/[A-Za-z0-9_-]{8,}/g;
const TOKEN_QUERY_RE = /([?&](token|pin)=)[^&]+/gi;

export function redactUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  return url.replace(TOKEN_PATH_RE, '/$1/[REDACTED]').replace(TOKEN_QUERY_RE, '$1[REDACTED]');
}

export function createLogger(level: string, name: string) {
  return pino({
    name,
    level,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    base: { service: name },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type Logger = pino.Logger;
