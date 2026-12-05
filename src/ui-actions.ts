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

export function closeAllAfterConfirmation<T>(
  confirm: () => boolean,
  closeAll: () => Promise<T>,
): Promise<T | undefined> {
  return confirm() ? closeAll() : Promise.resolve(undefined);
}
