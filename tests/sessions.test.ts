import { describe, expect, it, vi } from 'vitest';
import { Ownership, SessionLabelError, type OwnedIdentity } from '../src/ownership.js';
import { IsolationError, SessionUnavailableError, Sessions } from '../src/sessions.js';

function setup() {
  let nextStore = 20;
  let nextTab = 1;
  const registry = new Map<string, browser.contextualIdentities.ContextualIdentity>();
  const tabs = new Map<number, browser.tabs.Tab>();
  const data: Record<string, unknown> = {};
  const storage = {
    get: vi.fn(async () => ({ ...data })),
    set: vi.fn(async (entries: Record<string, unknown>) => { Object.assign(data, entries); }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete data[key];
      }
    }),
  };

  function addIdentity(name: string, cookieStoreId = `firefox-container-${nextStore++}`) {
    const identity = { name, cookieStoreId, color: 'purple', colorCode: '', icon: 'circle', iconUrl: '' };
    registry.set(cookieStoreId, identity);
    return identity;
  }

  function addTab(cookieStoreId: string, url = 'about:blank') {
    const tab = { id: nextTab++, cookieStoreId, url, windowId: 1 } as browser.tabs.Tab & { id: number };
    tabs.set(tab.id, tab);
    return tab;
  }

  const api = {
    contextualIdentities: {
      create: vi.fn(async ({ name }: {name: string}) => addIdentity(name)),
      query: vi.fn(async () => [...registry.values()]),
      remove: vi.fn(async (cookieStoreId: string) => {
        const identity = registry.get(cookieStoreId)!;
        registry.delete(cookieStoreId);
        for (const [id, tab] of tabs) {
          if (tab.cookieStoreId === cookieStoreId) tabs.delete(id);
        }
        return identity;
      }),
    },
    tabs: {
      create: vi.fn(async ({ cookieStoreId, url }: { cookieStoreId?: string; url?: string }) =>
        addTab(cookieStoreId ?? 'firefox-default', url),
      ),
      query: vi.fn(async ({ cookieStoreId }: { cookieStoreId?: string | string[] }) =>
        [...tabs.values()].filter(tab => tab.cookieStoreId === cookieStoreId),
      ),
      remove: vi.fn(async (ids: number | number[]) => {
        for (const id of Array.isArray(ids) ? ids : [ids]) {
          tabs.delete(id);
        }
      }),
      update: vi.fn(async (id: number, { url, active }: { url?: string; active?: boolean }) => {
        const tab = tabs.get(id)!;
        if (url !== undefined) tab.url = url;
        if (active !== undefined) tab.active = active;
        return tab;
      }),
    },
    windows: {
      update: vi.fn(async (id: number, properties: { focused?: boolean }) =>
        ({ id, focused: properties.focused ?? false }) as browser.windows.Window,
      ),
    },
  };
  const ownership = new Ownership(storage);
  return { api, storage, ownership, data, registry, tabs, addIdentity, addTab, sessions: new Sessions(api, ownership) };
}

const destination = 'https://example.org/?v=keep&utm_source=test';
const ready = () => true;
const ownedName = 'RabbitHole 0123456789abcdef';

