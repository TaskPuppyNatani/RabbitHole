import {
  DomainRules,
  hostnameFromUrl,
  matchesExactDomain,
  siteOriginPatterns,
  type DomainRule,
} from './domain-rules.js';

export const DEFAULT_COOKIE_STORE_ID = 'firefox-default';

export interface NavigationRequestDetails {
  requestId: string;
  url: string;
  method: string;
  type: string;
  tabId: number;
  frameId: number;
  parentFrameId?: number;
  incognito?: boolean;
  cookieStoreId?: string;
  originUrl?: string;
  documentLifecycle?: string;
  frameType?: string;
}

export interface NavigationTabContext {
  id?: number;
  cookieStoreId?: string;
  incognito: boolean;
  windowId?: number;
}

export interface DomainIsolationApi {
  tabs: { get(tabId: number): Promise<NavigationTabContext> };
  permissions: { contains(permissions: { origins: string[] }): Promise<boolean> };
}

export interface IsolatedSessionOpener {
  open(
    url: string,
    options?: { windowId?: number; beforeNavigate?: () => Promise<boolean> },
  ): Promise<void>;
}

export interface BlockingResponse {
  cancel?: boolean;
}

export function hasEligibleRequestMetadata(details: NavigationRequestDetails): boolean {
  let destination: URL;
  try {
    destination = new URL(details.url);
  } catch {
    return false;
  }
  if (
    (destination.protocol !== 'http:' && destination.protocol !== 'https:')
    || details.method !== 'GET'
    || details.type !== 'main_frame'
    || details.frameId !== 0
    || details.parentFrameId !== -1
    || !Number.isInteger(details.tabId)
    || details.tabId < 0
    || (details.documentLifecycle !== undefined && details.documentLifecycle !== 'active')
    || details.incognito === true
    || (details.cookieStoreId !== undefined && details.cookieStoreId !== DEFAULT_COOKIE_STORE_ID)
    || (details.frameType !== undefined && details.frameType !== 'outermost_frame')
  ) {
    return false;
  }
  if (details.originUrl) {
    try {
      if (new URL(details.originUrl).protocol === 'moz-extension:') {
        return false;
      }
    } catch {
      // An opaque or invalid initiator does not prove a gesture. The request's
      // tab, frame, lifecycle, store, method, and destination remain authoritative.
    }
  }
  return true;
}

export function hasOrdinaryTabContext(
  details: NavigationRequestDetails,
  tab: NavigationTabContext,
): boolean {
  return tab.id === details.tabId
    && tab.cookieStoreId === DEFAULT_COOKIE_STORE_ID
    && tab.incognito === false;
}

export function hasEnabledExactRule(hostname: string, rules: DomainRule[]): boolean {
  return rules.some(rule => rule.enabled && matchesExactDomain(rule.hostname, hostname));
}

export class DomainIsolation {
  private readonly pending = new Map<string, Promise<BlockingResponse>>();

  constructor(
    private readonly api: DomainIsolationApi,
    private readonly rules: DomainRules,
    private readonly sessions: IsolatedSessionOpener,
    private readonly onFailure: () => void,
  ) {}

  handle(details: NavigationRequestDetails): Promise<BlockingResponse> {
    if (!hasEligibleRequestMetadata(details)) {
      return Promise.resolve({});
    }
    const existing = this.pending.get(details.requestId);
    if (existing) {
      return existing;
    }
    const route = this.route(details).finally(() => {
      this.pending.delete(details.requestId);
    });
    this.pending.set(details.requestId, route);
    return route;
  }

  private async route(details: NavigationRequestDetails): Promise<BlockingResponse> {
    const hostname = hostnameFromUrl(details.url);
    if (!hostname) {
      return {};
    }
    let authorized: boolean;
    try {
      authorized = await this.isAuthorized(details, hostname);
    } catch {
      // Without a confirmed enabled rule and current site permission, this
      // request is outside the interception contract.
      return {};
    }
    if (!authorized) {
      return {};
    }

    let tab: NavigationTabContext;
    try {
      tab = await this.api.tabs.get(details.tabId);
    } catch {
      return {};
    }
    if (!hasOrdinaryTabContext(details, tab)) {
      return {};
    }

    try {
      await this.sessions.open(details.url, {
        windowId: tab.windowId,
        beforeNavigate: () => this.isAuthorized(details, hostname),
      });
    } catch {
      try {
        this.onFailure();
      } catch {
        // The original request still must stay canceled if feedback cannot be shown.
      }
    }
    // The original request stays canceled even when isolated opening fails.
    return { cancel: true };
  }

  private async isAuthorized(details: NavigationRequestDetails, hostname: string): Promise<boolean> {
    const [globallyEnabled, configuredRules] = await Promise.all([
      this.rules.isGloballyEnabled(),
      this.rules.list(),
    ]);
    if (!globallyEnabled || !hasEnabledExactRule(hostname, configuredRules)) {
      return false;
    }
    const permissionGranted = await this.api.permissions.contains({ origins: siteOriginPatterns(hostname) });
    if (!permissionGranted) {
      await this.rules.disable([hostname]);
      return false;
    }
    try {
      const tab = await this.api.tabs.get(details.tabId);
      return hasEligibleRequestMetadata(details) && hasOrdinaryTabContext(details, tab);
    } catch {
      return false;
    }
  }
}
