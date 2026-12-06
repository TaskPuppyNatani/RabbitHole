export async function pasteIntoInput(
  input: HTMLInputElement,
  clipboard: Pick<Clipboard, 'readText'>,
): Promise<string> {
  try {
    const value = await clipboard.readText();
    if (!value.trim()) {
      return 'The clipboard is empty.';
    }
    input.value = value.trim();
    input.focus();
    return '';
  } catch {
    return 'RabbitHole could not read the clipboard. Paste into the field with your keyboard instead.';
  }
}

export interface SessionChoice {
  cookieStoreId: string;
  name: string;
  label?: string;
  tabCount: number;
}

export interface SessionSelection {
  cookieStoreId?: string;
  sessionLabel?: string;
}

export function updateSessionSelector(
  selector: HTMLSelectElement,
  availability: HTMLElement,
  sessions: SessionChoice[] | null,
): void {
  const selected = selector.value;
  const fresh = document.createElement('option');
  fresh.value = '';
  fresh.textContent = 'New isolated session (default)';
  const options = (sessions ?? []).map(session => {
    const option = document.createElement('option');
    option.value = session.cookieStoreId;
    const tabs = session.tabCount === 1 ? 'tab' : 'tabs';
    option.textContent = `${session.label || `Session ${session.name.slice(-6)}`} (${session.tabCount} ${tabs})`;
    return option;
  });
  selector.replaceChildren(fresh, ...options);
  selector.disabled = sessions === null || sessions.length === 0;
  selector.value = sessions?.some(session => session.cookieStoreId === selected) ? selected : '';

  if (sessions === null) {
    availability.textContent = 'Existing sessions are unavailable. You can still create a new session.';
  } else if (sessions.length === 0) {
    availability.textContent = 'No active RabbitHole sessions.';
  } else {
    availability.textContent = 'Choose an active session to reuse its cookie context.';
  }
}

export function sessionSelection(selector: HTMLSelectElement, nameInput: HTMLInputElement): SessionSelection {
  return selector.value
    ? { cookieStoreId: selector.value }
    : { sessionLabel: nameInput.value };
}

export function updateSessionNameAvailability(
  selector: HTMLSelectElement,
  nameInput: HTMLInputElement,
): void {
  nameInput.disabled = selector.value !== '';
  if (nameInput.disabled) {
    nameInput.value = '';
  }
}

export function closeAllAfterConfirmation<T>(
  confirm: () => boolean,
  closeAll: () => Promise<T>,
): Promise<T | undefined> {
  return confirm() ? closeAll() : Promise.resolve(undefined);
}
