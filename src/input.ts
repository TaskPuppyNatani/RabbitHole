import { DestinationError, sanitizeDestination } from './destination.js';

const bareHostPattern = /^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[/?#][^\s]*)?$/i;
const schemePattern = /^[a-z][a-z\d+.-]*:/i;

export function resolveInput(input: string): string {
  const value = input.trim();
  if (!value) {
    throw new DestinationError('Enter a URL or search query.');
  }

  if (bareHostPattern.test(value)) {
    return sanitizeDestination(`https://${value}`);
  }
  if (schemePattern.test(value) || value.startsWith('//')) {
    return sanitizeDestination(value);
  }

  return `https://duckduckgo.com/?q=${encodeURIComponent(value)}`;
}
