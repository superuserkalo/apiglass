import type { Secrets } from './types.ts';

const SECRET_NAME =
  /(^|[-_.])(auth|authorization|cookie|token|secret|session|sessionid|sid|csrf|xsrf|jwt|signature|sig|credential|credentials|password|passwd|pwd|passcode|otp|pin)($|[-_.])|api[-_]?key|access[-_]?key|client[-_]?secret/i;

/** `csrfToken` and `csrf_token` read the same. */
const words = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2');

/** `nextPageToken` is a cursor, and hiding it would break paging. */
const CURSOR_NAME = /(page|next|prev|previous|continuation|cursor)/i;

export const isSecretName = (name: string): boolean =>
  SECRET_NAME.test(words(name)) && !CURSOR_NAME.test(name);

/** Long, mixed, unbroken strings: JWTs, session ids, signatures. */
export function isSecretValue(value: string): boolean {
  if (/^eyJ[\w-]+\.[\w-]+\./.test(value)) return true;
  if (value.length < 24 || /[\s/]/.test(value) || /^https?:/.test(value)) return false;
  if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value)) return false;
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) entropy -= (count / value.length) * Math.log2(count / value.length);
  return entropy >= 3.7 && /\d/.test(value) && /[a-z]/i.test(value);
}

export const REDACTED = '[redacted]';

/** Every credential string worth hiding, longest first so that partial matches cannot leak a tail. */
export function secretValues(secrets: Secrets): string[] {
  const all = [
    ...secrets.cookies.map((c) => c.value),
    ...Object.values(secrets.headers).flatMap((h) => Object.values(h)),
    ...Object.values(secrets.values).flatMap((v) => Object.values(v)),
  ];
  const out = new Set<string>();
  for (const value of all) {
    for (const part of [value, value.replace(/^(Bearer|Basic|Token)\s+/i, ''), safeDecode(value)]) {
      // Short values ("1", "en", "true") would blank out ordinary data.
      if (part.length >= 8) out.add(part);
    }
  }
  return [...out].sort((a, b) => b.length - a.length);
}

export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Remove known credentials, and fields named like one, from anything about to be shown. */
export function scrub<T>(data: T, hidden: string[]): T {
  const clean = (text: string) => hidden.reduce((acc, secret) => acc.split(secret).join(REDACTED), text);
  const walk = (value: unknown, key?: string): unknown => {
    if (typeof value === 'string') {
      // `session: "Morning keynote"` is data. `session: "9f8c1b2e77"` is a credential.
      return key && isSecretName(key) && /^\S{8,}$/.test(value) ? REDACTED : clean(value);
    }
    if (Array.isArray(value)) return value.map((item) => walk(item, key));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [clean(k), walk(v, k)]));
    }
    return value;
  };
  return walk(data) as T;
}
