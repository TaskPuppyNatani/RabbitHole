const trackingKeys = new Set(['fbclid', 'gclid', 'dclid', 'msclkid', 'igshid']);
const sensitiveKeys = new Set([
  'access_token', 'api_key', 'apikey', 'auth', 'auth_token', 'authorization',
  'code', 'credential', 'expires', 'hmac', 'jwt', 'key-pair-id', 'oauth_token',
  'policy', 'session', 'sessionid', 'sig', 'signature', 'state', 'token',
]);

export class DestinationError extends Error {}

export function sanitizeDestination(input: string): string {
  const destination = input.trim();
  if (!/^https?:\/\/[^/?#\\\s]/i.test(destination) || /[\u0000-\u0020\u007f]/u.test(destination)) {
    throw new DestinationError('Enter a complete HTTP or HTTPS URL.');
  }

  let parsed: URL;
  try {
    parsed = new URL(destination);
  } catch {
    throw new DestinationError('Enter a valid HTTP or HTTPS URL.');
  }

  const fragmentIndex = destination.indexOf('#');
  const beforeFragment = fragmentIndex === -1 ? destination : destination.slice(0, fragmentIndex);
  const queryIndex = beforeFragment.indexOf('?');
  // A raw authority check also preserves empty user-info such as https://@example.com.
  const authority = destination.slice(destination.indexOf('//') + 2).split(/[/?#]/, 1)[0];
  if (queryIndex === -1 || authority?.includes('@') || beforeFragment.includes('\\')) {
    return destination;
  }

  const rawQuery = beforeFragment.slice(queryIndex + 1);
  // Some servers also split on semicolons. Leave those fields untouched.
  if (rawQuery.includes(';')) {
    return destination;
  }
  const fields = rawQuery.split('&');
  let parameters: { field: string; key: string }[];
  try {
    parameters = fields.map(field => ({
      field,
      key: decodeURIComponent(field.split('=', 1)[0] ?? '').toLowerCase(),
    }));
  } catch {
    return destination;
  }

  if (parameters.some(({ key }) => sensitiveKeys.has(key) || /^(?:x-amz-|x-goog-|oauth_)/.test(key))) {
    return destination;
  }

  const host = parsed.hostname.replace(/\.$/, '');
  const youtube = host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
  const kept = parameters
    .filter(({ key }) => !key.startsWith('utm_') && !trackingKeys.has(key) && !(youtube && key === 'si'))
    .map(({ field }) => field);
  if (kept.length === fields.length) {
    return destination;
  }

  const query = kept.length ? `?${kept.join('&')}` : '';
  const fragment = fragmentIndex === -1 ? '' : destination.slice(fragmentIndex);
  return beforeFragment.slice(0, queryIndex) + query + fragment;
}
