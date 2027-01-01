/**
 * Your own Chrome, with a separate profile per API. Used to record traffic, to sign in, to let a site
 * renew its own session, and as the fallback when a site refuses plain HTTP.
 *
 * Nothing here hides that the browser is automated, and nothing solves CAPTCHAs. Those need a person.
 */

import { existsSync } from 'node:fs';
import type { BrowserContext, Page, Response as PageResponse } from 'playwright-core';
import { site } from './compile.ts';
import type { HttpRequest, HttpResponse } from './http.ts';
import { attachCredentials } from './http.ts';
import { operations } from './operation.ts';
import { isSecretName } from './redact.ts';
import { profileDir } from './store.ts';
import { ApiglassError, type Cookie, type Exchange, type Secrets, type Spec } from './types.ts';
import { empty, loadSecrets } from './vault.ts';

async function open(api: string, headless: boolean): Promise<BrowserContext> {
  let chromium: typeof import('playwright-core').chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    throw new ApiglassError('unavailable', 'playwright-core is not installed, so no browser can be opened.', {
      hint: 'Run: npm install -g playwright-core',
    });
  }
  const custom = process.env.APIGLASS_BROWSER;
  const choices = custom ? [{ executablePath: custom }] : [{ channel: 'chrome' }, { channel: 'msedge' }, {}];
  let reason = '';
  for (const choice of choices) {
    try {
      return await chromium.launchPersistentContext(profileDir(api), { ...choice, headless, viewport: null });
    } catch (error) {
      reason = (error as Error).message;
      if (/ProcessSingleton|already in use|profile appears to be in use/i.test(reason)) {
        throw new ApiglassError('unavailable', `The browser window for "${api}" is already open.`, {
          hint: 'Close that window, then try again.',
        });
      }
    }
  }
  throw new ApiglassError('unavailable', 'No Chrome, Edge or Chromium could be started.', {
    hint: 'Install Google Chrome, or set APIGLASS_BROWSER to the path of a Chromium browser.',
    details: reason.slice(0, 300),
  });
}

/** Keep API traffic in memory. A recording holds live credentials, so it is never written to disk. */
function record(context: BrowserContext) {
  const pending = new Set<Promise<void>>();
  const exchanges: Exchange[] = [];
  const onResponse = (response: PageResponse) => {
    const request = response.request();
    const resourceType = request.resourceType();
    if (!['xhr', 'fetch', 'document'].includes(resourceType)) return;
    const task = (async () => {
      const [requestHeaders, responseHeaders, body] = await Promise.all([
        request.allHeaders().catch(() => request.headers()),
        response.allHeaders().catch(() => response.headers()),
        response.text().catch(() => undefined),
      ]);
      const requestBody = request.postData();
      let page: string | undefined;
      try {
        page = request.frame().page().url();
      } catch {
        // The page closed first. The referer is close enough.
        page = requestHeaders.referer;
      }
      exchanges.push({
        method: request.method(),
        url: request.url(),
        requestHeaders: Object.fromEntries(
          Object.entries(requestHeaders).filter(([name]) => !name.startsWith(':')),
        ),
        ...(requestBody && { requestBody }),
        status: response.status(),
        responseHeaders,
        ...(body !== undefined && { responseBody: body }),
        ...(page && /^https?:/.test(page) && { page }),
        resourceType,
      });
    })();
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };
  context.on('response', onResponse);
  return { exchanges, settle: () => Promise.allSettled([...pending]) };
}

async function readCookies(context: BrowserContext): Promise<Cookie[]> {
  return (await context.cookies()).map(({ expires, ...c }) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
    ...(expires > 0 && { expires }),
  }));
}

/**
 * Load the page and wait until it has asked for everything it needs: no request in flight, and none
 * started for a while. Playwright's own `networkidle` fires once and misses pages that load in rounds.
 */
async function visit(
  page: Page,
  url: string,
  { quiet = Number(process.env.APIGLASS_SETTLE_MS ?? 1500), limit = 25_000 } = {},
) {
  const active = new Set<unknown>();
  let last = Date.now();
  const started = (request: unknown) => {
    active.add(request);
    last = Date.now();
  };
  const ended = (request: unknown) => {
    active.delete(request);
    last = Date.now();
  };
  page.on('request', started);
  page.on('requestfinished', ended);
  page.on('requestfailed', ended);
  const deadline = Date.now() + limit;
  await page.goto(url, { waitUntil: 'load', timeout: limit });
  while (Date.now() < deadline && (active.size > 0 || Date.now() - last < quiet))
    await page.waitForTimeout(100);
  page.off('request', started);
  page.off('requestfinished', ended);
  page.off('requestfailed', ended);
}

export interface Recording {
  exchanges: Exchange[];
  cookies: Cookie[];
}

export interface RecordOptions {
  url: string;
  /** Load the page, wait for it to settle, and stop. Without this, a person browses. */
  headless?: boolean;
  /** Resolves when the person says they are done. Closing the window also ends the recording. */
  done?: Promise<void>;
  onProgress?: (calls: number) => void;
}

