/// <reference types="node" />

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const popupCss = readFileSync(new URL('../extension/popup.css', import.meta.url), 'utf8');
const bodyRule = popupCss.match(/(?:^|})\s*body\s*\{([^}]*)\}/s)?.[1] ?? '';

function remValue(property: string): number {
  const declaration = bodyRule.match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([\\d.]+)rem\\s*(?:;|$)`));
  expect(declaration, `body must declare ${property} in rems`).not.toBeNull();
  return Number(declaration?.[1]);
}

describe('popup layout', () => {
  it('uses a viewport-independent width and nonzero minimum dimensions', () => {
    const width = remValue('inline-size');
    const minInlineSize = remValue('min-inline-size');
    const minBlockSize = remValue('min-block-size');

    expect(width).toBeGreaterThan(0);
    expect(minInlineSize).toBeGreaterThan(0);
    expect(minBlockSize).toBeGreaterThan(0);
    expect(width).toBeGreaterThanOrEqual(minInlineSize);
  });
});
