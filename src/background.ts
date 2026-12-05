import { DestinationError } from './destination.js';
import { Ownership } from './ownership.js';
import { IsolationError, Sessions } from './sessions.js';
import { currentPageDestination } from './current-page.js';

const menuId = 'rabbithole-open';
const cleanupAlarm = 'rabbithole-cleanup';
const retryAlarm = 'rabbithole-cleanup-retry';
const sessions = new Sessions(browser, new Ownership(browser.storage.local));
const popupUrl = browser.runtime.getURL('popup.html');
const dashboardUrl = browser.runtime.getURL('dashboard.html');
const transitionDelay = 1000;
const startupDelay = 5000;
let sweepAfter = 0;
let tabRevision = 0;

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

async function open(url: string, windowId?: number): Promise<{ error?: string }> {
  try {
    await sessions.open(url, windowId);
    void browser.runtime.sendMessage({ type: 'sessions-changed' }).catch(() => undefined);
    return {};
  } catch (error) {
    if (error instanceof DestinationError) {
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
  const result = await open(info.linkUrl, tab.windowId);
  await browser.storage.session.set({ menuError: result.error ?? '' });
  if (result.error) {
    await browser.action.openPopup({ windowId: tab.windowId }).catch(() => undefined);
  }
});

async function popupStatus(): Promise<{ count: number | null; menuError: string }> {
  const { menuError } = await browser.storage.session.get('menuError');
  const count = await sessions.activeCount().catch(() => null);
  return { count, menuError: typeof menuError === 'string' ? menuError : '' };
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
  if (
    (sender.url === popupUrl || sender.url === dashboardUrl)
    && 'type' in message
    && message.type === 'open'
    && 'value' in message
    && typeof message.value === 'string'
  ) {
    return open(message.value);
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
