import { sanitizeDestination } from './destination.js';

type ActiveTabQuery = Pick<typeof browser.tabs, 'query'>;

export async function currentPageDestination(tabs: ActiveTabQuery): Promise<string> {
  const [tab] = await tabs.query({ active: true, currentWindow: true });
  if (typeof tab?.url !== 'string') {
    throw new Error('The active page address is not available.');
  }
  return sanitizeDestination(tab.url);
}
