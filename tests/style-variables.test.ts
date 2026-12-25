import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

function sources(path: string, extension: string) {
  const directory = join(import.meta.dirname, '..', path);
  return readdirSync(directory, { recursive: true })
    .filter((name) => name.endsWith(extension))
    .map((name) => readFileSync(join(directory, name), 'utf8'))
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

it('resolves stylesheet variables from CSS declarations or runtime assignments', () => {
  const css = sources('src/styles', '.css');
  const scripts = sources('src', '.ts');
  const defined = new Set<string>();
  for (const [, name] of css.matchAll(/(--[\w-]+)\s*:/g)) defined.add(name);
  for (const [, name] of scripts.matchAll(/\.setProperty\(\s*['"`](--[\w-]+)['"`]/g))
    defined.add(name);

  const missing = new Set<string>();
  for (const [, name] of css.matchAll(/var\(\s*(--[\w-]+)/g)) {
    if (!defined.has(name)) missing.add(name);
  }
  expect([...missing].sort()).toEqual([]);
});