describe('RabbitHole sessions', () => {
  it('creates fresh stores per open and only navigates verified tabs after writing ownership', async () => {
    const { api, data, storage, ownership, sessions } = setup();
    await Promise.all([sessions.open(destination, { windowId: 2 }), sessions.open(destination, { windowId: 3 })]);
    const [first, second] = await ownership.list() as [OwnedIdentity, OwnedIdentity];
    expect(first.cookieStoreId).not.toBe(second.cookieStoreId);
    expect(first.name).not.toBe(second.name);
    expect(api.tabs.create.mock.calls).toEqual([
      [{ cookieStoreId: first.cookieStoreId, url: 'about:blank', windowId: 2 }],
      [{ cookieStoreId: second.cookieStoreId, url: 'about:blank', windowId: 3 }],
    ]);
    expect(storage.set).toHaveBeenCalledBefore(api.tabs.create);
    expect(api.tabs.update.mock.calls).toEqual([
      [1, { url: 'https://example.org/?v=keep' }],
      [2, { url: 'https://example.org/?v=keep' }],
    ]);
    expect(data).toEqual({
      [`rabbithole.owner:${first.cookieStoreId}`]: first.name,
      [`rabbithole.owner:${second.cookieStoreId}`]: second.name,
    });
    expect(await sessions.activeCount()).toBe(2);
  });

  it('rechecks authorization after creating an owned staging tab and before destination navigation', async () => {
    const { api, sessions, ownership, registry, tabs } = setup();
    const authorize = vi.fn(async () => true);
    await sessions.open(destination, { beforeNavigate: authorize });
    const [identity] = await ownership.list();
    expect(authorize).toHaveBeenCalledOnce();
    expect(api.tabs.update).toHaveBeenCalledWith(1, { url: 'https://example.org/?v=keep' });
    expect(registry.has(identity!.cookieStoreId)).toBe(true);

    const deny = vi.fn(async () => false);
    await expect(sessions.open(destination, { beforeNavigate: deny })).rejects.toBeInstanceOf(IsolationError);
    expect(deny).toHaveBeenCalledOnce();
    expect(api.tabs.update).toHaveBeenCalledTimes(1);
    expect(tabs.size).toBe(1);
    expect(registry.size).toBe(1);
  });

  it('preserves a session until its last tab closes', async () => {
    const { sessions, ownership, tabs, addTab, registry, data } = setup();
    await sessions.open(destination, { sessionLabel: 'Random Curiosity' });
    const { cookieStoreId } = (await ownership.list())[0]!;
    const child = addTab(cookieStoreId);
    tabs.delete(1);
    await sessions.reconcile(ready);
    expect(await sessions.activeCount()).toBe(1);
    expect(registry.has(cookieStoreId)).toBe(true);
    tabs.delete(child.id);
    await sessions.reconcile(ready);
    expect(registry.has(cookieStoreId)).toBe(false);
    expect(await ownership.list()).toEqual([]);
    expect(data).toEqual({});
  });

  it('stores an optional custom label separately from the generated owned identity name', async () => {
    const { sessions, ownership, data } = setup();
    await sessions.open(destination, { sessionLabel: '  AI Research  ' });
    const [identity] = await ownership.list();
    expect(identity?.name).toMatch(/^RabbitHole [a-f0-9]{16}$/);
    expect(identity?.label).toBe('AI Research');
    expect(data[`rabbithole.owner:${identity?.cookieStoreId}`]).toBe(identity?.name);
    expect(data[`rabbithole.label:${identity?.cookieStoreId}`]).toBe('AI Research');
  });

  it('validates session names before creating any browser state', async () => {
    const { api, sessions } = setup();
    await expect(sessions.open(destination, { sessionLabel: 'x'.repeat(41) }))
      .rejects.toBeInstanceOf(SessionLabelError);
    await expect(sessions.open(destination, { sessionLabel: 'Research\nTeam' }))
      .rejects.toBeInstanceOf(SessionLabelError);
    expect(api.contextualIdentities.create).not.toHaveBeenCalled();
    expect(api.tabs.create).not.toHaveBeenCalled();
  });

  it('opens URLs and searches in a selected owned session without creating another identity', async () => {
    const { api, sessions, ownership } = setup();
    await sessions.open(destination, { sessionLabel: 'AI Research' });
    const [identity] = await ownership.list();
    await sessions.open('https://example.net/?utm_source=test', { cookieStoreId: identity!.cookieStoreId });
    await sessions.open('rabbit habitats', { cookieStoreId: identity!.cookieStoreId });

    expect(api.contextualIdentities.create).toHaveBeenCalledTimes(1);
    expect(api.tabs.create.mock.calls.slice(1)).toEqual([
      [{ cookieStoreId: identity!.cookieStoreId, url: 'about:blank', windowId: undefined }],
      [{ cookieStoreId: identity!.cookieStoreId, url: 'about:blank', windowId: undefined }],
    ]);
    expect(api.tabs.update.mock.calls.slice(1)).toEqual([
      [2, { url: 'https://example.net/' }],
      [3, { url: 'https://duckduckgo.com/?q=rabbit%20habitats' }],
    ]);
    expect(await ownership.list()).toEqual([{ ...identity, label: 'AI Research' }]);
    expect((await sessions.activeSessions())[0]?.tabs).toHaveLength(3);
  });

  it('serializes an existing-session open ahead of a cleanup sweep', async () => {
    const { api, sessions, ownership, addTab } = setup();
    await sessions.open(destination);
    const [identity] = await ownership.list();
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    api.tabs.create.mockImplementationOnce(async ({ cookieStoreId, url }) => {
      enter();
      await released;
      return addTab(cookieStoreId!, url);
    });

    const opening = sessions.open(destination, { cookieStoreId: identity!.cookieStoreId });
    await entered;
    const sweep = sessions.reconcile(ready);
    release();
    await Promise.all([opening, sweep]);

    expect(api.contextualIdentities.remove).not.toHaveBeenCalled();
    expect(api.tabs.create).toHaveBeenLastCalledWith({
      cookieStoreId: identity!.cookieStoreId,
      url: 'about:blank',
      windowId: undefined,
    });
    expect(await sessions.activeCount()).toBe(1);
    expect((await sessions.activeSessions())[0]?.tabs).toHaveLength(2);
  });

  it('rejects stale and unowned session selections without opening a fallback tab', async () => {
    const { api, sessions, ownership } = setup();
    await expect(sessions.open(destination, { cookieStoreId: 'firefox-container-999' }))
      .rejects.toBeInstanceOf(SessionUnavailableError);
    await ownership.remember({ cookieStoreId: 'firefox-container-999', name: ownedName });
    await expect(sessions.open(destination, { cookieStoreId: 'firefox-container-999' }))
      .rejects.toBeInstanceOf(SessionUnavailableError);
    expect(api.contextualIdentities.create).not.toHaveBeenCalled();
    expect(api.tabs.create).not.toHaveBeenCalled();
    expect(api.tabs.update).not.toHaveBeenCalled();
  });

  it('does not revive an owned session after its final tab has disappeared', async () => {
    const { api, sessions, ownership, tabs } = setup();
    await sessions.open(destination);
    const [identity] = await ownership.list();
    tabs.clear();
    await expect(sessions.open(destination, { cookieStoreId: identity!.cookieStoreId }))
      .rejects.toBeInstanceOf(SessionUnavailableError);
    expect(api.tabs.create).toHaveBeenCalledTimes(1);
    expect(api.contextualIdentities.remove).not.toHaveBeenCalled();
  });

  it('removes a wrongly stored staging tab without navigating it', async () => {
    const { api, sessions, ownership, registry, tabs, addTab } = setup();
    await sessions.open(destination);
    const [identity] = await ownership.list();
    api.tabs.create.mockImplementationOnce(async () => addTab('firefox-default'));
    await expect(sessions.open(destination, { cookieStoreId: identity!.cookieStoreId }))
      .rejects.toBeInstanceOf(IsolationError);
    expect(api.tabs.update).toHaveBeenCalledTimes(1);
    expect(api.tabs.remove).toHaveBeenCalledWith(2);
    expect(tabs.size).toBe(1);
    expect(registry.has(identity!.cookieStoreId)).toBe(true);
    expect(await ownership.list()).toEqual([identity]);
  });

  it('keeps an existing session and its label when navigation into it fails', async () => {
    const { api, sessions, ownership, registry, tabs } = setup();
    await sessions.open(destination, { sessionLabel: 'Gaming' });
    const [identity] = await ownership.list();
    api.tabs.update.mockRejectedValueOnce(new Error('navigation refused'));
    await expect(sessions.open(destination, { cookieStoreId: identity!.cookieStoreId }))
      .rejects.toBeInstanceOf(IsolationError);
    expect(api.tabs.remove).toHaveBeenCalledWith(2);
    expect(registry.has(identity!.cookieStoreId)).toBe(true);
    expect(tabs.size).toBe(1);
    expect(await ownership.list()).toEqual([identity]);
  });

  it('exposes session IDs, generated labels, and tab counts without URLs or titles', async () => {
    const { sessions, ownership, addTab } = setup();
    await sessions.open(destination, { sessionLabel: 'Random Curiosity' });
    const { cookieStoreId, name } = (await ownership.list())[0]!;
    addTab(cookieStoreId, 'https://private.example/secret');
    const [session] = await sessions.activeSessions();
    expect(session).toEqual({
      cookieStoreId,
      name,
      label: 'Random Curiosity',
      tabs: [{ id: 1, windowId: 1 }, { id: 2, windowId: 1 }],
    });
    expect(JSON.stringify(session)).not.toContain('private.example');
  });

  it('focuses a tab only after checking its RabbitHole ownership', async () => {
    const { api, sessions, ownership } = setup();
    await sessions.open(destination);
    const { cookieStoreId } = (await ownership.list())[0]!;
    expect(await sessions.focusSession(cookieStoreId, 1)).toBe(true);
    expect(api.windows.update).toHaveBeenCalledWith(1, { focused: true });
    expect(api.tabs.update).toHaveBeenLastCalledWith(1, { active: true });
    expect(await sessions.focusSession('firefox-container-999', 1)).toBe(false);
    expect(await sessions.focusSession(cookieStoreId, 900)).toBe(false);
  });

  it('closes one owned session and keeps unrelated containers and tabs open', async () => {
    const { api, sessions, ownership, registry, tabs, data, addIdentity, addTab } = setup();
    await sessions.open(destination, { sessionLabel: 'Work Research' });
    const { cookieStoreId } = (await ownership.list())[0]!;
    const unrelated = addIdentity('User work container');
    addTab(unrelated.cookieStoreId);
    expect(await sessions.closeSession(cookieStoreId)).toEqual({ closed: true, remainingTabs: 0 });
    expect(registry.has(cookieStoreId)).toBe(false);
    expect(registry.has(unrelated.cookieStoreId)).toBe(true);
    expect(tabs.size).toBe(1);
    expect(api.tabs.remove).toHaveBeenCalledWith([1]);
    expect(await ownership.list()).toEqual([]);
    expect(data).toEqual({});
    expect(await sessions.closeSession(unrelated.cookieStoreId)).toEqual({ closed: false, remainingTabs: 0 });
    expect(tabs.size).toBe(1);
  });

  it('closes all owned sessions while preserving another extension’s container', async () => {
    const { sessions, registry, addIdentity, addTab, ownership } = setup();
    await Promise.all([sessions.open(destination), sessions.open(destination)]);
    const unrelated = addIdentity('Other extension container');
    addTab(unrelated.cookieStoreId);
    expect(await sessions.closeAllSessions()).toEqual({ closed: 2, failed: 0 });
    expect(registry.size).toBe(1);
    expect(registry.has(unrelated.cookieStoreId)).toBe(true);
    expect(await ownership.list()).toEqual([]);
  });

  it('reports a failed close-all operation and retains ownership for retry', async () => {
    const { api, sessions, ownership, registry } = setup();
    await sessions.open(destination);
    api.tabs.remove.mockRejectedValueOnce(new Error('tab close failed'));
    expect(await sessions.closeAllSessions()).toEqual({ closed: 0, failed: 1 });
    expect(await ownership.list()).toHaveLength(1);
    expect(registry.size).toBe(1);
  });

  it('keeps the ownership record when a requested session closure fails', async () => {
    const { api, sessions, ownership } = setup();
    await sessions.open(destination);
    const { cookieStoreId } = (await ownership.list())[0]!;
    api.tabs.remove.mockRejectedValueOnce(new Error('tab close failed'));
    await expect(sessions.closeSession(cookieStoreId)).rejects.toThrow('tab close failed');
    expect(await ownership.list()).toHaveLength(1);
  });

  it('rechecks ownership after the tab query before closing tabs', async () => {
    const { api, sessions, ownership, registry, tabs } = setup();
    await sessions.open(destination);
    const owned = (await ownership.list())[0]!;
    const identity = registry.get(owned.cookieStoreId)!;
    api.tabs.query.mockImplementationOnce(async () => {
      registry.set(identity.cookieStoreId, { ...identity, name: 'Renamed by user' });
      return [...tabs.values()].filter(tab => tab.cookieStoreId === owned.cookieStoreId);
    });
    expect(await sessions.closeSession(owned.cookieStoreId)).toEqual({ closed: false, remainingTabs: 1 });
    expect(api.tabs.remove).not.toHaveBeenCalled();
    expect(api.contextualIdentities.remove).not.toHaveBeenCalled();
    expect(await ownership.list()).toEqual([owned]);
  });

  it('rechecks ownership during close all before it removes tabs', async () => {
    const { api, sessions, ownership, registry, tabs } = setup();
    await sessions.open(destination);
    const owned = (await ownership.list())[0]!;
    const identity = registry.get(owned.cookieStoreId)!;
    api.tabs.query.mockImplementationOnce(async () => {
      registry.set(identity.cookieStoreId, { ...identity, name: 'Renamed by user' });
      return [...tabs.values()].filter(tab => tab.cookieStoreId === owned.cookieStoreId);
    });
    expect(await sessions.closeAllSessions()).toEqual({ closed: 0, failed: 1 });
    expect(api.tabs.remove).not.toHaveBeenCalled();
    expect(api.contextualIdentities.remove).not.toHaveBeenCalled();
  });

  it('reconciles a new manager using durable ID and name, retaining restored tabs and unrelated containers', async () => {
    const { api, sessions, storage, ownership, data, registry, tabs, addIdentity } = setup();
    await sessions.open(destination);
    await sessions.open(destination);
    tabs.delete(2);
    const active = registry.get('firefox-container-20')!;
    const sameName = addIdentity(active.name);
    const renamed = addIdentity('Renamed by user');
    await ownership.remember({ name: ownedName, cookieStoreId: renamed.cookieStoreId });
    const defaultId = { name: ownedName, cookieStoreId: 'firefox-default' };
    data['rabbithole.owner:firefox-default'] = defaultId.name;
    await ownership.remember({ name: ownedName, cookieStoreId: 'firefox-container-999' });

    const restarted = new Sessions(api, new Ownership(storage));
    await restarted.reconcile(ready);
    expect(api.contextualIdentities.remove.mock.calls).toEqual([['firefox-container-21']]);
    expect([...registry.keys()]).toEqual([active.cookieStoreId, sameName.cookieStoreId, renamed.cookieStoreId]);
    expect(await ownership.list()).toEqual([{ name: active.name, cookieStoreId: active.cookieStoreId }]);
  });

  it('serializes a sweep that arrives while the first tab is being created', async () => {
    const { api, sessions, addTab } = setup();
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    api.tabs.create.mockImplementationOnce(async ({ cookieStoreId }) => {
      enter();
      await released;
      return addTab(cookieStoreId!);
    });
    const opening = sessions.open(destination);
    await entered;
    const sweep = sessions.reconcile(ready);
    release();
    await Promise.all([opening, sweep]);
    expect(api.contextualIdentities.remove).not.toHaveBeenCalled();
    expect(await sessions.activeCount()).toBe(1);
  });

  it('defers a sweep if a tab transition occurs during its last-tab query', async () => {
    const { api, sessions, ownership, tabs, addTab } = setup();
    await sessions.open(destination);
    const { cookieStoreId } = (await ownership.list())[0]!;
    tabs.delete(1);
    let stable = true;
    api.tabs.query.mockImplementationOnce(async () => {
      stable = false;
      return [];
    });
    expect(await sessions.reconcile(() => stable)).toEqual({ failed: false, deferred: true });
    expect(api.contextualIdentities.remove).not.toHaveBeenCalled();
    addTab(cookieStoreId);
    await sessions.reconcile(ready);
    expect(await sessions.activeCount()).toBe(1);
  });

  it('retains an ownership record on cleanup failure and sweeps the remaining sessions', async () => {
    const { api, sessions, ownership, tabs } = setup();
    await Promise.all([sessions.open(destination), sessions.open(destination)]);
    tabs.clear();
    api.contextualIdentities.remove.mockRejectedValueOnce(new Error('busy'));
    expect(await sessions.reconcile(ready)).toEqual({ failed: true, deferred: false });
    expect((await ownership.list()).map(identity => identity.cookieStoreId)).toEqual(['firefox-container-20']);
    await sessions.reconcile(ready);
    expect(await ownership.list()).toEqual([]);
  });

  it('does not remove a container when its tab inventory cannot be checked', async () => {
    const { api, sessions, ownership } = setup();
    await sessions.open(destination);
    api.tabs.query.mockRejectedValueOnce(new Error('query unavailable'));
    expect((await sessions.reconcile(ready)).failed).toBe(true);
    expect(api.contextualIdentities.remove).not.toHaveBeenCalled();
    expect(await ownership.list()).toHaveLength(1);
  });

  it('does not open any tab when Firefox refuses container creation or ownership cannot be written', async () => {
    const { api, sessions, storage, registry } = setup();
    api.contextualIdentities.create.mockRejectedValueOnce(new Error('container disabled'));
    await expect(sessions.open(destination)).rejects.toBeInstanceOf(IsolationError);
    storage.set.mockRejectedValueOnce(new Error('write failed'));
    await expect(sessions.open(destination)).rejects.toBeInstanceOf(IsolationError);
    expect(api.tabs.create).not.toHaveBeenCalled();
    expect(api.tabs.update).not.toHaveBeenCalled();
    expect(registry.size).toBe(0);
  });

  it('rolls back tab creation failure with no ordinary-tab fallback', async () => {
    const { api, sessions, ownership, registry } = setup();
    api.tabs.create.mockRejectedValueOnce(new Error('window closed'));
    await expect(sessions.open(destination, { windowId: 2 })).rejects.toMatchObject({ cleanupPending: false });
    expect(api.tabs.create).toHaveBeenCalledTimes(1);
    expect(api.tabs.update).not.toHaveBeenCalled();
    expect(registry.size).toBe(0);
    expect(await ownership.list()).toEqual([]);
  });

  it('never navigates a tab returned from the wrong cookie store', async () => {
    const { api, sessions, addTab, registry, tabs } = setup();
    api.tabs.create.mockImplementationOnce(async () => addTab('firefox-default'));
    await expect(sessions.open(destination)).rejects.toBeInstanceOf(IsolationError);
    expect(api.tabs.update).not.toHaveBeenCalled();
    expect(api.tabs.remove).toHaveBeenCalledWith(1);
    expect(tabs.size).toBe(0);
    expect(api.contextualIdentities.remove).toHaveBeenCalledWith('firefox-container-20');
    expect(registry.size).toBe(0);
  });

  it('closes a verified staging tab when navigation fails and retains metadata if cleanup fails', async () => {
    const { api, sessions, ownership, tabs } = setup();
    api.tabs.update.mockRejectedValueOnce(new Error('navigation refused'));
    api.contextualIdentities.remove.mockRejectedValueOnce(new Error('remove failed'));
    await expect(sessions.open(destination)).rejects.toMatchObject({ cleanupPending: true });
    expect(api.tabs.remove).toHaveBeenCalledWith(1);
    expect(tabs.size).toBe(0);
    expect(await ownership.list()).toHaveLength(1);
    await sessions.reconcile(ready);
    expect(await ownership.list()).toEqual([]);
  });
});
