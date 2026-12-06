import { resolveInput } from './input.js';
import {
  isOwnedIdentity,
  normalizeSessionLabel,
  SessionLabelError,
  type OwnedIdentity,
  type Ownership,
} from './ownership.js';

type SessionBrowser = {
  contextualIdentities: Pick<typeof browser.contextualIdentities, 'create' | 'query' | 'remove'>;
  tabs: Pick<typeof browser.tabs, 'create' | 'query' | 'remove'> & {
    update(tabId: number, properties: { url?: string; active?: boolean }): Promise<browser.tabs.Tab>;
  };
  windows?: Pick<typeof browser.windows, 'update'>;
};

export interface ActiveSession {
  cookieStoreId: string;
  name: string;
  label?: string;
  tabs: Array<{ id: number; windowId: number }>;
}

export interface SessionOpenOptions {
  windowId?: number;
  cookieStoreId?: string;
  sessionLabel?: string;
  beforeNavigate?: () => Promise<boolean>;
}

export class IsolationError extends Error {
  constructor(readonly cleanupPending: boolean) {
    super('Firefox could not open an isolated tab. Check that Container Tabs are enabled.');
  }
}

export class SessionUnavailableError extends Error {
  constructor(readonly cleanupPending: boolean) {
    super('That RabbitHole session is no longer available. Choose New isolated session or another active session.');
  }
}

