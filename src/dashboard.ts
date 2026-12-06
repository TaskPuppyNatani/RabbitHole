import type { ActiveSession } from './sessions.js';
import { normalizeDomain, siteOriginPatterns } from './domain-rules.js';
import {
  closeAllAfterConfirmation,
  pasteIntoInput,
  sessionSelection,
  updateSessionNameAvailability,
  updateSessionSelector,
} from './ui-actions.js';

const form = document.querySelector<HTMLFormElement>('#open-form')!;
const input = document.querySelector<HTMLInputElement>('#url')!;
const sessionTarget = document.querySelector<HTMLSelectElement>('#session-target')!;
const sessionName = document.querySelector<HTMLInputElement>('#session-name')!;
const sessionAvailability = document.querySelector<HTMLParagraphElement>('#session-availability')!;
const submitButton = document.querySelector<HTMLButtonElement>('#open')!;
const pasteButton = document.querySelector<HTMLButtonElement>('#paste')!;
const closeAllButton = document.querySelector<HTMLButtonElement>('#close-all')!;
const countText = document.querySelector<HTMLParagraphElement>('#count')!;
const isolationText = document.querySelector<HTMLParagraphElement>('#isolation')!;
const errorText = document.querySelector<HTMLParagraphElement>('#error')!;
const sessionList = document.querySelector<HTMLUListElement>('#session-list')!;
const domainForm = document.querySelector<HTMLFormElement>('#domain-form')!;
const domainInput = document.querySelector<HTMLInputElement>('#domain-input')!;
const domainAddButton = document.querySelector<HTMLButtonElement>('#domain-add')!;
const domainGlobalToggle = document.querySelector<HTMLInputElement>('#automatic-enabled')!;
const domainStatus = document.querySelector<HTMLParagraphElement>('#domain-status')!;
const domainRuleList = document.querySelector<HTMLUListElement>('#domain-rule-list')!;
const automaticError = document.querySelector<HTMLParagraphElement>('#automatic-error')!;
const dismissAutomaticError = document.querySelector<HTMLButtonElement>('#dismiss-automatic-error')!;

interface DomainRuleStatus {
  hostname: string;
  enabled: boolean;
  permissionGranted: boolean | null;
}

function showError(message: string): void {
  errorText.textContent = message;
}

function showDomainError(message: string): void {
  automaticError.textContent = message;
  dismissAutomaticError.hidden = !message;
}

async function open(value: string): Promise<void> {
  submitButton.disabled = true;
  showError('');
  const selection = sessionSelection(sessionTarget, sessionName);
  try {
    const { error } = await browser.runtime.sendMessage({ type: 'open', value, ...selection });
    if (error) {
      showError(error);
      input.focus();
    } else {
      input.value = '';
      if (!selection.cookieStoreId) {
        sessionName.value = '';
      }
      window.focus();
      await refresh();
    }
  } catch {
    showError('RabbitHole could not open this isolated session.');
  } finally {
    submitButton.disabled = false;
  }
}

function appendSession(session: ActiveSession): void {
  const item = document.createElement('li');
  item.className = 'session-item';

  const summary = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'session-title';
  title.textContent = session.label || `RabbitHole session ${session.name.slice(-6)}`;
  const count = document.createElement('div');
  count.className = 'muted';
  count.textContent = `${session.tabs.length} open ${session.tabs.length === 1 ? 'tab' : 'tabs'}`;
  summary.append(title, count);

  const tabActions = document.createElement('div');
  tabActions.className = 'tab-actions';
  session.tabs.forEach((tab, index) => {
    const button = document.createElement('button');
    button.className = 'secondary';
    button.type = 'button';
    button.textContent = `Focus tab ${index + 1}`;
    button.addEventListener('click', () => void focusTab(session.cookieStoreId, tab.id));
    tabActions.append(button);
  });

  const sessionActions = document.createElement('div');
  sessionActions.className = 'session-actions';
  const closeButton = document.createElement('button');
  closeButton.className = 'danger';
  closeButton.type = 'button';
  closeButton.textContent = 'Close session';
  closeButton.addEventListener('click', () => void closeSession(session));
  sessionActions.append(closeButton);
  item.append(summary, tabActions, sessionActions);
  sessionList.append(item);
}

async function focusTab(cookieStoreId: string, tabId: number): Promise<void> {
  try {
    const { focused } = await browser.runtime.sendMessage({ type: 'focus-session', cookieStoreId, tabId });
    if (!focused) {
      showError('That RabbitHole tab is no longer available.');
    } else {
      showError('');
    }
  } catch {
    showError('RabbitHole could not focus that session tab.');
  }
}

