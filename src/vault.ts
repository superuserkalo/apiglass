import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertName, home, writePrivate } from './store.ts';
import { ApiglassError, type Cookie, type Secrets } from './types.ts';

/**
 * Credentials are encrypted with AES-256-GCM. The key lives in the system keychain, so a copied or
 * synced ~/.apiglass folder is useless on its own. Where there is no keychain (containers, CI) the
 * key is a 0600 file, and `apiglass doctor` says so.
 */
export const empty = (): Secrets => ({ cookies: [], headers: {}, values: {} });

let cached: { home: string; key: Buffer; where: 'keychain' | 'file' } | undefined;

async function key(): Promise<NonNullable<typeof cached>> {
  if (cached?.home === home()) return cached;
  if (process.env.APIGLASS_KEYSTORE !== 'file') {
    try {
      const { Entry } = await import('@napi-rs/keyring');
      const entry = new Entry('apiglass', home());
      let stored = entry.getPassword();
      if (!stored) {
        stored = randomBytes(32).toString('base64');
        entry.setPassword(stored);
      }
      cached = { home: home(), key: Buffer.from(stored, 'base64'), where: 'keychain' };
      return cached;
    } catch {
      // No keychain on this machine. Fall through to the key file.
    }
  }
  const path = join(home(), 'vault.key');
  let stored: string;
  try {
    stored = await readFile(path, 'utf8');
  } catch {
    stored = randomBytes(32).toString('base64');
    await writePrivate(path, stored);
  }
  cached = { home: home(), key: Buffer.from(stored, 'base64'), where: 'file' };
  return cached;
}

export const keyLocation = async () => (await key()).where;

const vaultPath = (name: string) => join(home(), 'vault', assertName(name));

export async function loadSecrets(name: string): Promise<Secrets> {
  let data: Buffer;
  try {
    data = await readFile(vaultPath(name));
  } catch {
    return empty();
  }
  try {
    const { key: secret } = await key();
    const decipher = createDecipheriv('aes-256-gcm', secret, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(name));
    decipher.setAuthTag(data.subarray(12, 28));
    const text = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
    return { ...empty(), ...JSON.parse(text) };
  } catch {
    throw new ApiglassError('human_needed', `The saved login for "${name}" cannot be decrypted.`, {
      hint: `The key in the system keychain has changed. Sign in again with: apiglass login ${name}`,
    });
  }
}

export async function saveSecrets(name: string, secrets: Secrets): Promise<void> {
  const { key: secret } = await key();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret, iv);
  cipher.setAAD(Buffer.from(name));
  const body = Buffer.concat([cipher.update(JSON.stringify(secrets), 'utf8'), cipher.final()]);
  await writePrivate(vaultPath(name), Buffer.concat([iv, cipher.getAuthTag(), body]));
}

/** After signing in again. That is the way out of an unreadable login, so one is replaced, not merged. */
export async function renewSecrets(name: string, fresh: Secrets): Promise<void> {
  await saveSecrets(name, mergeSecrets(await loadSecrets(name).catch(empty), fresh));
}

/** Newer values win. Used when a login or a renewed session is captured. */
export function mergeSecrets(old: Secrets, fresh: Secrets): Secrets {
  const cookies = new Map(old.cookies.map((c) => [`${c.domain}|${c.path}|${c.name}`, c]));
  for (const c of fresh.cookies) cookies.set(`${c.domain}|${c.path}|${c.name}`, c);
  return {
    cookies: [...cookies.values()],
    headers: mergeScopes(old.headers, fresh.headers),
    values: mergeScopes(old.values, fresh.values),
  };
}

function mergeScopes(old: Secrets['values'], fresh: Secrets['values']): Secrets['values'] {
  const out = { ...old };
  for (const [scope, values] of Object.entries(fresh)) out[scope] = { ...out[scope], ...values };
  return out;
}

export function cookiesFor(cookies: Cookie[], url: URL, now = Date.now() / 1000): Cookie[] {
  return cookies
    .filter((c) => {
      const domain = c.domain.replace(/^\./, '');
      const hostMatches =
        url.hostname === domain || (c.domain.startsWith('.') && url.hostname.endsWith(`.${domain}`));
      const pathMatches =
        url.pathname === c.path || url.pathname.startsWith(c.path.endsWith('/') ? c.path : `${c.path}/`);
      const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
      return (
        hostMatches &&
        pathMatches &&
        (!c.secure || url.protocol === 'https:' || local) &&
        !(c.expires && c.expires < now)
      );
    })
    .sort((a, b) => b.path.length - a.path.length);
}

/** Apply Set-Cookie, so sessions that rotate on every response stay alive. Returns true if anything changed. */
export function storeCookies(cookies: Cookie[], url: URL, setCookie: string[]): boolean {
  let changed = false;
  for (const line of setCookie) {
    const [pair = '', ...attributes] = line.split(';');
    const at = pair.indexOf('=');
    if (at < 1) continue;
    const cookie: Cookie = {
      name: pair.slice(0, at).trim(),
      value: pair.slice(at + 1).trim(),
      domain: url.hostname,
      path: '/',
    };
    for (const attribute of attributes) {
      const [rawKey = '', ...rest] = attribute.trim().split('=');
      const value = rest.join('=');
      const name = rawKey.toLowerCase();
      if (name === 'domain' && value) {
        const domain = value.replace(/^\./, '').toLowerCase();
        // A server may widen a cookie to its own parent domain, never to somebody else's.
        const parent = domain.includes('.') && url.hostname.endsWith(`.${domain}`);
        if (url.hostname === domain || parent) cookie.domain = `.${domain}`;
      } else if (name === 'path' && value.startsWith('/')) cookie.path = value;
      else if (name === 'secure') cookie.secure = true;
      else if (name === 'httponly') cookie.httpOnly = true;
      else if (name === 'max-age') cookie.expires = Date.now() / 1000 + Number(value);
      else if (name === 'expires' && cookie.expires === undefined) {
        const time = Date.parse(value);
        if (!Number.isNaN(time)) cookie.expires = time / 1000;
      }
    }
    const index = cookies.findIndex(
      (c) =>
        c.name === cookie.name &&
        c.path === cookie.path &&
        c.domain.replace(/^\./, '') === cookie.domain.replace(/^\./, ''),
    );
    const expired = cookie.expires !== undefined && cookie.expires <= Date.now() / 1000;
    if (expired) {
      if (index >= 0) cookies.splice(index, 1);
      changed ||= index >= 0;
    } else if (index < 0) {
      cookies.push(cookie);
      changed = true;
    } else {
      changed ||= cookies[index]!.value !== cookie.value;
      cookies[index] = cookie;
    }
  }
  return changed;
}