export async function recordTraffic(api: string, options: RecordOptions): Promise<Recording> {
  const context = await open(api, !!options.headless);
  const recorder = record(context);
  let cookies: Cookie[] = [];
  const page = context.pages()[0] ?? (await context.newPage());
  try {
    if (options.headless) {
      await visit(page, options.url);
    } else {
      const closed = new Promise<void>((resolve) => {
        context.once('close', () => resolve());
        const check = () => context.pages().length === 0 && resolve();
        const watch = (p: Page) => p.once('close', check);
        context.pages().forEach(watch);
        context.on('page', watch);
      });
      // Cookies cannot be read once the window is gone, so keep a recent copy.
      const timer = setInterval(() => {
        options.onProgress?.(recorder.exchanges.length);
        readCookies(context).then(
          (c) => {
            cookies = c;
          },
          () => {},
        );
      }, 1000);
      await page.goto(options.url, { waitUntil: 'commit' }).catch(() => {});
      await Promise.race([closed, options.done ?? new Promise(() => {})]);
      clearInterval(timer);
    }
    await recorder.settle();
    cookies = await readCookies(context).catch(() => cookies);
  } finally {
    await context.close().catch(() => {});
  }
  return { exchanges: recorder.exchanges, cookies };
}

const origins = (spec: Spec) =>
  new Set(
    [...(spec.servers ?? []), ...operations(spec).flatMap((r) => r.operation.servers ?? [])].map(
      (s) => new URL(s.url).origin,
    ),
  );

/** Credentials for the hosts in this spec, taken from a recording. Cookies for other sites are dropped. */
export function credentialsFrom(spec: Spec, recording: Recording): Secrets {
  const known = origins(spec);
  const sites = new Set([...known].map((origin) => site(new URL(origin).hostname)));
  const secrets = empty();
  secrets.cookies = recording.cookies.filter((c) => sites.has(site(c.domain.replace(/^\./, ''))));
  for (const exchange of recording.exchanges) {
    const { origin } = new URL(exchange.url);
    if (!known.has(origin) || exchange.status === 401 || exchange.status === 403) continue;
    for (const [name, value] of Object.entries(exchange.requestHeaders)) {
      if (name !== 'cookie' && isSecretName(name))
        secrets.headers[origin] = { ...secrets.headers[origin], [name]: value };
    }
  }
  return secrets;
}

/** A page on the same site as the API. Whatever else a spec names is not opened with this login. */
export function pageFor(spec: Spec, origin: string, seenOn?: string): string {
  const wanted = site(new URL(origin).hostname);
  const candidates = [seenOn, spec['x-apiglass'].start].filter(
    (url): url is string => !!url && /^https?:/.test(url),
  );
  return candidates.find((url) => site(new URL(url).hostname) === wanted) ?? origin;
}

const asksForPassword = (page: Page) =>
  page
    .locator('input[type=password]:visible')
    .count()
    .then(
      (n) => n > 0,
      () => false,
    );

/**
 * Open the site in the saved profile and let its own code refresh the session, the way it does when you
 * come back to the tab. Returns nothing if the site wants a person to sign in.
 */
export async function renew(api: string, spec: Spec, seenOn?: string): Promise<Secrets | undefined> {
  const [origin] = origins(spec);
  if (!origin || !existsSync(profileDir(api))) return undefined;
  const url = pageFor(spec, origin, seenOn);
  const context = await open(api, true);
  const recorder = record(context);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await visit(page, url);
    await recorder.settle();
    if (await asksForPassword(page)) return undefined;
    return credentialsFrom(spec, { exchanges: recorder.exchanges, cookies: await readCookies(context) });
  } catch {
    return undefined;
  } finally {
    await context.close().catch(() => {});
  }
}

const PAGE_FORBIDS = /^(cookie|origin|referer|user-agent|host|content-length|accept-encoding)$/i;

/** Send one request from inside a page on the site, so it carries a real browser's connection and cookies. */
export async function fetchInPage(
  api: string,
  spec: Spec,
  request: HttpRequest,
  seenOn?: string,
): Promise<HttpResponse> {
  const context = await open(api, true);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await visit(page, pageFor(spec, request.url.origin, seenOn));
    const landed = new URL(page.url());
    if (site(landed.hostname) !== site(request.url.hostname)) {
      throw new ApiglassError('auth_expired', `${request.url.host} sent the browser to ${landed.host}.`, {
        hint: `Ask the user to run: apiglass login ${api}`,
      });
    }
    const headers = Object.fromEntries(
      Object.entries(attachCredentials(request, await loadSecrets(api))).filter(
        ([name]) => !PAGE_FORBIDS.test(name),
      ),
    );
    const result = await page.evaluate(
      async ({ url, method, headers, body }) => {
        const response = await fetch(url, { method, headers, body, credentials: 'include' });
        return {
          status: response.status,
          url: response.url,
          headers: [...response.headers],
          text: await response.text(),
        };
      },
      { url: request.url.href, method: request.method, headers, body: request.body },
    );
    return { ...result, headers: new Headers(result.headers as [string, string][]) };
  } catch (error) {
    if (error instanceof ApiglassError) throw error;
    throw new ApiglassError(
      'network',
      `The browser could not make the request: ${(error as Error).message.split('\n')[0]}`,
    );
  } finally {
    await context.close().catch(() => {});
  }
}
