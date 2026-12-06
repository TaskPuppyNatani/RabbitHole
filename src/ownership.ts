const prefix = 'rabbithole.owner:';
const labelPrefix = 'rabbithole.label:';
const storeIdPattern = /^firefox-container-[1-9]\d*$/;
const namePattern = /^RabbitHole [a-f0-9]{16}$/;
export const maxSessionLabelLength = 40;

export class SessionLabelError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export function normalizeSessionLabel(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(value)) {
    throw new SessionLabelError('Session names cannot contain control characters.');
  }
  const label = value.trim();
  if (Array.from(label).length > maxSessionLabelLength) {
    throw new SessionLabelError(`Session names must be ${maxSessionLabelLength} characters or fewer.`);
  }
  return label || undefined;
}

export interface OwnedIdentity {
  cookieStoreId: string;
  name: string;
  label?: string;
}

export function isOwnedIdentity(identity: OwnedIdentity): boolean {
  return storeIdPattern.test(identity.cookieStoreId) && namePattern.test(identity.name);
}

export class Ownership {
  constructor(private readonly storage: Pick<typeof browser.storage.local, 'get' | 'set' | 'remove'>) {}

  async list(): Promise<OwnedIdentity[]> {
    const values = await this.storage.get();
    const labels = new Map<string, string>();
    for (const [key, value] of Object.entries(values)) {
      if (!key.startsWith(labelPrefix) || typeof value !== 'string') {
        continue;
      }
      try {
        const label = normalizeSessionLabel(value);
        if (label) {
          labels.set(key.slice(labelPrefix.length), label);
        }
      } catch {
        // Ignore corrupt or obsolete labels without losing valid ownership records.
      }
    }

    const identities: OwnedIdentity[] = [];
    for (const [key, value] of Object.entries(values)) {
      if (!key.startsWith(prefix) || typeof value !== 'string') {
        continue;
      }
      const cookieStoreId = key.slice(prefix.length);
      const label = labels.get(cookieStoreId);
      const identity = { cookieStoreId, name: value, ...(label ? { label } : {}) };
      if (isOwnedIdentity(identity)) {
        identities.push(identity);
      }
    }
    return identities;
  }

  async remember(identity: OwnedIdentity): Promise<void> {
    const label = normalizeSessionLabel(identity.label);
    const values: Record<string, string> = { [prefix + identity.cookieStoreId]: identity.name };
    if (label) {
      values[labelPrefix + identity.cookieStoreId] = label;
    }
    await this.storage.set(values);
  }

  async forget(cookieStoreId: string): Promise<void> {
    await this.storage.remove([prefix + cookieStoreId, labelPrefix + cookieStoreId]);
  }
}
