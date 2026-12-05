import { describe, expect, it, vi } from 'vitest';
import { currentPageDestination } from '../src/current-page.js';
import { DestinationError } from '../src/destination.js';
import { resolveInput } from '../src/input.js';
import { closeAllAfterConfirmation, pasteIntoInput } from '../src/ui-actions.js';

describe('resolveInput', () => {
  it('opens HTTP and HTTPS URLs and infers HTTPS for a bare website address', () => {
    expect(resolveInput('https://example.org/?utm_source=popup')).toBe('https://example.org/');
    expect(resolveInput('http://example.org/watch?v=42&t=10')).toBe('http://example.org/watch?v=42&t=10');
    expect(resolveInput('example.org/articles?q=curiosity#start')).toBe(
      'https://example.org/articles?q=curiosity#start',
    );
  });

  it('encodes a submitted search once as a DuckDuckGo query', () => {
    expect(resolveInput(' rabbits and foxes & owls ')).toBe(
      'https://duckduckgo.com/?q=rabbits%20and%20foxes%20%26%20owls',
    );
  });

  it.each(['file:///tmp/report', 'javascript:alert(1)', 'data:text/html,private'])(
    'rejects a URL with an unsupported scheme %s',
    input => expect(() => resolveInput(input)).toThrow(DestinationError),
  );

  it('rejects empty submissions without creating a search request', () => {
    expect(() => resolveInput('   ')).toThrow('Enter a URL or search query.');
  });
});

describe('currentPageDestination', () => {
  it('reads the active address and sanitizes it without changing that tab', async () => {
    const tabs = {
      query: vi.fn(async () => [{ id: 31, url: 'https://visited.example/post?utm_campaign=old&v=7#part' }]),
    };
    expect(await currentPageDestination(tabs as never)).toBe('https://visited.example/post?v=7#part');
    expect(tabs.query).toHaveBeenCalledWith({ active: true, currentWindow: true });
  });

  it('rejects browser pages and active tabs without an address', async () => {
    await expect(currentPageDestination({ query: vi.fn(async () => [{ url: 'about:config' }]) } as never))
      .rejects.toThrow(DestinationError);
    await expect(currentPageDestination({ query: vi.fn(async () => []) } as never))
      .rejects.toThrow('The active page address is not available.');
  });
});

describe('pasteIntoInput', () => {
  it('reads only when called, trims the pasted value, and focuses the field', async () => {
    const input = { value: '', focus: vi.fn() } as unknown as HTMLInputElement;
    const clipboard = { readText: vi.fn(async () => '  https://example.org/?v=3  ') };
    expect(await pasteIntoInput(input, clipboard)).toBe('');
    expect(clipboard.readText).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('https://example.org/?v=3');
    expect(input.focus).toHaveBeenCalledOnce();
  });

  it('reports an empty clipboard and a denied clipboard read', async () => {
    const input = { value: '', focus: vi.fn() } as unknown as HTMLInputElement;
    expect(await pasteIntoInput(input, { readText: async () => '  ' })).toBe('The clipboard is empty.');
    expect(await pasteIntoInput(input, { readText: async () => { throw new Error('denied'); } }))
      .toContain('could not read the clipboard');
  });
});

describe('closeAllAfterConfirmation', () => {
  it('requires confirmation before closing all sessions', async () => {
    const closeAll = vi.fn(async () => ({ closed: 2 }));
    expect(await closeAllAfterConfirmation(() => false, closeAll)).toBeUndefined();
    expect(closeAll).not.toHaveBeenCalled();
    expect(await closeAllAfterConfirmation(() => true, closeAll)).toEqual({ closed: 2 });
    expect(closeAll).toHaveBeenCalledOnce();
  });
});
