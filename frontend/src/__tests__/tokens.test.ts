import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
const badgeSource = readFileSync(resolve(process.cwd(), 'src/components/ui/Badge.tsx'), 'utf8');

/** Returns the declaration body of the rule whose selector starts with `selector`. */
function blockOf(selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`index.css has no "${selector}" rule`);
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unterminated "${selector}" rule`);
}

/** `--name` -> raw declared value, for one theme block. */
function tokensIn(selector: string): Map<string, string> {
  const declarations = new Map<string, string>();
  for (const match of blockOf(selector).matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;]+);/g)) {
    declarations.set(match[1], match[2].trim());
  }
  return declarations;
}

const LIGHT = ':root, :root[data-theme="light"] {';
const DARK = ':root[data-theme="dark"] {';
const THEME = '@theme static {';

const light = tokensIn(LIGHT);
const dark = tokensIn(DARK);
const theme = tokensIn(THEME);

/** `@theme` holds the default/light literals; the `:root` block holds the rest. */
function defaultToken(name: string): string | undefined {
  return theme.get(name) ?? light.get(name);
}

/** Theme-switchable families — fonts and radii are intentionally theme-independent. */
const THEMED_PREFIXES = ['--color-', '--aegis-', '--shadow-', '--nooks-'];

function themedNames(tokens: Map<string, string>): string[] {
  return [...tokens.keys()].filter((name) => THEMED_PREFIXES.some((prefix) => name.startsWith(prefix))).sort();
}

function hex(value: string): [number, number, number] {
  const raw = value.trim().replace('#', '');
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`not a hex colour: ${value}`);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance([r, g, b]: [number, number, number]): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(hex(a)), luminance(hex(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** A status badge paints bg-<status>/10 over the surface, so that is the pair to measure. */
function overSurface(statusColor: string, surface: string, alpha = 0.1): string {
  const fg = hex(statusColor);
  const bg = hex(surface);
  const mixed = fg.map((c, i) => Math.round(alpha * c + (1 - alpha) * bg[i]));
  return `#${mixed.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

const SURFACES = { paper: '#FFFFFF', elevated: '#F1F5F9', canvas: '#F8FAFC' };

