import { describe, expect, it, vi } from 'vitest';
import { DomainRules } from '../src/domain-rules.js';
import {
  DomainIsolation,
  hasEligibleRequestMetadata,
  hasEnabledExactRule,
  hasOrdinaryTabContext,
  type NavigationRequestDetails,
} from '../src/domain-isolation.js';

const eligibleRequest: NavigationRequestDetails = {
  requestId: 'request-1',
  url: 'https://example.com/page?utm_source=source',
  method: 'GET',
  type: 'main_frame',
  tabId: 4,
  frameId: 0,
  parentFrameId: -1,
  incognito: false,
  documentLifecycle: 'active',
  originUrl: 'https://source.example/page',
};

function setup({
  enabled = true,
  global = true,
  permissionGranted = true,
  tab = { id: 4, cookieStoreId: 'firefox-default', incognito: false, windowId: 8 },
  storageError,
  permissionError,
  tabError,
  openError,
}: {
  enabled?: boolean;
  global?: boolean;
  permissionGranted?: boolean;
  tab?: { id: number; cookieStoreId: string; incognito: boolean; windowId?: number };
  storageError?: Error;
  permissionError?: Error;
  tabError?: Error;
  openError?: Error;
} = {}) {
  const stored: Record<string, unknown> = {
    'rabbithole.domain-rules': [{ hostname: 'example.com', enabled }],
    'rabbithole.domain-isolation-enabled': global,
  };
  const storage = {
    get: vi.fn(async (keys: string[]) => {
      if (storageError) throw storageError;
      return Object.fromEntries(keys.filter(key => key in stored).map(key => [key, stored[key]]));
    }),
    set: vi.fn(async (next: Record<string, unknown>) => { Object.assign(stored, next); }),
  };
  const api = {
    tabs: { get: vi.fn(async () => {
      if (tabError) throw tabError;
      return tab;
    }) },
    permissions: { contains: vi.fn(async () => {
      if (permissionError) throw permissionError;
      return permissionGranted;
    }) },
  };
  const sessions = {
    open: vi.fn(async (_url: string, options?: { beforeNavigate?: () => Promise<boolean> }) => {
      if (options?.beforeNavigate && !(await options.beforeNavigate())) {
        throw new Error('Authorization changed while creating the session.');
      }
      if (openError) {
        throw openError;
      }
    }),
  };
  const onFailure = vi.fn();
  return {
    stored,
    api,
    sessions,
    onFailure,
    isolation: new DomainIsolation(api, new DomainRules(storage), sessions, onFailure),
  };
}

