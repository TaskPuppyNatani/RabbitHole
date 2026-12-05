import { describe, expect, it } from 'vitest';
import { DestinationError, sanitizeDestination } from '../src/destination.js';

describe('sanitizeDestination', () => {
  it('strips recognized tracking keys in any position, including repeats and encoded names', () => {
    expect(sanitizeDestination(
      'http://example.com/?gclid=1&video=2&UTM_Campaign=3&%66bclid=4&dclid=5&msclkid=6&igshid=7&gclid=8&%75tm_source=9',
    )).toBe('http://example.com/?video=2');
  });

  it('preserves the original encoding, ordering, repeated functional keys and fragment', () => {
    const input = 'https://EXAMPLE.com:443/a%2fb?v=123&t=30s&v=456&empty=&flag&x=%20%2f+~&utm_source=a#t=3&utm_source=keep';
    expect(sanitizeDestination(input)).toBe(
      'https://EXAMPLE.com:443/a%2fb?v=123&t=30s&v=456&empty=&flag&x=%20%2f+~#t=3&utm_source=keep',
    );
    expect(sanitizeDestination('https://example.com/?fbclid=123#keep')).toBe('https://example.com/#keep');
    expect(sanitizeDestination('https://example.com/?')).toBe('https://example.com/?');
  });

  it.each(['youtube.com', 'm.youtube.com', 'youtu.be', 'WWW.YOUTUBE.COM.'])('scrubs si on %s', host => {
    expect(sanitizeDestination(`https://${host}/watch?v=keep&si=remove&t=9`))
      .toBe(`https://${host}/watch?v=keep&t=9`);
  });

  it.each(['notyoutube.com', 'youtube.com.example.org', 'youtu.be.example.org'])('preserves si on %s', host => {
    expect(sanitizeDestination(`https://${host}/?si=functional&gclid=remove`))
      .toBe(`https://${host}/?si=functional`);
  });

  it.each([
    'https://name:password@example.org/?gclid=keep',
    'https://@example.org/?gclid=keep',
    'https://example.org/?utm_source=keep&X-Amz-Signature=signature',
    'https://example.org/?utm_source=keep&X-Goog-Credential=signature',
    'https://example.org/?utm_source=keep&%73ig=a%2f%2F',
    'https://youtube.com/?si=keep&token=token',
    'https://example.org/?code=secret&state=keep&fbclid=keep',
    'https://example.org/?%XX=unknown&utm_source=keep',
    'https://example.org/?utm_source=keep;v=functional',
  ])('preserves auth-sensitive or ambiguous input %s', url => {
    expect(sanitizeDestination(url)).toBe(url);
  });

  it.each([
    '', 'example.org', '//example.org', 'https://', 'https:///', 'https:///?v=1',
    'https://[bad]/', 'https://a\nb.test', 'http://example.org:65536', 'https://a b.test',
    'javascript:alert(1)', 'file:///tmp/test', 'about:blank', 'ftp://example.org',
    'data:text/html,foo', 'blob:https://example.org/a', 'moz-extension://foo/page.html',
  ])('rejects an invalid or unsupported URL %j', url => {
    expect(() => sanitizeDestination(url)).toThrow(DestinationError);
  });
});