describe('Aegis design tokens — theme integrity', () => {
  it('lets the dark theme override only tokens that exist in the default theme', () => {
    // A token defined in the dark block but nowhere else is a typo: it would
    // silently do nothing, and the light theme would keep its inherited value.
    const defaults = new Set([...themedNames(theme), ...themedNames(light)]);
    const orphans = themedNames(dark).filter((name) => !defaults.has(name));
    expect(orphans).toEqual([]);
  });

  it('never writes a self-referential token bridge', () => {
    // `--color-x: var(--color-x)` is not a definition: it resolves to nothing
    // unless a later block redeclares the literal. Three production tokens were
    // lost exactly this way, so the design system must not contain the shape.
    const selfReferential = [
      ...theme.entries(),
      ...light.entries(),
      ...dark.entries(),
    ]
      .filter(([name, value]) => value.replace(/\s+/g, '') === `var(${name})`)
      .map(([name]) => name);
    expect(selfReferential).toEqual([]);
  });

  it('resolves every var() reference in @theme that points at another token', () => {
    // Values like `--color-safe: var(--aegis-safe-fg)` must lead somewhere real.
    const dangling = [...theme.entries()]
      .filter(([, value]) => value.startsWith('var(--'))
      .filter(([, value]) => {
        const target = value.match(/var\((--[A-Za-z0-9_-]+)\)/)?.[1];
        return target ? !defaultToken(target) : false;
      })
      .map(([name, value]) => `${name} -> ${value}`);
    expect(dangling).toEqual([]);
  });

  it('keeps the palette literals in @theme rather than a bridge', () => {
    for (const name of ['--color-canvas', '--color-paper', '--color-ink', '--color-forest', '--color-copper']) {
      expect(theme.get(name), `${name} should be a literal in @theme`).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
  });
});

describe('Aegis design tokens — contrast', () => {
  it('keeps light-theme status badges at AA (4.5:1) on every surface they appear on', () => {
    const statuses = ['safe', 'high', 'critical', 'medium', 'low', 'info'];
    const failures: string[] = [];
    for (const status of statuses) {
      const fg = light.get(`--aegis-${status}-fg`);
      expect(fg, `--aegis-${status}-fg`).toMatch(/^#[0-9A-Fa-f]{6}$/);
      for (const [surfaceName, surface] of Object.entries(SURFACES)) {
        const ratio = contrast(fg as string, overSurface(fg as string, surface));
        if (ratio < 4.5) failures.push(`${status} on ${surfaceName} = ${ratio.toFixed(2)}:1`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('keeps dark-theme status badges at AA (4.5:1)', () => {
    const statuses = ['safe', 'high', 'critical', 'medium', 'low', 'info'];
    const darkSurfaces = { paper: '#0E1422', elevated: '#141C30', canvas: '#080C14' };
    const failures: string[] = [];
    for (const status of statuses) {
      const fg = dark.get(`--aegis-${status}-fg`);
      expect(fg, `--aegis-${status}-fg`).toMatch(/^#[0-9A-Fa-f]{6}$/);
      for (const [surfaceName, surface] of Object.entries(darkSurfaces)) {
        const ratio = contrast(fg as string, overSurface(fg as string, surface));
        if (ratio < 4.5) failures.push(`${status} on ${surfaceName} = ${ratio.toFixed(2)}:1`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('keeps filled-button labels legible on their own fill', () => {
    const cases = [
      { label: 'primary hover (light)', fg: defaultToken('--aegis-primary-hover-fg'), bg: defaultToken('--color-forest') },
      { label: 'primary hover (dark)', fg: dark.get('--aegis-primary-hover-fg'), bg: dark.get('--color-forest') },
      { label: 'accent ink (light)', fg: defaultToken('--aegis-accent-ink'), bg: defaultToken('--color-accent') },
      { label: 'accent ink (dark)', fg: dark.get('--aegis-accent-ink'), bg: dark.get('--color-accent') },
    ];
    for (const { label, fg, bg } of cases) {
      expect(fg, label).toBeDefined();
      expect(bg, label).toBeDefined();
      expect(contrast(fg as string, bg as string), label).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps body and muted text at AA on canvas and paper', () => {
    for (const [name, resolve] of [
      ['light', defaultToken],
      ['dark', (token: string) => dark.get(token)],
    ] as const) {
      for (const surface of ['--color-paper', '--color-canvas'] as const) {
        for (const text of ['--color-ink', '--color-muted'] as const) {
          const ratio = contrast(resolve(text) as string, resolve(surface) as string);
          expect(ratio, `${name} ${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('keeps faint detail text at AA on the paper/canvas surfaces it is used on', () => {
    // `text-faint` is only used for the flow-drawer detail rows, which sit on paper.
    const expectations = [
      { label: 'light paper', fg: defaultToken('--color-faint'), bg: '#FFFFFF' },
      { label: 'light canvas', fg: defaultToken('--color-faint'), bg: '#F8FAFC' },
      { label: 'dark paper', fg: dark.get('--color-faint'), bg: '#0E1422' },
      { label: 'dark canvas', fg: dark.get('--color-faint'), bg: '#080C14' },
      { label: 'dark elevated', fg: dark.get('--color-faint'), bg: '#141C30' },
    ];
    for (const { label, fg, bg } of expectations) {
      expect(fg, label).toBeDefined();
      expect(contrast(fg as string, bg), label).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('Aegis design system — configuration', () => {
  it('declares the Plus Jakarta Sans and JetBrains Mono stacks', () => {
    expect(theme.get('--font-sans')).toContain('Plus Jakarta Sans');
    expect(theme.get('--font-mono')).toContain('JetBrains Mono');
    expect(light.get('--font-serif')).toBe('var(--font-sans)');
  });

  it('defines a badge variant for every severity the API can report', () => {
    const severities = ['critical', 'high', 'medium', 'low', 'informational'];
    for (const severity of severities) {
      expect(badgeSource, `severityConfig is missing "${severity}"`).toContain(`${severity}: {`);
    }
  });

  it('gives every HTTP method badge its own colour mapping', () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
      expect(badgeSource, `methodMap is missing ${method}`).toContain(`${method}: '`);
    }
  });
});
