#!/usr/bin/env node
/**
 * Design-token integrity guard.
 *
 * Fails the build when CSS reaches for a custom property that nothing defines.
 * A `var(--undefined)` on an inherited property is *not* an error the browser
 * complains about: the declaration becomes invalid at computed-value time and
 * `color` silently falls back to `inherit`. That is how `--aegis-primary-hover-fg`
 * and `--aegis-accent-ink` produced unreadable button labels while every build,
 * test and linter stayed green.
 *
 * A reference is acceptable when either:
 *   1. it is defined in a CSS file under src/, or
 *   2. it is set at runtime via an inline style object (`style={{ '--x': ... }}`), or
 *   3. it declares its own fallback: var(--x, something)
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(process.cwd(), 'src');
const SKIP_DIRS = new Set(['node_modules', 'dist', '__tests__', '.git']);
const SCAN_EXT = new Set(['.css', '.tsx', '.ts']);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (SCAN_EXT.has(full.slice(full.lastIndexOf('.')))) out.push(full);
  }
  return out;
}

const files = walk(ROOT);
const definitions = new Set();
const runtimeDefinitions = new Set();
const references = []; // { name, safe, file, line }

for (const file of files) {
  const raw = readFileSync(file, 'utf8');
  const rel = relative(process.cwd(), file).replace(/\\/g, '/');

  // Blank out comments so prose that mentions a token (for example a note about
  // `--color-x: var(--color-x)` bridges) is not mistaken for a real reference.
  const source = raw
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => (/^\s*\/\//.test(line) ? '' : line))
    .join('\n');

  // `--name:` as a declaration (CSS) or as an object key (inline style / JS).
  for (const match of source.matchAll(/(?:^|[\s{;,(])(--[A-Za-z0-9_-]+)\s*:/gm)) {
    definitions.add(match[1]);
  }
  // Keys inside inline style objects are runtime-defined.
  for (const match of source.matchAll(/['"](--[A-Za-z0-9_-]+)['"]\s*:/g)) {
    runtimeDefinitions.add(match[1]);
  }

  for (const match of source.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g)) {
    const hasFallback = Boolean(match[2]);
    references.push({
      name: match[1],
      hasFallback,
      file: rel,
      line: source.slice(0, match.index).split('\n').length,
    });
  }
}

const unresolved = references.filter(
  (ref) => !definitions.has(ref.name) && !runtimeDefinitions.has(ref.name) && !ref.hasFallback,
);

// Tailwind's own internals are emitted at build time, not present in source.
const tailwindInternal = unresolved.filter((ref) => ref.name.startsWith('--tw-'));
const failures = unresolved.filter((ref) => !ref.name.startsWith('--tw-'));

const uniqueRefs = new Set(references.map((r) => r.name));

if (failures.length > 0) {
  console.error(`\n✖ ${failures.length} undefined design token reference(s):\n`);
  for (const ref of failures) {
    console.error(`  ${ref.file}:${ref.line}  var(${ref.name})  — no "--${ref.name.slice(2)}:" declaration`);
  }
  console.error('\nDefine the token in src/index.css (light + dark blocks), set it inline at runtime,');
  console.error('or give the reference a fallback: var(--token, <fallback>).\n');
  process.exit(1);
}

console.log(
  `✓ design tokens OK — ${uniqueRefs.size} distinct var() references, ` +
    `${definitions.size} declarations, ${runtimeDefinitions.size} runtime-set` +
    (tailwindInternal.length ? `, ${tailwindInternal.length} Tailwind-internal reference(s) allowed` : '') +
    '.',
);