describe('automatic domain isolation eligibility', () => {
  it('accepts active HTTP(S) main-frame GETs without inferring how they started', () => {
    expect(hasEligibleRequestMetadata(eligibleRequest)).toBe(true);
    expect(hasEligibleRequestMetadata({ ...eligibleRequest, originUrl: undefined })).toBe(true);
    expect(hasEligibleRequestMetadata({ ...eligibleRequest, originUrl: 'https://site.example/script' })).toBe(true);
    expect(hasEligibleRequestMetadata({ ...eligibleRequest, url: 'http://example.com/redirected' })).toBe(true);
    expect(hasEligibleRequestMetadata({ ...eligibleRequest, documentLifecycle: undefined })).toBe(true);
  });

  it.each([
    { method: 'POST' },
    { type: 'sub_frame' },
    { frameId: 2 },
    { parentFrameId: 5 },
    { tabId: -1 },
    { url: 'file:///tmp/page' },
    { url: 'moz-extension://id/page.html' },
    { incognito: true },
    { cookieStoreId: 'firefox-container-1' },
    { type: 'speculative' },
    { documentLifecycle: 'prerender' },
    { documentLifecycle: 'cached' },
    { documentLifecycle: 'pending_deletion' },
    { frameType: 'sub_frame' },
    { originUrl: 'moz-extension://id/dashboard.html' },
  ])('rejects unsupported request metadata $method $type $documentLifecycle', details => {
    expect(hasEligibleRequestMetadata({ ...eligibleRequest, ...details })).toBe(false);
  });

  it('requires a live tab in the ordinary default store', () => {
    expect(hasOrdinaryTabContext(eligibleRequest, {
      id: 4,
      cookieStoreId: 'firefox-default',
      incognito: false,
    })).toBe(true);
    expect(hasOrdinaryTabContext(eligibleRequest, {
      id: 4,
      cookieStoreId: 'firefox-container-1',
      incognito: false,
    })).toBe(false);
    expect(hasOrdinaryTabContext(eligibleRequest, {
      id: 4,
      cookieStoreId: 'firefox-default',
      incognito: true,
    })).toBe(false);
    expect(hasOrdinaryTabContext(eligibleRequest, {
      id: 5,
      cookieStoreId: 'firefox-default',
      incognito: false,
    })).toBe(false);
  });

  it('matches only enabled exact hostnames', () => {
    expect(hasEnabledExactRule('example.com', [{ hostname: 'example.com', enabled: true }])).toBe(true);
    expect(hasEnabledExactRule('shop.example.com', [{ hostname: 'example.com', enabled: true }])).toBe(false);
    expect(hasEnabledExactRule('example.com', [{ hostname: 'example.com', enabled: false }])).toBe(false);
  });

  it('cancels the ordinary request and opens it through the isolated session manager', async () => {
    const { api, sessions, isolation, onFailure } = setup();
    await expect(isolation.handle(eligibleRequest)).resolves.toEqual({ cancel: true });
    expect(sessions.open).toHaveBeenCalledWith(eligibleRequest.url, expect.objectContaining({
      windowId: 8,
      beforeNavigate: expect.any(Function),
    }));
    expect(api.permissions.contains).toHaveBeenCalledWith({
      origins: ['http://example.com/*', 'https://example.com/*'],
    });
    expect(onFailure).not.toHaveBeenCalled();
  });

  it.each([
    { enabled: false },
    { global: false },
    { permissionGranted: false },
    { tab: { id: 4, cookieStoreId: 'firefox-container-3', incognito: false } },
    { tab: { id: 4, cookieStoreId: 'firefox-default', incognito: true } },
  ])('does not intercept without active authorization and an ordinary tab', async options => {
    const { sessions, isolation } = setup(options);
    await expect(isolation.handle(eligibleRequest)).resolves.toEqual({});
    expect(sessions.open).not.toHaveBeenCalled();
  });

  it('keeps a matching request canceled if isolated opening fails', async () => {
    const { sessions, isolation, onFailure } = setup({ openError: new Error('tabs.create failed') });
    await expect(isolation.handle(eligibleRequest)).resolves.toEqual({ cancel: true });
    expect(sessions.open).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it.each([
    { storageError: new Error('temporary storage failure') },
    { permissionError: new Error('temporary permission check failure') },
    { tabError: new Error('temporary tab lookup failure') },
  ])('does not route or reject when eligibility cannot be confirmed', async failure => {
    const { sessions, isolation, onFailure } = setup(failure);
    await expect(isolation.handle(eligibleRequest)).resolves.toEqual({});
    expect(sessions.open).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('cancels but does not navigate if permission is revoked during session creation', async () => {
    let containsCount = 0;
    const setupResult = setup();
    setupResult.api.permissions.contains.mockImplementation(async () => ++containsCount < 2);
    setupResult.sessions.open.mockImplementation(async (_url, options) => {
      if (options?.beforeNavigate) {
        expect(await options.beforeNavigate()).toBe(false);
        throw new Error('permission revoked');
      }
    });
    await expect(setupResult.isolation.handle(eligibleRequest)).resolves.toEqual({ cancel: true });
    expect(setupResult.onFailure).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent handling of the same request ID', async () => {
    const { sessions, isolation } = setup();
    const [first, second] = await Promise.all([
      isolation.handle(eligibleRequest),
      isolation.handle(eligibleRequest),
    ]);
    expect(first).toEqual({ cancel: true });
    expect(second).toEqual({ cancel: true });
    expect(sessions.open).toHaveBeenCalledTimes(1);
  });
});
