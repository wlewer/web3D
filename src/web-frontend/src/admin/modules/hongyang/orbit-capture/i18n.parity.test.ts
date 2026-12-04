import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, 'i18n.ts'), 'utf8');

function dictBlock(name: 'zh' | 'en'): string {
  const start = source.indexOf(`const ${name}: Dict`);
  const end = source.indexOf('\n};', start);
  return source.slice(start, end);
}

function keys(block: string): string[] {
  return [...block.matchAll(/'([^']+)':/g)].map((m) => m[1]);
}

const zh = keys(dictBlock('zh'));
const en = keys(dictBlock('en'));

describe('orbit capture i18n parity', () => {
  it('zh and en define the same keys', () => {
    expect([...en].sort()).toEqual([...zh].sort());
  });

  it('OrbitCapturePage t() keys are defined in the module dictionary', () => {
    const page = readFileSync(resolve(here, 'OrbitCapturePage.tsx'), 'utf8');
    const used = [...page.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1]);
    const known = new Set(zh);
    expect([...new Set(used)].filter((key) => !known.has(key))).toEqual([]);
  });
});