async function closeSession(session: ActiveSession): Promise<void> {
  const confirmed = window.confirm(
    `Close this RabbitHole session? This closes ${session.tabs.length} tabs and removes its site data.`,
  );
  if (!confirmed) {
    return;
  }
  try {
    const result = await browser.runtime.sendMessage({
      type: 'close-session',
      cookieStoreId: session.cookieStoreId,
    });
    if (!result.closed) {
      showError('RabbitHole could not close every tab in that session.');
    } else {
      showError('');
    }
    await refresh();
  } catch {
    showError('RabbitHole could not close that session.');
  }
}

async function closeAll(): Promise<void> {
  try {
    const active = await browser.runtime.sendMessage({ type: 'dashboard-status' });
    if (!active.isolationEnabled) {
      showError('RabbitHole could not check session ownership. Try again.');
      return;
    }
    if (!active.activeSessions.length) {
      showError('');
      return;
    }
    const result = await closeAllAfterConfirmation(
      () => window.confirm(
        `Close all ${active.activeSessions.length} RabbitHole sessions? This closes their tabs and removes their site data.`,
      ),
      () => browser.runtime.sendMessage({ type: 'close-all-sessions' }),
    );
    if (result === undefined) {
      return;
    }
    showError(result.failed ? `${result.failed} session(s) could not be closed.` : '');
    await refresh();
  } catch {
    showError('RabbitHole could not close all sessions. Try again.');
  }
}

function updateDomainRule(hostname: string, enabled: boolean, toggle: HTMLInputElement): void {
  let permissionRequest: Promise<boolean> | undefined;
  if (enabled) {
    try {
      // Firefox requires this request to be made directly from the user's toggle action.
      permissionRequest = browser.permissions.request({ origins: siteOriginPatterns(hostname) });
    } catch {
      showDomainError('Firefox could not request site access. Check the extension permissions and try again.');
      toggle.checked = false;
      return;
    }
  }
  toggle.disabled = true;
  void (async () => {
    try {
      if (permissionRequest && !(await permissionRequest)) {
        showDomainError('Site access was not granted. This rule remains disabled until you approve Firefox’s request.');
        toggle.checked = false;
        return;
      }
      const result = await browser.runtime.sendMessage({
        type: 'domain-set-enabled',
        hostname,
        enabled,
      });
      if (result?.error) {
        showDomainError(result.error);
        toggle.checked = !enabled;
      } else {
        showDomainError('');
      }
    } catch {
      showDomainError('RabbitHole could not update this rule. Try again.');
      toggle.checked = !enabled;
    } finally {
      toggle.disabled = false;
      await refreshDomainSettings();
    }
  })();
}

function appendDomainRule(rule: DomainRuleStatus, globalEnabled: boolean): void {
  const item = document.createElement('li');
  item.className = 'domain-rule';

  const info = document.createElement('div');
  const hostname = document.createElement('div');
  hostname.className = 'domain-rule-host';
  hostname.textContent = rule.hostname;
  const permission = document.createElement('div');
  permission.className = 'domain-rule-permission';
  if (rule.permissionGranted === null) {
    permission.textContent = 'Site access status unavailable';
    permission.classList.add('missing');
  } else if (rule.permissionGranted) {
    permission.textContent = `Site access granted · ${rule.enabled && globalEnabled ? 'Automatic isolation enabled' : rule.enabled ? 'Rule enabled · global switch off' : 'Automatic isolation disabled'}`;
    permission.classList.add('permission-state');
  } else {
    permission.textContent = 'Site access not granted · rule disabled';
    permission.classList.add('missing');
  }
  info.append(hostname, permission);

  const controls = document.createElement('div');
  controls.className = 'domain-rule-controls';
  const label = document.createElement('label');
  label.className = 'switch-control';
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.checked = rule.enabled;
  toggle.setAttribute('aria-label', `Enable automatic isolation for ${rule.hostname}`);
  toggle.addEventListener('change', () => updateDomainRule(rule.hostname, toggle.checked, toggle));
  label.append(toggle);

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'danger';
  remove.textContent = 'Remove';
  remove.setAttribute('aria-label', `Remove ${rule.hostname} and its site access`);
  remove.addEventListener('click', () => void removeDomainRule(rule.hostname, remove));
  controls.append(label, remove);
  item.append(info, controls);
  domainRuleList.append(item);
}

async function removeDomainRule(hostname: string, button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  try {
    const result = await browser.runtime.sendMessage({ type: 'domain-remove', hostname });
    if (result?.error) {
      showDomainError(result.error);
    } else {
      showDomainError('');
    }
  } catch {
    showDomainError('RabbitHole could not remove this rule. Try again.');
  } finally {
    await refreshDomainSettings();
  }
}

