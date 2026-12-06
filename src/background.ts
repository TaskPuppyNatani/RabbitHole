import { DestinationError } from './destination.js';
import { Ownership, SessionLabelError } from './ownership.js';
import { IsolationError, SessionUnavailableError, Sessions, type SessionOpenOptions } from './sessions.js';
import { currentPageDestination } from './current-page.js';
import { DomainIsolation, type NavigationRequestDetails } from './domain-isolation.js';
import { DomainRuleError, DomainRules, siteOriginPatterns } from './domain-rules.js';

const menuId = 'rabbithole-open';
const cleanupAlarm = 'rabbithole-cleanup';
const retryAlarm = 'rabbithole-cleanup-retry';
const sessions = new Sessions(browser, new Ownership(browser.storage.local));
const domainRules = new DomainRules(browser.storage.local);
const popupUrl = browser.runtime.getURL('popup.html');
const dashboardUrl = browser.runtime.getURL('dashboard.html');
const transitionDelay = 1000;
const startupDelay = 5000;
let sweepAfter = 0;
let tabRevision = 0;

const automaticIsolationError = 'A matching navigation was canceled because RabbitHole could not finish opening it in isolation. Check the rule and open the page again in RabbitHole; it was not retried in your regular tab.';

function reportAutomaticIsolationFailure(): void {
  void browser.action.setBadgeBackgroundColor({ color: '#b43b5e' }).catch(() => undefined);
  void browser.action.setBadgeText({ text: '!' }).catch(() => undefined);
  void browser.action.setTitle({ title: 'RabbitHole could not complete automatic isolation. Open the dashboard for details.' }).catch(() => undefined);
  void browser.storage.session.set({ automaticIsolationError })
    .then(() => browser.runtime.sendMessage({ type: 'automatic-isolation-error' }))
    .catch(() => undefined);
}

async function clearAutomaticIsolationFailure(): Promise<void> {
  await browser.storage.session.remove('automaticIsolationError').catch(() => undefined);
  await browser.action.setBadgeText({ text: '' }).catch(() => undefined);
  await browser.action.setTitle({ title: 'RabbitHole' }).catch(() => undefined);
}

async function domainSettingsStatus(): Promise<{
  globalEnabled: boolean;
  rules: Array<{ hostname: string; enabled: boolean; permissionGranted: boolean | null }>;
  automaticIsolationError: string;
}> {
  const [globalEnabled, configuredRules, sessionState] = await Promise.all([
    domainRules.isGloballyEnabled(),
    domainRules.list(),
    browser.storage.session.get('automaticIsolationError'),
  ]);
  const permissionStates = new Map<string, boolean | null>();
  const revoked: string[] = [];
  await Promise.all(configuredRules.map(async rule => {
    try {
      const granted = await browser.permissions.contains({ origins: siteOriginPatterns(rule.hostname) });
      permissionStates.set(rule.hostname, granted);
      if (!granted && rule.enabled) {
        revoked.push(rule.hostname);
      }
    } catch {
      permissionStates.set(rule.hostname, null);
    }
  }));
  if (revoked.length) {
    await domainRules.disable(revoked);
  }
  const currentRules = revoked.length ? await domainRules.list() : configuredRules;
  const storedError = sessionState.automaticIsolationError;
  return {
    globalEnabled,
    rules: currentRules.map(rule => ({
      ...rule,
      permissionGranted: permissionStates.get(rule.hostname) ?? null,
    })),
    automaticIsolationError: typeof storedError === 'string' ? storedError : '',
  };
}

const domainIsolation = new DomainIsolation(browser, domainRules, sessions, reportAutomaticIsolationFailure);

// Register synchronously so Firefox can restore the blocking listener when its
// Manifest V3 event page wakes for a matching request.
browser.webRequest.onBeforeRequest.addListener(
  details => domainIsolation.handle(details as NavigationRequestDetails),
  { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] },
  ['blocking'],
);

function notifyDomainSettingsChanged(): void {
  void browser.runtime.sendMessage({ type: 'domain-rules-changed' }).catch(() => undefined);
}

browser.permissions.onAdded.addListener(() => {
  // A permission grant only refreshes its displayed status. It does not enable a rule.
  notifyDomainSettingsChanged();
});

browser.permissions.onRemoved.addListener(change => {
  void domainRules.disable(change.origins ?? [])
    .catch(() => undefined)
    .then(notifyDomainSettingsChanged);
});

function scheduleCleanup(delay: number): void {
  sweepAfter = Math.max(sweepAfter, Date.now() + delay);
  browser.alarms.create(cleanupAlarm, { when: sweepAfter });
}

function onTabTransition(): void {
  tabRevision++;
  scheduleCleanup(transitionDelay);
  void browser.runtime.sendMessage({ type: 'sessions-changed' }).catch(() => undefined);
}

