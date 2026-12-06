import { describe, expect, it, vi } from 'vitest';
import {
  sessionSelection,
  updateSessionNameAvailability,
  updateSessionSelector,
} from '../src/ui-actions.js';

describe('session selection controls', () => {
  it('keeps new isolated sessions as the default and carries an optional label', () => {
    const selector = { value: '' } as HTMLSelectElement;
    const name = { value: 'AI Research' } as HTMLInputElement;
    expect(sessionSelection(selector, name)).toEqual({ sessionLabel: 'AI Research' });
  });

  it('targets an existing owned session without sending a new label', () => {
    const selector = { value: 'firefox-container-7' } as HTMLSelectElement;
    const name = { value: 'Ignored name' } as HTMLInputElement;
    expect(sessionSelection(selector, name)).toEqual({ cookieStoreId: 'firefox-container-7' });
  });

  it('disables and clears the new-session name while an existing session is selected', () => {
    const selector = { value: 'firefox-container-7' } as HTMLSelectElement;
    const name = { value: 'Unused label', disabled: false } as HTMLInputElement;
    updateSessionNameAvailability(selector, name);
    expect(name).toEqual({ value: '', disabled: true });

    selector.value = '';
    updateSessionNameAvailability(selector, name);
    expect(name.disabled).toBe(false);
  });

  it('renders user-supplied session names as text without parsing markup', () => {
    let markupAssignments = 0;
    vi.stubGlobal('document', {
      createElement: () => {
        const option = { value: '', textContent: '' };
        Object.defineProperty(option, 'innerHTML', {
          set: () => { markupAssignments += 1; },
        });
        return option;
      },
    });

    try {
      const children: Array<{ value: string; textContent: string }> = [];
      const selector = {
        value: '',
        disabled: false,
        replaceChildren: (...options: Array<{ value: string; textContent: string }>) => {
          children.splice(0, children.length, ...options);
        },
      } as unknown as HTMLSelectElement;
      const availability = { textContent: '' } as HTMLElement;
      const label = '<img src=x onerror=alert(1)>';

      updateSessionSelector(selector, availability, [{
        cookieStoreId: 'firefox-container-7',
        name: 'RabbitHole 1234567890abcdef',
        label,
        tabCount: 2,
      }]);

      expect(children[1]?.textContent).toBe(label + ' (2 tabs)');
      expect(markupAssignments).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