async function refreshDomainSettings(): Promise<void> {
  try {
    const status = await browser.runtime.sendMessage({ type: 'domain-settings-status' });
    if (status.error) {
      domainStatus.textContent = status.error;
      return;
    }
    domainGlobalToggle.checked = status.globalEnabled;
    domainRuleList.replaceChildren();
    const rules = status.rules as DomainRuleStatus[];
    domainStatus.textContent = rules.length
      ? `${rules.length} domain ${rules.length === 1 ? 'rule' : 'rules'}`
      : 'No domain rules. Automatic isolation is disabled until you add one.';
    rules.forEach(rule => appendDomainRule(rule, status.globalEnabled));
    if (status.automaticIsolationError && !automaticError.textContent) {
      showDomainError(status.automaticIsolationError);
    }
  } catch {
    domainStatus.textContent = 'Automatic-isolation settings are unavailable. Try again.';
  }
}

async function refresh(): Promise<void> {
  try {
    const { activeSessions, isolationEnabled } = await browser.runtime.sendMessage({
      type: 'dashboard-status',
    });
    updateSessionSelector(
      sessionTarget,
      sessionAvailability,
      isolationEnabled
        ? activeSessions.map((session: ActiveSession) => ({
          cookieStoreId: session.cookieStoreId,
          name: session.name,
          ...(session.label ? { label: session.label } : {}),
          tabCount: session.tabs.length,
        }))
        : null,
    );
    updateSessionNameAvailability(sessionTarget, sessionName);
    sessionList.replaceChildren();
    if (!isolationEnabled) {
      countText.textContent = 'Session information unavailable.';
      isolationText.textContent = 'Container isolation is unavailable. Enable Firefox Container Tabs to use RabbitHole.';
      return;
    }
    isolationText.textContent = 'Container isolation is available.';
    countText.textContent = `${activeSessions.length} active isolated ${activeSessions.length === 1 ? 'session' : 'sessions'}`;
    if (activeSessions.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'muted';
      empty.textContent = 'No active sessions.';
      sessionList.append(empty);
      return;
    }
    activeSessions.forEach(appendSession);
  } catch {
    countText.textContent = 'Session information unavailable.';
    isolationText.textContent = 'RabbitHole could not check container isolation.';
    updateSessionSelector(sessionTarget, sessionAvailability, null);
    updateSessionNameAvailability(sessionTarget, sessionName);
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  void open(input.value);
});

domainForm.addEventListener('submit', event => {
  event.preventDefault();
  let hostname: string;
  try {
    hostname = normalizeDomain(domainInput.value);
  } catch (error) {
    showDomainError(error instanceof Error ? error.message : 'Enter a valid website hostname.');
    domainInput.focus();
    return;
  }
  domainAddButton.disabled = true;
  void browser.runtime.sendMessage({ type: 'domain-add', hostname })
    .then(result => {
      if (result?.error) {
        showDomainError(result.error);
      } else {
        domainInput.value = '';
        showDomainError('');
      }
    })
    .catch(() => showDomainError('RabbitHole could not save this domain rule. Try again.'))
    .finally(async () => {
      domainAddButton.disabled = false;
      await refreshDomainSettings();
    });
});

domainGlobalToggle.addEventListener('change', () => {
  const enabled = domainGlobalToggle.checked;
  domainGlobalToggle.disabled = true;
  void browser.runtime.sendMessage({ type: 'domain-set-global', enabled })
    .then(result => {
      if (result?.error) {
        showDomainError(result.error);
      } else {
        showDomainError('');
      }
    })
    .catch(() => showDomainError('RabbitHole could not update automatic isolation. Try again.'))
    .finally(async () => {
      domainGlobalToggle.disabled = false;
      await refreshDomainSettings();
    });
});

dismissAutomaticError.addEventListener('click', async () => {
  await browser.runtime.sendMessage({ type: 'clear-automatic-isolation-error' }).catch(() => undefined);
  showDomainError('');
});

sessionTarget.addEventListener('change', () => updateSessionNameAvailability(sessionTarget, sessionName));

pasteButton.addEventListener('click', async () => {
  showError(await pasteIntoInput(input, navigator.clipboard));
});

closeAllButton.addEventListener('click', () => void closeAll());
browser.runtime.onMessage.addListener(message => {
  if (message?.type === 'sessions-changed') {
    void refresh();
  }
  if (message?.type === 'domain-rules-changed' || message?.type === 'automatic-isolation-error') {
    void refreshDomainSettings();
  }
});
browser.storage.local.onChanged.addListener(() => {
  void refresh();
  void refreshDomainSettings();
});
browser.storage.session.onChanged.addListener(() => void refreshDomainSettings());

void refresh();
void refreshDomainSettings();
