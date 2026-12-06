import {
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
const currentPageButton = document.querySelector<HTMLButtonElement>('#current-page')!;
const dashboardButton = document.querySelector<HTMLButtonElement>('#dashboard')!;
const errorText = document.querySelector<HTMLParagraphElement>('#error')!;
const countText = document.querySelector<HTMLParagraphElement>('#count')!;

function showError(message: string): void {
  errorText.textContent = message;
}

async function refreshCount(): Promise<void> {
  try {
    const { count, menuError, automaticIsolationError, sessionOptions } = await browser.runtime.sendMessage({ type: 'status' });
    countText.textContent = count === null
      ? 'Active isolated session count unavailable.'
      : `${count} active isolated ${count === 1 ? 'session' : 'sessions'}`;
    updateSessionSelector(sessionTarget, sessionAvailability, sessionOptions ?? null);
    updateSessionNameAvailability(sessionTarget, sessionName);
    if (automaticIsolationError && !errorText.textContent) {
      showError(automaticIsolationError);
    } else if (menuError && !errorText.textContent) {
      showError(menuError);
    }
  } catch {
    countText.textContent = 'Active isolated session count unavailable.';
    updateSessionSelector(sessionTarget, sessionAvailability, null);
    updateSessionNameAvailability(sessionTarget, sessionName);
  }
}

async function open(value: string): Promise<void> {
  submitButton.disabled = true;
  currentPageButton.disabled = true;
  showError('');
  try {
    const { error } = await browser.runtime.sendMessage({
      type: 'open',
      value,
      ...sessionSelection(sessionTarget, sessionName),
    });
    if (error) {
      showError(error);
      input.focus();
    } else {
      window.close();
    }
  } catch {
    showError('RabbitHole could not reach its background page. Try again.');
  } finally {
    submitButton.disabled = false;
    currentPageButton.disabled = false;
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  void open(input.value);
});

sessionTarget.addEventListener('change', () => updateSessionNameAvailability(sessionTarget, sessionName));

pasteButton.addEventListener('click', async () => {
  showError(await pasteIntoInput(input, navigator.clipboard));
});

currentPageButton.addEventListener('click', async () => {
  currentPageButton.disabled = true;
  showError('');
  try {
    const { url, error } = await browser.runtime.sendMessage({ type: 'current-page' });
    if (error || !url) {
      showError(error || 'The active page address is not available.');
      return;
    }
    await open(url);
  } catch {
    showError('RabbitHole could not read the current page address.');
  } finally {
    currentPageButton.disabled = false;
  }
});

dashboardButton.addEventListener('click', () => {
  void browser.runtime.sendMessage({ type: 'open-dashboard' }).catch(() => {
    showError('RabbitHole could not open the session dashboard.');
  });
});

browser.runtime.onMessage.addListener(message => {
  if (message?.type === 'sessions-changed') {
    void refreshCount();
  }
});

void refreshCount();