async function sweep(retry: boolean): Promise<void> {
  const revision = tabRevision;
  try {
    const windows = await browser.windows.getAll({ windowTypes: ['normal'] });
    if (windows.length === 0) {
      // Wait for a normal window or the next startup instead of sweeping during shutdown.
      return;
    }
    const result = await sessions.reconcile(() =>
      revision === tabRevision && Date.now() >= sweepAfter,
    );
    if (result.deferred) {
      scheduleCleanup(transitionDelay);
    }
    if (!result.failed || retry) {
      return;
    }
  } catch {
    if (retry) {
      return;
    }
  }
  browser.alarms.create(retryAlarm, { delayInMinutes: 0.5 });
}

async function open(url: string, options: SessionOpenOptions = {}): Promise<{ error?: string }> {
  try {
    await sessions.open(url, options);
    void browser.runtime.sendMessage({ type: 'sessions-changed' }).catch(() => undefined);
    return {};
  } catch (error) {
    if (error instanceof DestinationError) {
      return { error: error.message };
    }
    if (error instanceof SessionLabelError) {
      return { error: error.message };
    }
    if (error instanceof SessionUnavailableError) {
      if (error.cleanupPending) {
        scheduleCleanup(transitionDelay);
      }
      return { error: error.message };
    }
    if (error instanceof IsolationError && error.cleanupPending) {
      scheduleCleanup(transitionDelay);
    }
    return { error: 'Firefox could not open an isolated tab. Check that Container Tabs are enabled.' };
  }
}

browser.runtime.onInstalled.addListener(() => {
  browser.menus.create({ id: menuId, title: 'Open in RabbitHole', contexts: ['link'] });
  scheduleCleanup(startupDelay);
});
browser.runtime.onStartup.addListener(() => scheduleCleanup(startupDelay));

browser.tabs.onCreated.addListener(onTabTransition);
browser.tabs.onRemoved.addListener(onTabTransition);
browser.tabs.onDetached.addListener(onTabTransition);
browser.tabs.onAttached.addListener(onTabTransition);
browser.windows.onCreated.addListener(onTabTransition);
browser.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === cleanupAlarm || alarm.name === retryAlarm) {
    return sweep(alarm.name === retryAlarm);
  }
});

browser.menus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== menuId || typeof info.linkUrl !== 'string' || !tab || tab.incognito) {
    return;
  }
  const result = await open(info.linkUrl, { windowId: tab.windowId });
  await browser.storage.session.set({ menuError: result.error ?? '' });
  if (result.error) {
    await browser.action.openPopup({ windowId: tab.windowId }).catch(() => undefined);
  }
});

async function popupStatus(): Promise<{
  count: number | null;
  menuError: string;
  automaticIsolationError: string;
  sessionOptions: Array<{ cookieStoreId: string; name: string; label?: string; tabCount: number }> | null;
}> {
  const { menuError, automaticIsolationError } = await browser.storage.session.get([
    'menuError',
    'automaticIsolationError',
  ]);
  const recoverableError = typeof automaticIsolationError === 'string' ? automaticIsolationError : '';
  try {
    const activeSessions = await sessions.activeSessions();
    return {
      count: activeSessions.length,
      menuError: typeof menuError === 'string' ? menuError : '',
      automaticIsolationError: recoverableError,
      sessionOptions: activeSessions.map(({ cookieStoreId, name, label, tabs }) => ({
        cookieStoreId,
        name,
        ...(label ? { label } : {}),
        tabCount: tabs.length,
      })),
    };
  } catch {
    return {
      count: null,
      menuError: typeof menuError === 'string' ? menuError : '',
      automaticIsolationError: recoverableError,
      sessionOptions: null,
    };
  }
}

