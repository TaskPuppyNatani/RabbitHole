import type { ActiveSession } from './sessions.js';
import { closeAllAfterConfirmation, pasteIntoInput } from './ui-actions.js';

const form = document.querySelector<HTMLFormElement>('#open-form')!;
const input = document.querySelector<HTMLInputElement>('#url')!;
const submitButton = document.querySelector<HTMLButtonElement>('#open')!;
const pasteButton = document.querySelector<HTMLButtonElement>('#paste')!;
const closeAllButton = document.querySelector<HTMLButtonElement>('#close-all')!;
const countText = document.querySelector<HTMLParagraphElement>('#count')!;
const isolationText = document.querySelector<HTMLParagraphElement>('#isolation')!;
const errorText = document.querySelector<HTMLParagraphElement>('#error')!;
const sessionList = document.querySelector<HTMLUListElement>('#session-list')!;

function showError(message: string): void {
  errorText.textContent = message;
}

async function open(value: string): Promise<void> {
  submitButton.disabled = true;
  showError('');
  try {
    const { error } = await browser.runtime.sendMessage({ type: 'open', value });
    if (error) {
      showError(error);
      input.focus();
    } else {
      input.value = '';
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
  title.textContent = `RabbitHole session ${session.name.slice(-6)}`;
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

async function refresh(): Promise<void> {
  try {
    const { activeSessions, isolationEnabled } = await browser.runtime.sendMessage({
      type: 'dashboard-status',
    });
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
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  void open(input.value);
});

pasteButton.addEventListener('click', async () => {
  showError(await pasteIntoInput(input, navigator.clipboard));
});

closeAllButton.addEventListener('click', () => void closeAll());
browser.runtime.onMessage.addListener(message => {
  if (message?.type === 'sessions-changed') {
    void refresh();
  }
});
browser.storage.local.onChanged.addListener(() => void refresh());

void refresh();
