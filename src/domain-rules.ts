const rulesKey = 'rabbithole.domain-rules';
const globalEnabledKey = 'rabbithole.domain-isolation-enabled';

export interface DomainRule {
  hostname: string;
  enabled: boolean;
}

export interface DomainRuleStorage {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
}

export class DomainRuleError extends Error {}

export function normalizeDomain(value: string): string {
  const input = value.trim();
  if (
    !input
    || input.length > 253
    || /[\u0000-\u0020\u007f\u0080-\u009f\/@?#:*\\]/u.test(input)
  ) {
    throw new DomainRuleError('Enter a hostname only, without a scheme, port, path, or wildcard.');
  }

  let hostname: string;
  try {
    const parsed = new URL(`https://${input}/`);
    if (parsed.username || parsed.password || parsed.port || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new DomainRuleError('Enter a hostname only, without a scheme, port, path, or wildcard.');
    }
    hostname = parsed.hostname.toLowerCase().replace(/\.$/u, '');
  } catch (error) {
    if (error instanceof DomainRuleError) {
      throw error;
    }
    throw new DomainRuleError('Enter a valid website hostname.');
  }

  if (
    !hostname
    || hostname.length > 253
    || !/^[a-z0-9.-]+$/u.test(hostname)
    || hostname.split('.').some(label =>
      !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'),
    )
  ) {
    throw new DomainRuleError('Enter a valid website hostname.');
  }
  return hostname;
}

export function hostnameFromUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return undefined;
    }
    return normalizeDomain(url.hostname);
  } catch {
    return undefined;
  }
}

export function matchesExactDomain(ruleHostname: string, destinationHostname: string): boolean {
  try {
    return normalizeDomain(ruleHostname) === normalizeDomain(destinationHostname);
  } catch {
    return false;
  }
}

export function siteOriginPatterns(hostnameInput: string): string[] {
  const hostname = normalizeDomain(hostnameInput);
  return [`http://${hostname}/*`, `https://${hostname}/*`];
}

function hostnameFromOriginPattern(origin: string): string | undefined {
  try {
    const normalizedOrigin = origin.endsWith('/*') ? origin.slice(0, -1) : origin;
    const url = new URL(normalizedOrigin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return undefined;
    }
    return normalizeDomain(url.hostname);
  } catch {
    return undefined;
  }
}

function readRules(value: unknown): DomainRule[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const rules: DomainRule[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || !('hostname' in item) || !('enabled' in item)) {
      continue;
    }
    if (typeof item.hostname !== 'string' || typeof item.enabled !== 'boolean') {
      continue;
    }
    try {
      const hostname = normalizeDomain(item.hostname);
      if (!rules.some(rule => rule.hostname === hostname)) {
        rules.push({ hostname, enabled: item.enabled });
      }
    } catch {
      // Ignore corrupt configuration without activating any rule.
    }
  }
  return rules;
}

export class DomainRules {
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: DomainRuleStorage) {}

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.catch(() => undefined);
    return result;
  }

  async list(): Promise<DomainRule[]> {
    const values = await this.storage.get([rulesKey]);
    return readRules(values[rulesKey]);
  }

  async isGloballyEnabled(): Promise<boolean> {
    const values = await this.storage.get([globalEnabledKey]);
    return values[globalEnabledKey] === true;
  }

  setGlobalEnabled(enabled: boolean): Promise<void> {
    return this.serialize(async () => {
      await this.storage.set({ [globalEnabledKey]: enabled });
    });
  }

  add(hostnameInput: string): Promise<DomainRule[]> {
    const hostname = normalizeDomain(hostnameInput);
    return this.serialize(async () => {
      const rules = await this.list();
      if (!rules.some(rule => rule.hostname === hostname)) {
        rules.push({ hostname, enabled: false });
        await this.storage.set({ [rulesKey]: rules });
      }
      return rules;
    });
  }

  setEnabled(hostnameInput: string, enabled: boolean): Promise<DomainRule[]> {
    const hostname = normalizeDomain(hostnameInput);
    return this.serialize(async () => {
      const rules = await this.list();
      const rule = rules.find(candidate => candidate.hostname === hostname);
      if (!rule) {
        throw new DomainRuleError('That domain rule is no longer available.');
      }
      if (rule.enabled !== enabled) {
        rule.enabled = enabled;
        await this.storage.set({ [rulesKey]: rules });
      }
      return rules;
    });
  }

  remove(hostnameInput: string): Promise<DomainRule[]> {
    const hostname = normalizeDomain(hostnameInput);
    return this.serialize(async () => {
      const rules = (await this.list()).filter(rule => rule.hostname !== hostname);
      await this.storage.set({ [rulesKey]: rules });
      return rules;
    });
  }

  disable(hostnames: string[]): Promise<void> {
    const removed = new Set(hostnames.flatMap(hostname => {
      const fromOrigin = hostnameFromOriginPattern(hostname);
      if (fromOrigin) {
        return [fromOrigin];
      }
      try {
        return [normalizeDomain(hostname)];
      } catch {
        return [];
      }
    }));
    if (!removed.size) {
      return Promise.resolve();
    }
    return this.serialize(async () => {
      const rules = await this.list();
      let changed = false;
      for (const rule of rules) {
        if (removed.has(rule.hostname) && rule.enabled) {
          rule.enabled = false;
          changed = true;
        }
      }
      if (changed) {
        await this.storage.set({ [rulesKey]: rules });
      }
    });
  }
}