browser.runtime.onMessage.addListener((message: unknown, sender) => {
  if (sender.id !== browser.runtime.id || !message || typeof message !== 'object') {
    return;
  }
  if (sender.url === dashboardUrl && 'type' in message && message.type === 'sessions-changed') {
    return;
  }
  if (sender.url === popupUrl && 'type' in message && message.type === 'status') {
    return popupStatus();
  }
  if (sender.url === popupUrl && 'type' in message && message.type === 'current-page') {
    return currentPageDestination(browser.tabs)
      .then(url => ({ url }))
      .catch(error => ({ error: error instanceof Error ? error.message : 'This page cannot be opened in RabbitHole.' }));
  }
  if (sender.url === popupUrl && 'type' in message && message.type === 'open-dashboard') {
    return browser.tabs.create({ url: dashboardUrl });
  }
  if (sender.url === dashboardUrl && 'type' in message && message.type === 'dashboard-status') {
    return sessions.activeSessions()
      .then(activeSessions => ({ activeSessions, isolationEnabled: true }))
      .catch(() => ({ activeSessions: [], isolationEnabled: false }));
  }
  if (sender.url === dashboardUrl && 'type' in message && message.type === 'domain-settings-status') {
    return domainSettingsStatus()
      .catch(() => ({
        globalEnabled: false,
        rules: [],
        automaticIsolationError: '',
        error: 'RabbitHole could not check automatic-isolation settings. Try again.',
      }));
  }
  if (
    sender.url === dashboardUrl
    && 'type' in message
    && message.type === 'domain-add'
    && 'hostname' in message
    && typeof message.hostname === 'string'
  ) {
    return domainRules.add(message.hostname)
      .then(() => {
        notifyDomainSettingsChanged();
        return {};
      })
      .catch(error => ({
        error: error instanceof DomainRuleError ? error.message : 'RabbitHole could not save that domain rule.',
      }));
  }
  if (
    sender.url === dashboardUrl
    && 'type' in message
    && message.type === 'domain-set-enabled'
    && 'hostname' in message
    && typeof message.hostname === 'string'
    && 'enabled' in message
    && typeof message.enabled === 'boolean'
  ) {
    const setEnabled = async () => {
      if (message.enabled) {
        const granted = await browser.permissions.contains({ origins: siteOriginPatterns(message.hostname as string) });
        if (!granted) {
          throw new Error('Approve Firefox site access before enabling this domain rule.');
        }
      }
      await domainRules.setEnabled(message.hostname as string, message.enabled as boolean);
      notifyDomainSettingsChanged();
      return {};
    };
    return setEnabled().catch(error => ({
      error: error instanceof DomainRuleError || error instanceof Error
        ? error.message
        : 'RabbitHole could not update that domain rule.',
    }));
  }
  if (
    sender.url === dashboardUrl
    && 'type' in message
    && message.type === 'domain-remove'
    && 'hostname' in message
    && typeof message.hostname === 'string'
  ) {
    const removeRule = async () => {
      const origins = siteOriginPatterns(message.hostname as string);
      await domainRules.remove(message.hostname as string);
      const removed = await browser.permissions.remove({ origins });
      notifyDomainSettingsChanged();
      return removed
        ? {}
        : { error: 'The rule was removed, but Firefox still grants its site access. Remove that access in the RabbitHole extension settings.' };
    };
    return removeRule().catch(error => ({
      error: error instanceof DomainRuleError
        ? error.message
        : 'RabbitHole removed the rule, but could not confirm that Firefox site access was removed.',
    }));
  }
  if (
    sender.url === dashboardUrl
    && 'type' in message
    && message.type === 'domain-set-global'
    && 'enabled' in message
    && typeof message.enabled === 'boolean'
  ) {
    return domainRules.setGlobalEnabled(message.enabled)
      .then(() => {
        notifyDomainSettingsChanged();
        return {};
      })
      .catch(() => ({ error: 'RabbitHole could not update automatic isolation. Try again.' }));
  }
  if (sender.url === dashboardUrl && 'type' in message && message.type === 'clear-automatic-isolation-error') {
    return clearAutomaticIsolationFailure().then(() => ({}));
  }
  if (
    (sender.url === popupUrl || sender.url === dashboardUrl)
    && 'type' in message
    && message.type === 'open'
    && 'value' in message
    && typeof message.value === 'string'
  ) {
    const hasSelection = 'cookieStoreId' in message;
    const cookieStoreId = hasSelection ? message.cookieStoreId : undefined;
    const hasLabel = 'sessionLabel' in message;
    const sessionLabel = 'sessionLabel' in message ? message.sessionLabel : undefined;
    if (
      (hasSelection && (typeof cookieStoreId !== 'string' || !cookieStoreId))
      || (hasLabel && typeof sessionLabel !== 'string')
    ) {
      return Promise.resolve({ error: 'The selected RabbitHole session or session name is invalid.' });
    }
    return open(message.value, {
      ...(hasSelection ? { cookieStoreId: cookieStoreId as string } : {}),
      ...(hasLabel ? { sessionLabel: sessionLabel as string } : {}),
    });
  }
  if (
    sender.url === dashboardUrl
    && 'type' in message
    && message.type === 'focus-session'
    && 'cookieStoreId' in message
    && typeof message.cookieStoreId === 'string'
    && 'tabId' in message
    && typeof message.tabId === 'number'
  ) {
    return sessions.focusSession(message.cookieStoreId, message.tabId)
      .then(focused => ({ focused }))
      .catch(() => ({ focused: false }));
  }
  if (
    sender.url === dashboardUrl
    && 'type' in message
    && message.type === 'close-session'
    && 'cookieStoreId' in message
    && typeof message.cookieStoreId === 'string'
  ) {
    return sessions.closeSession(message.cookieStoreId)
      .then(result => {
        void browser.runtime.sendMessage({ type: 'sessions-changed' }).catch(() => undefined);
        return result;
      })
      .catch(() => ({ closed: false, remainingTabs: 0, error: 'RabbitHole could not close that session.' }));
  }
  if (sender.url === dashboardUrl && 'type' in message && message.type === 'close-all-sessions') {
    return sessions.closeAllSessions().then(result => {
      void browser.runtime.sendMessage({ type: 'sessions-changed' }).catch(() => undefined);
      return result;
    });
  }
});
