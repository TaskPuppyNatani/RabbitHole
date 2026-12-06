import { describe, expect, it, vi } from 'vitest';
import {
  DomainRuleError,
  DomainRules,
  matchesExactDomain,
  normalizeDomain,
} from '../src/domain-rules.js';

function setup(initial: Record<string, unknown> = {}) {
  const values = { ...initial };
  const storage = {
    get: vi.fn(async (keys: string[]) => Object.fromEntries(keys
      .filter(key => key in values)
      .map(key => [key, values[key]]))),
    set: vi.fn(async (next: Record<string, unknown>) => { Object.assign(values, next); }),
  };
  return { storage, values, rules: new DomainRules(storage) };
}

describe('domain rules', () => {
  it('normalizes exact hostnames and IDNs without including subdomains', () => {
    expect(normalizeDomain('  Example.COM.  ')).toBe('example.com');
    expect(normalizeDomain('bücher.example')).toBe('xn--bcher-kva.example');
    expect(matchesExactDomain('example.com', 'EXAMPLE.com')).toBe(true);
    expect(matchesExactDomain('example.com', 'shop.example.com')).toBe(false);
  });

  it.each([
    '',
    'https://example.com',
    'example.com/path',
    'user@example.com',
    'example.com:8443',
    '*.example.com',
    'example..com',
    '-example.com',
    'example-.com',
  ])('rejects malformed or broader host input %s', input => {
    expect(() => normalizeDomain(input)).toThrow(DomainRuleError);
  });

  it('adds rules disabled by default and serializes their updates', async () => {
    const { rules, values } = setup();
    await Promise.all([
      rules.add('example.com'),
      rules.add('EXAMPLE.COM'),
      rules.add('other.example'),
    ]);
    expect(await rules.list()).toEqual([
      { hostname: 'example.com', enabled: false },
      { hostname: 'other.example', enabled: false },
    ]);
    await rules.setEnabled('example.com', true);
    expect(values['rabbithole.domain-rules']).toEqual([
      { hostname: 'example.com', enabled: true },
      { hostname: 'other.example', enabled: false },
    ]);
  });

  it('ignores corrupt stored entries without activating them', async () => {
    const { rules } = setup({
      'rabbithole.domain-rules': [
        { hostname: 'example.com', enabled: true },
        { hostname: '*.example.com', enabled: true },
        { hostname: 'unrelated.example', enabled: 'yes' },
      ],
      'rabbithole.domain-isolation-enabled': false,
    });
    expect(await rules.list()).toEqual([{ hostname: 'example.com', enabled: true }]);
    expect(await rules.isGloballyEnabled()).toBe(false);
  });

  it('disables rules when their site permissions are revoked', async () => {
    const { rules } = setup({
      'rabbithole.domain-rules': [{ hostname: 'example.com', enabled: true }],
    });
    await rules.disable(['https://example.com/*', 'example.com']);
    expect(await rules.list()).toEqual([{ hostname: 'example.com', enabled: false }]);
  });
});