export class Sessions {
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly api: SessionBrowser, private readonly ownership: Ownership) {}

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.catch(() => undefined);
    return result;
  }

  open(input: string, options: SessionOpenOptions = {}): Promise<void> {
    return this.serialize(async () => {
      const url = resolveInput(input);
      const label = normalizeSessionLabel(options.sessionLabel);

      if (options.cookieStoreId !== undefined) {
        if (label) {
          throw new SessionLabelError('Session names can only be set for a new isolated session.');
        }
        const identity = await this.ownedIdentity(options.cookieStoreId);
        if (!identity) {
          throw new SessionUnavailableError(false);
        }
        const openTabs = await this.tabsIn(identity);
        if (!openTabs.some(tab => tab.cookieStoreId === identity.cookieStoreId && tab.id !== undefined)) {
          throw new SessionUnavailableError(false);
        }
        await this.openTab(url, identity, options.windowId);
        return;
      }

      const name = `RabbitHole ${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
      let identity: OwnedIdentity | undefined;
      try {
        const created = await this.api.contextualIdentities.create({ name, color: 'purple', icon: 'circle' });
        if (created.name !== name || !isOwnedIdentity(created)) {
          throw new IsolationError(false);
        }
        identity = { cookieStoreId: created.cookieStoreId, name, ...(label ? { label } : {}) };
        await this.ownership.remember(identity);
        await this.openTab(url, identity, options.windowId, options.beforeNavigate);
      } catch {
        const cleanupPending = identity ? await this.rollback(identity) : false;
        throw new IsolationError(cleanupPending);
      }
    });
  }

  private async openTab(
    url: string,
    identity: OwnedIdentity,
    windowId?: number,
    beforeNavigate?: () => Promise<boolean>,
  ): Promise<void> {
    let stagingTab: number | undefined;
    try {
      const tab = await this.api.tabs.create({ url: 'about:blank', cookieStoreId: identity.cookieStoreId, windowId });
      stagingTab = tab.id;
      if (tab.cookieStoreId !== identity.cookieStoreId || tab.id === undefined) {
        throw new IsolationError(false);
      }
      if (!(await this.stillOwned(identity))) {
        throw new SessionUnavailableError(false);
      }
      if (beforeNavigate && !(await beforeNavigate())) {
        throw new IsolationError(false);
      }
      await this.api.tabs.update(tab.id, { url });
    } catch (error) {
      let cleanupPending = false;
      if (stagingTab !== undefined) {
        try {
          await this.api.tabs.remove(stagingTab);
        } catch {
          cleanupPending = true;
        }
      }
      if (error instanceof SessionUnavailableError) {
        throw new SessionUnavailableError(cleanupPending);
      }
      throw new IsolationError(cleanupPending || (error instanceof IsolationError && error.cleanupPending));
    }
  }

  private async rollback(identity: OwnedIdentity, stagingTab?: number): Promise<boolean> {
    let closeFailed = false;
    if (stagingTab !== undefined) {
      try {
        await this.api.tabs.remove(stagingTab);
      } catch {
        closeFailed = true;
      }
    }
    try {
      const identities = await this.api.contextualIdentities.query({});
      const result = await this.reconcileIdentity(identity, identities, () => true);
      return closeFailed && result === 'active';
    } catch {
      // The first storage write may have failed. Try to leave a record for a later sweep.
      await this.ownership.remember(identity).catch(() => undefined);
      return true;
    }
  }

  async activeCount(): Promise<number> {
    return (await this.activeSessions()).length;
  }

  async activeSessions(): Promise<ActiveSession[]> {
    return this.serialize(async () => {
      const owned = await this.ownership.list();
      if (!owned.length) {
        return [];
      }
      const identities = await this.api.contextualIdentities.query({});
      const sessions = await Promise.all(owned.map(async identity => {
        if (!this.matches(identity, identities)) {
          return undefined;
        }
        const tabs = (await this.tabsIn(identity))
          .filter(tab => tab.id !== undefined)
          .map(tab => ({ id: tab.id!, windowId: tab.windowId }));
        return tabs.length ? { ...identity, tabs } : undefined;
      }));
      return sessions.filter((session): session is ActiveSession => session !== undefined);
    });
  }

  focusSession(cookieStoreId: string, tabId: number): Promise<boolean> {
    return this.serialize(async () => {
      const identity = await this.ownedIdentity(cookieStoreId);
      if (!identity) {
        return false;
      }
      const tabs = await this.tabsIn(identity);
      const tab = tabs.find(candidate => candidate.id === tabId);
      if (
        !tab
        || tab.cookieStoreId !== identity.cookieStoreId
        || tab.windowId === undefined
        || !this.api.windows
        || !(await this.stillOwned(identity))
      ) {
        return false;
      }
      await this.api.windows.update(tab.windowId, { focused: true });
      await this.api.tabs.update(tabId, { active: true });
      return true;
    });
  }

  closeSession(cookieStoreId: string): Promise<{ closed: boolean; remainingTabs: number }> {
    return this.serialize(async () => {
      const identity = await this.ownedIdentity(cookieStoreId);
      if (!identity) {
        return { closed: false, remainingTabs: 0 };
      }
      const currentTabs = await this.tabsIn(identity);
      const currentIds = currentTabs.flatMap(tab =>
        tab.cookieStoreId === identity.cookieStoreId && tab.id !== undefined ? [tab.id] : [],
      );
      if (currentIds.length) {
        if (!(await this.stillOwned(identity))) {
          return { closed: false, remainingTabs: currentTabs.length };
        }
        await this.api.tabs.remove(currentIds);
      }
      const remaining = (await this.tabsIn(identity))
        .filter(tab => tab.cookieStoreId === identity.cookieStoreId);
      if (remaining.length) {
        return { closed: false, remainingTabs: remaining.length };
      }
      if (!(await this.stillOwned(identity))) {
        return { closed: false, remainingTabs: 0 };
      }
      await this.api.contextualIdentities.remove(identity.cookieStoreId);
      await this.ownership.forget(identity.cookieStoreId);
      return { closed: true, remainingTabs: 0 };
    });
  }

  closeAllSessions(): Promise<{ closed: number; failed: number }> {
    return this.serialize(async () => {
      const owned = await this.ownership.list();
      if (!owned.length) {
        return { closed: 0, failed: 0 };
      }
      const identities = await this.api.contextualIdentities.query({});
      const ownedExisting = owned.filter(identity => this.matches(identity, identities));
      let closed = 0;
      let failed = 0;
      for (const identity of ownedExisting) {
        try {
          const currentTabs = await this.tabsIn(identity);
          const currentIds = currentTabs.flatMap(tab =>
            tab.cookieStoreId === identity.cookieStoreId && tab.id !== undefined ? [tab.id] : [],
          );
          if (currentIds.length) {
            if (!(await this.stillOwned(identity))) {
              failed++;
              continue;
            }
            await this.api.tabs.remove(currentIds);
          }
          if ((await this.tabsIn(identity)).some(tab => tab.cookieStoreId === identity.cookieStoreId)) {
            failed++;
            continue;
          }
          if (!(await this.stillOwned(identity))) {
            failed++;
            continue;
          }
          await this.api.contextualIdentities.remove(identity.cookieStoreId);
          await this.ownership.forget(identity.cookieStoreId);
          closed++;
        } catch {
          failed++;
        }
      }
      return { closed, failed };
    });
  }

  private async ownedIdentity(cookieStoreId: string): Promise<OwnedIdentity | undefined> {
    const ownership = await this.ownership.list();
    const identity = ownership.find(candidate => candidate.cookieStoreId === cookieStoreId);
    if (!identity) {
      return undefined;
    }
    const identities = await this.api.contextualIdentities.query({});
    return this.matches(identity, identities) ? identity : undefined;
  }

  private async stillOwned(identity: OwnedIdentity): Promise<boolean> {
    const records = await this.ownership.list();
    if (!records.some(record =>
      record.cookieStoreId === identity.cookieStoreId && record.name === identity.name,
    )) {
      return false;
    }
    const identities = await this.api.contextualIdentities.query({});
    return this.matches(identity, identities);
  }

  reconcile(canRemove: () => boolean): Promise<{ failed: boolean; deferred: boolean }> {
    return this.serialize(async () => {
      const result = { failed: false, deferred: false };
      const owned = await this.ownership.list();
      if (!owned.length) {
        return result;
      }
      const identities = await this.api.contextualIdentities.query({});
      for (const identity of owned) {
        try {
          if (await this.reconcileIdentity(identity, identities, canRemove) === 'deferred') {
            result.deferred = true;
          }
        } catch {
          // Keep this record and continue sweeping other owned containers.
          result.failed = true;
        }
      }
      return result;
    });
  }

  private matches(identity: OwnedIdentity, identities: OwnedIdentity[]): boolean {
    return identities.some(current =>
      current.cookieStoreId === identity.cookieStoreId && current.name === identity.name,
    );
  }

  private tabsIn(identity: OwnedIdentity): Promise<browser.tabs.Tab[]> {
    return this.api.tabs.query({ cookieStoreId: identity.cookieStoreId });
  }

  private async reconcileIdentity(
    identity: OwnedIdentity,
    identities: OwnedIdentity[],
    canRemove: () => boolean,
  ): Promise<'active' | 'deferred' | 'done'> {
    if (this.matches(identity, identities)) {
      if (!canRemove()) {
        return 'deferred';
      }
      if ((await this.tabsIn(identity)).length > 0) {
        return 'active';
      }
      if (!canRemove()) {
        return 'deferred';
      }
      // Firefox clears the container's data on removal. Query immediately before removing it.
      await this.api.contextualIdentities.remove(identity.cookieStoreId);
    }
    await this.ownership.forget(identity.cookieStoreId);
    return 'done';
  }
}
