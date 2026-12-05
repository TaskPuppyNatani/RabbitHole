const prefix = 'rabbithole.owner:';
const storeIdPattern = /^firefox-container-[1-9]\d*$/;
const namePattern = /^RabbitHole [a-f0-9]{16}$/;

export interface OwnedIdentity {
  cookieStoreId: string;
  name: string;
}

export function isOwnedIdentity(identity: OwnedIdentity): boolean {
  return storeIdPattern.test(identity.cookieStoreId) && namePattern.test(identity.name);
}

export class Ownership {
  constructor(private readonly storage: Pick<typeof browser.storage.local, 'get' | 'set' | 'remove'>) {}

  async list(): Promise<OwnedIdentity[]> {
    const values = await this.storage.get();
    const identities: OwnedIdentity[] = [];
    for (const [key, value] of Object.entries(values)) {
      if (!key.startsWith(prefix) || typeof value !== 'string') {
        continue;
      }
      const identity = { cookieStoreId: key.slice(prefix.length), name: value };
      if (isOwnedIdentity(identity)) {
        identities.push(identity);
      }
    }
    return identities;
  }

  async remember(identity: OwnedIdentity): Promise<void> {
    await this.storage.set({ [prefix + identity.cookieStoreId]: identity.name });
  }

  async forget(cookieStoreId: string): Promise<void> {
    await this.storage.remove(prefix + cookieStoreId);
  }
}
