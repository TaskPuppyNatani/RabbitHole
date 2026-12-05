import { cpSync } from 'node:fs';

cpSync(new URL('../extension/', import.meta.url), new URL('../dist/', import.meta.url), {
  recursive: true,
});
