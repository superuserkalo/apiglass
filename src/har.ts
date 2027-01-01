import { ApiglassError, type Exchange } from './types.ts';

interface HarHeader {
  name: string;
  value: string;
}
interface HarEntry {
  request: {
    method: string;
    url: string;
    headers?: HarHeader[];
    cookies?: HarHeader[];
    postData?: { text?: string; params?: { name: string; value?: string }[] };
  };
  response: {
    status: number;
    headers?: HarHeader[];
    content?: { text?: string; encoding?: string; mimeType?: string };
  };
  _resourceType?: string;
}

const headerMap = (headers: HarHeader[] = []): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const { name, value } of headers) {
    const key = name.toLowerCase();
    if (key.startsWith(':')) continue;
    out[key] = key in out ? `${out[key]}${key === 'set-cookie' ? '\n' : ', '}${value}` : value;
  }
  return out;
};

/** Read a HAR file exported from any browser, proxy or test tool. */
export function parseHar(text: string): Exchange[] {
  let entries: HarEntry[] | undefined;
  try {
    entries = JSON.parse(text)?.log?.entries;
  } catch {
    throw new ApiglassError('invalid_args', 'This file is not valid JSON, so it is not a HAR file.');
  }
  if (!Array.isArray(entries)) {
    throw new ApiglassError(
      'invalid_args',
      'No log.entries found. Export a HAR from the browser Network panel.',
    );
  }
  return entries.map(({ request, response, _resourceType }) => {
    const requestHeaders = headerMap(request.headers);
    if (!requestHeaders.cookie && request.cookies?.length) {
      requestHeaders.cookie = request.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    }
    const params = request.postData?.params;
    const body =
      request.postData?.text ??
      (params?.length
        ? new URLSearchParams(params.map((p) => [p.name, p.value ?? ''] as [string, string])).toString()
        : undefined);
    const content = response.content;
    const responseBody =
      content?.text !== undefined && content.encoding === 'base64'
        ? Buffer.from(content.text, 'base64').toString('utf8')
        : content?.text;
    const responseHeaders = headerMap(response.headers);
    if (!responseHeaders['content-type'] && content?.mimeType)
      responseHeaders['content-type'] = content.mimeType;
    return {
      method: request.method.toUpperCase(),
      url: request.url,
      requestHeaders,
      status: response.status,
      responseHeaders,
      ...(body !== undefined && { requestBody: body }),
      ...(responseBody !== undefined && { responseBody }),
      ...(requestHeaders.referer && { page: requestHeaders.referer }),
      ...(_resourceType && { resourceType: _resourceType }),
    };
  });
}
