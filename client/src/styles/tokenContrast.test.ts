import { describe, it, expect } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Colour-contrast guard for the design tokens and every same-rule colour/background pair
 * (#2200, D-26). The jest CSS-module mock returns class names as keys, so the real values
 * are read from the source CSS on disk. Pure `fs` — no DOM.
 *
 * Mutations that must fail this file: dark `--color-bg-primary` -> slate-800 (card vs page
 * rows), light `--color-primary` -> blue-500 (5.17 rows), `--color-gantt-bar-not-started`
 * -> gray-400 in light or slate-400 in dark (gantt rows), `--color-gantt-bar-late-hatch` -> the
 * bar fill it sits on (hatch rows), `--color-gantt-bar-ghost-stroke` -> `--color-border` (ghost rows), dark `--color-budget-projected` -> rgba(...) (non-opaque check),
 * `.statusClosed` back to `--color-text-muted` (rule scan).
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..');
const tokensCss = fs.readFileSync(path.join(here, 'tokens.css'), 'utf8');

type Theme = 'light' | 'dark';

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function declarations(body: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const decl of body.split(';')) {
    const idx = decl.indexOf(':');
    if (idx === -1) continue;
    map.set(decl.slice(0, idx).trim(), decl.slice(idx + 1).trim());
  }
  return map;
}

function parseTokens(css: string): Record<Theme, Map<string, string>> {
  const clean = stripComments(css);
  const darkAt = clean.indexOf("[data-theme='dark']");
  if (darkAt < 0) throw new Error('tokens.css has no dark block');
  const lightText = clean.slice(0, darkAt);
  const darkText = clean.slice(darkAt);
  const light = new Map<string, string>();
  for (const m of lightText.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    light.set(m[1] ?? '', (m[2] ?? '').trim());
  }
  const dark = new Map(light);
  for (const m of darkText.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    dark.set(m[1] ?? '', (m[2] ?? '').trim());
  }
  return { light, dark };
}

const tokens = parseTokens(tokensCss);

/** Resolves var() chains to a 6-digit hex; throws for anything non-opaque. */
function resolve(theme: Theme, name: string, map = tokens): string {
  let current = name;
  for (let i = 0; i < 20; i++) {
    const value = map[theme].get(current);
    if (value === undefined) throw new Error(`Token ${current} is not defined (${theme})`);
    const ref = /^var\((--[\w-]+)\)$/.exec(value);
    if (ref) {
      current = ref[1] ?? '';
      continue;
    }
    if (/^#[0-9a-fA-F]{6}$/.test(value)) return value.toLowerCase();
    throw new Error(`Token ${name} resolves to non-opaque or non-hex value "${value}" (${theme})`);
  }
  throw new Error(`Token ${name} has a var() cycle (${theme})`);
}

function resolveOrNull(theme: Theme, name: string): string | null {
  try {
    return resolve(theme, name);
  } catch {
    return null;
  }
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

function ratio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function tokenRatio(theme: Theme, fg: string, bg: string, map = tokens): number {
  return ratio(resolve(theme, fg, map), resolve(theme, bg, map));
}

const BARS = [
  '--color-gantt-bar-not-started',
  '--color-gantt-bar-in-progress',
  '--color-gantt-bar-completed',
  '--color-gantt-bar-blocked',
];
const SURFACES = [
  '--color-bg-page',
  '--color-bg-primary',
  '--color-bg-secondary',
  '--color-bg-tertiary',
];

/** Fills a late bar's hatch stripe is drawn over. */
const LATE_FILLS = [
  '--color-gantt-bar-not-started',
  '--color-gantt-bar-in-progress',
  '--color-gantt-bar-blocked',
];

type Row = [theme: Theme | 'both', fg: string, bg: string, min: number];

const rows: Row[] = [
  // Cards must stand out from the page behind them (expected 1.26)
  ['dark', '--color-bg-primary', '--color-bg-page', 1.25],
  ['dark', '--color-border-strong', '--color-bg-primary', 3], // 3.07
  ['dark', '--color-border-strong', '--color-bg-page', 3], // 3.87
  ['dark', '--color-text-muted', '--color-bg-primary', 4.5], // 5.71
  ['dark', '--color-text-muted', '--color-bg-secondary', 4.5], // 4.89
  ['dark', '--color-text-muted', '--color-bg-hover', 4.5], // 4.89
  ['dark', '--color-text-secondary', '--color-bg-tertiary', 4.5], // 6.97
  ['both', '--color-nav-active-text', '--color-nav-active-bg', 4.5], // 5.17
  // Schedule Gantt (#2247): every bar fill, the critical border, the late hatch, the planned
  // ghost, the reschedule preview outline and the late outline, in both themes (3:1 non-text)
  ...BARS.flatMap((bar): Row[] => [
    ['both', bar, '--color-gantt-row-even', 3],
    ['both', bar, '--color-gantt-row-odd', 3],
  ]),
  ['both', '--color-gantt-bar-critical-border', '--color-gantt-row-even', 3],
  ['both', '--color-gantt-bar-critical-border', '--color-gantt-row-odd', 3],
  ['dark', '--color-gantt-arrow-default', '--color-bg-primary', 3], // 5.71
  ['both', '--color-gantt-arrow-critical', '--color-bg-primary', 3], // 8.67 dark
  ...LATE_FILLS.map((fill): Row => ['both', '--color-gantt-bar-late-hatch', fill, 3]),
  ...[
    '--color-gantt-bar-ghost-stroke',
    '--color-gantt-bar-preview-stroke',
    '--color-danger',
  ].flatMap((stroke): Row[] => [
    ['both', stroke, '--color-gantt-row-even', 3],
    ['both', stroke, '--color-gantt-row-odd', 3],
  ]),
  ['dark', '--color-budget-projected', '--color-budget-track', 3], // 5.74
  ['dark', '--color-primary-text', '--color-primary', 4.5], // 6.98
  ['dark', '--color-primary-text', '--color-primary-hover', 4.5], // 9.84
  ['dark', '--color-primary-text', '--color-primary-active', 4.5], // 4.82
  ['dark', '--color-primary', '--color-bg-hover', 3], // 4.94 pagination hover border
  ['dark', '--color-primary', '--color-bg-page', 4.5], // 7.24 link on page
  ['dark', '--color-primary', '--color-bg-primary', 4.5], // 5.75 link on card
  ['dark', '--color-primary', '--color-bg-secondary', 4.5], // 4.94 link on secondary surface
  ['light', '--color-primary-text', '--color-primary', 4.5], // 5.17
  ['light', '--color-primary-text', '--color-primary-hover', 4.5], // 6.70
  ['light', '--color-primary-text', '--color-primary-active', 4.5], // 8.72
  ['light', '--color-primary', '--color-bg-primary', 4.5], // 5.17
  ['light', '--color-primary', '--color-bg-secondary', 4.5], // 4.95
  ['light', '--color-primary', '--color-bg-tertiary', 4.5], // 4.70
  ['light', '--color-primary-badge-text', '--color-primary-bg', 4.5], // 7.15
  ['light', '--color-primary-badge-text', '--color-primary-bg-hover', 4.5], // 6.14
  ['light', '--color-border-focus', '--color-bg-primary', 3], // 5.17
  ['light', '--color-primary', '--color-bg-hover', 3], // 4.95
  // Follow-up pairs (success / danger / placeholder / role / calendar today header)
  ['light', '--color-success-text', '--color-success', 4.5], // 5.48
  ['dark', '--color-success-text', '--color-success', 4.5], // 9.23
  ['light', '--color-success', '--color-success-badge-bg', 4.5], // 4.84
  ['light', '--color-danger', '--color-danger-bg', 4.5], // 5.91
  ['dark', '--color-danger', '--color-bg-primary', 4.5], // 5.29
  ['both', '--color-text-placeholder', '--color-bg-primary', 4.5], // 5.77 / 5.71
  // Breadcrumbs row (#2202) sits on the page background: trail links, Back link, separators
  ['both', '--color-text-muted', '--color-bg-page', 4.5], // 5.52 / 7.18
  ['both', '--color-text-secondary', '--color-bg-page', 4.5], // 9.86 / 12.39
  ['light', '--color-text-muted', '--color-bg-primary', 4.5], // 5.77
  // Page status lines (#2203, e.g. the new-invoice extraction note) use secondary text on cards
  ['both', '--color-text-secondary', '--color-bg-primary', 4.5],
  // Cross-rule: calendar week view "today" header (WeekGrid .dayName on .headerCellToday)
  ['light', '--color-text-muted', '--color-primary-bg', 4.5], // 4.73
  ['dark', '--color-role-member-text', '--color-role-member-bg', 4.5], // 8.40
  // Top bar and user menu (#2206): focus ring on the menu item hover wash and on the page
  ['dark', '--color-border-focus', '--color-bg-primary', 3], // 5.75
  ['both', '--color-border-focus', '--color-bg-secondary', 3], // item focus: ring on bg-secondary
  // Selected theme/language option border on its fill (light fill is opaque; dark is composited below)
  ['light', '--color-primary', '--color-primary-bg', 3], // 4.24
  // Avatar text on the avatar fill (light fill is opaque; dark is composited below)
  ['light', '--color-primary-badge-text', '--color-primary-bg', 4.5], // 7.15
  // Role line in the menu header and the muted labels on the secondary surface
  ['both', '--color-text-muted', '--color-bg-secondary', 4.5],
  ...SURFACES.map((bg): Row => ['both', '--color-text-primary', bg, 4.5]),
  // Phone and tablet shell (#2207): bottom bar and More sheet
  ['dark', '--color-primary', '--color-bg-primary', 4.5], // active slot label on the bar
  ['both', '--color-text-primary', '--color-bg-hover', 4.5], // slot / row hover wash
  ['both', '--color-danger-text', '--color-danger', 4.5], // Home attention badge
  // .attentionAmber (#2230): the badge fill is a translucent wash, so measure on the row surfaces
  ['both', '--color-warning-badge-text', '--color-bg-secondary', 4.5],
  ['both', '--color-warning-badge-text', '--color-bg-primary', 4.5],
  ['both', '--color-text-secondary', '--color-bg-tertiary', 4.5], // inactive slot label while pressed
  // Accessibility pass (#2261): focus indicator, control borders and sidebar ring, 3:1 non-text
  ...[
    '--color-bg-page',
    '--color-bg-primary',
    '--color-bg-secondary',
    '--color-bg-tertiary',
    '--color-bg-hover',
  ].flatMap((bg): Row[] => [
    ['both', '--color-border-focus', bg, 3],
    ['both', '--color-border-control', bg, 3],
  ]),
  ['both', '--color-danger', '--color-bg-primary', 3],
  ['both', '--color-danger', '--color-bg-secondary', 3],
  ['both', '--color-sidebar-focus-ring', '--color-sidebar-bg', 3],
];

const expanded = rows.flatMap(([theme, fg, bg, min]) =>
  (theme === 'both' ? (['light', 'dark'] as const) : [theme]).map(
    (t) => [t, fg, bg, min] as [Theme, string, string, number],
  ),
);

/**
 * Settings > Integrations (#2217, UX section 8): card text on the secondary surface (names,
 * purposes, facts, env names), muted hints, and the primary-coloured links on the page surface.
 * The same pairs sit in `rows` for other stories; they are named here so this page keeps its
 * own guard if those rows change.
 */
const integrationsRows: Row[] = [
  ['both', '--color-text-primary', '--color-bg-secondary', 4.5],
  ['both', '--color-text-muted', '--color-bg-secondary', 4.5],
  ['both', '--color-primary', '--color-bg-primary', 4.5],
];

describe('Integrations page token contrast (#2217)', () => {
  const pairs = integrationsRows.flatMap(([theme, fg, bg, min]) =>
    (theme === 'both' ? (['light', 'dark'] as const) : [theme]).map(
      (t) => [t, fg, bg, min] as [Theme, string, string, number],
    ),
  );

  it.each(pairs)('%s: %s on %s is at least %s:1', (theme, fg, bg, min) => {
    expect(tokenRatio(theme, fg, bg)).toBeGreaterThanOrEqual(min);
  });
});

describe('design token contrast (D-26)', () => {
  it.each(expanded)('%s: %s on %s is at least %s:1', (theme, fg, bg, min) => {
    expect(tokenRatio(theme, fg, bg)).toBeGreaterThanOrEqual(min);
  });

  it.each(['--color-bg-primary', '--color-bg-page'])(
    'dark: muted text on the translucent today-header tint over %s is at least 4.5:1',
    (base) => {
      // --color-primary-bg is rgba in dark; composite it over the surface it sits on
      // (4.73 on a card, 6.01 on the page).
      const tint = tokens.dark.get('--color-primary-bg') ?? '';
      const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(tint);
      expect(m).not.toBeNull();
      const alpha = Number(m?.[4]);
      const under = resolve('dark', base);
      const mix = [1, 2, 3].map((i) => {
        const top = Number(m?.[i]);
        const bottom = parseInt(under.slice(1 + (i - 1) * 2, 3 + (i - 1) * 2), 16);
        return Math.round(top * alpha + bottom * (1 - alpha))
          .toString(16)
          .padStart(2, '0');
      });
      expect(
        ratio(resolve('dark', '--color-text-muted'), `#${mix.join('')}`),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('rejects a non-opaque token in a measured pair', () => {
    const mutated = parseTokens(tokensCss);
    mutated.dark.set('--color-budget-projected', 'rgba(147, 197, 253, 0.5)');
    expect(() =>
      tokenRatio('dark', '--color-budget-projected', '--color-budget-track', mutated),
    ).toThrow(/non-opaque/);
  });

  it('rejects an undefined token and a var() cycle', () => {
    const mutated = parseTokens(tokensCss);
    mutated.light.set('--a', 'var(--b)');
    mutated.light.set('--b', 'var(--a)');
    expect(() => resolve('light', '--a', mutated)).toThrow(/cycle/);
    expect(() => resolve('light', '--does-not-exist', mutated)).toThrow(/not defined/);
    expect(resolveOrNull('light', '--does-not-exist')).toBeNull();
  });

  it('light page background equals the light secondary background; dark does not', () => {
    expect(resolve('light', '--color-bg-page')).toBe(resolve('light', '--color-bg-secondary'));
    expect(resolve('dark', '--color-bg-page')).not.toBe(resolve('dark', '--color-bg-secondary'));
  });

  it('defines the navigation active tokens once, shared by both themes', () => {
    const darkBlock = tokensCss.slice(tokensCss.indexOf("[data-theme='dark']"));
    expect(darkBlock).not.toMatch(/--color-nav-active-(bg|text)\s*:/);
  });

  it('computes the WCAG ratio correctly (black on white is 21:1)', () => {
    expect(ratio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(ratio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
  });
});

/** Composites a translucent token over an opaque base token and returns the resulting hex. */
function compositeOver(theme: Theme, translucent: string, base: string): string {
  const raw = tokens[theme].get(translucent) ?? '';
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(raw);
  if (!m) throw new Error(`${translucent} is not an rgba() token (${theme}): "${raw}"`);
  const alpha = Number(m[4]);
  const under = resolve(theme, base);
  const mix = [1, 2, 3].map((i) => {
    const top = Number(m[i]);
    const bottom = parseInt(under.slice(1 + (i - 1) * 2, 3 + (i - 1) * 2), 16);
    return Math.round(top * alpha + bottom * (1 - alpha))
      .toString(16)
      .padStart(2, '0');
  });
  return `#${mix.join('')}`;
}

describe('top bar and user menu composites (#2206)', () => {
  // Dark --color-primary-bg(-hover) are translucent: measure on the surface the menu paints on.
  it.each([
    ['--color-primary-bg', '--color-bg-primary'],
    ['--color-primary-bg', '--color-bg-page'],
    ['--color-primary-bg-hover', '--color-bg-primary'],
    ['--color-primary-bg-hover', '--color-bg-page'],
  ])('dark: avatar / selected-option text on %s over %s is at least 4.5:1', (fill, base) => {
    const bg = compositeOver('dark', fill, base);
    expect(ratio(resolve('dark', '--color-primary-badge-text'), bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('dark: the avatar text on the card surface measures 6.72:1 (documented figure)', () => {
    const bg = compositeOver('dark', '--color-primary-bg', '--color-bg-primary');
    expect(ratio(resolve('dark', '--color-primary-badge-text'), bg)).toBeCloseTo(6.72, 1);
  });

  it('dark: the selected-option / avatar border (--color-primary) on its composited fill is at least 3:1', () => {
    const bg = compositeOver('dark', '--color-primary-bg', '--color-bg-primary');
    const value = ratio(resolve('dark', '--color-primary'), bg);
    expect(value).toBeGreaterThanOrEqual(3);
    expect(value).toBeCloseTo(4.77, 1);
  });

  it('dark: the current More sheet row text (badge text on the composited primary wash over the sheet) is at least 4.5:1', () => {
    const bg = compositeOver('dark', '--color-primary-bg', '--color-bg-primary');
    expect(ratio(resolve('dark', '--color-primary-badge-text'), bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('compositeOver rejects a token that is not translucent', () => {
    expect(() => compositeOver('light', '--color-primary-bg', '--color-bg-primary')).toThrow(
      /not an rgba/,
    );
  });
});

describe('object list row states (#2234)', () => {
  it('light: primary text on the selected row wash (--color-primary-bg) is at least 4.5:1', () => {
    expect(
      tokenRatio('light', '--color-text-primary', '--color-primary-bg'),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['--color-bg-primary', '--color-bg-page'])(
    'dark: primary text on the selected row wash composited over %s is at least 4.5:1',
    (base) => {
      const bg = compositeOver('dark', '--color-primary-bg', base);
      expect(ratio(resolve('dark', '--color-text-primary'), bg)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(['light', 'dark'] as const)(
    '%s: muted text on the hovered row (--color-bg-secondary) is at least 4.5:1',
    (theme) => {
      expect(
        tokenRatio(theme, '--color-text-muted', '--color-bg-secondary'),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );
});

// ── Removed tokens ───────────────────────────────────────────────────────────

function listCssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listCssFiles(full));
    else if (entry.name.endsWith('.css')) out.push(full);
  }
  return out;
}

const cssFiles = listCssFiles(srcDir);

describe('removed tokens', () => {
  it('tokens.css no longer defines --color-sidebar-active', () => {
    expect(tokensCss).not.toContain('--color-sidebar-active');
  });

  it.each([
    '--color-sidebar-active',
    '--color-slate-800',
    '--color-slate-700',
    '--color-slate-250',
    '--color-focus-ring',
    '--color-focus-ring-subtle',
    '--color-focus-ring-danger',
    '--color-focus-ring-primary-alt',
    '--shadow-focus-primary-alt',
  ])('no CSS file references %s', (token) => {
    const offenders = cssFiles
      .filter((file) => new RegExp(`${token}(?![\\w-])`).test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(srcDir, file));
    expect(offenders).toEqual([]);
  });

  it.each([
    '--color-focus-ring',
    '--color-focus-ring-subtle',
    '--color-focus-ring-danger',
    '--color-focus-ring-primary-alt',
    '--shadow-focus-primary-alt',
  ])('tokens.css does not define %s', (token) => {
    expect(tokensCss).not.toMatch(new RegExp(`${token}\\s*:`));
  });

  it('scans a meaningful number of CSS files', () => {
    expect(cssFiles.length).toBeGreaterThan(50);
  });
});

// ── Rule pins ────────────────────────────────────────────────────────────────

interface CssRule {
  selectors: string[];
  decls: Map<string, string>;
}

/** Flat list of style rules; descends into @media/@supports, skips @keyframes/@font-face. */
function parseRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const walk = (text: string) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open === -1) break;
      const prelude = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === '{') depth++;
        else if (text[j] === '}') depth--;
        j++;
      }
      const body = text.slice(open + 1, j - 1);
      if (prelude.startsWith('@')) {
        if (/^@(media|supports|layer)/.test(prelude)) walk(body);
      } else {
        rules.push({
          selectors: prelude.split(',').map((s) => s.trim()),
          decls: declarations(body),
        });
      }
      i = j;
    }
  };
  walk(stripComments(css));
  return rules;
}

function readCss(...segments: string[]): CssRule[] {
  return parseRules(fs.readFileSync(path.join(srcDir, ...segments), 'utf8'));
}

function ruleFor(rules: CssRule[], selector: string): Map<string, string> {
  const found = rules.find((r) => r.selectors.includes(selector));
  if (!found) throw new Error(`No rule for ${selector}`);
  return found.decls;
}

describe('colour rule pins', () => {
  const sidebar = readCss('components', 'Sidebar', 'Sidebar.module.css');

  it('Sidebar .active uses the shared active-item tokens and weight 600', () => {
    const decls = ruleFor(sidebar, '.active');
    expect(decls.get('background-color') ?? decls.get('background')).toBe(
      'var(--color-nav-active-bg)',
    );
    expect(decls.get('color')).toBe('var(--color-nav-active-text)');
    expect(decls.get('font-weight')).toBe('var(--font-weight-semibold)');
  });

  it('Sidebar .navLink.active:hover keeps the active background (no hover wash on the current item)', () => {
    const decls = ruleFor(sidebar, '.navLink.active:hover');
    expect(decls.get('background-color') ?? decls.get('background')).toBe(
      'var(--color-nav-active-bg)',
    );
  });

  it('Sidebar no longer styles .logoutButton.active (Settings is an ordinary .navLink)', () => {
    expect(() => ruleFor(sidebar, '.logoutButton.active')).toThrow(/No rule for/);
  });

  it.each([
    ['components/AppShell/AppShell.module.css', '.pageContent'],
    ['styles/index.css', 'body'],
    ['components/AuthGuard/AuthGuard.module.css', '.loading'],
    ['pages/shared/AuthPage.module.css', '.container'],
  ])('%s %s paints the page background token', (file, selector) => {
    const decls = ruleFor(readCss(...file.split('/')), selector);
    expect(decls.get('background-color') ?? decls.get('background')).toBe('var(--color-bg-page)');
  });

  it('print.css resets --color-bg-page to a light page', () => {
    const printCss = fs.readFileSync(path.join(srcDir, 'styles', 'print.css'), 'utf8');
    expect(stripComments(printCss)).toMatch(/--color-bg-page\s*:\s*#[0-9a-fA-F]{6}/);
  });

  it('pagination hover has a fill and a primary border, not only a fill', () => {
    const decls = ruleFor(
      readCss('components', 'DataTable', 'DataTable.module.css'),
      '.paginationButton:hover:not(:disabled)',
    );
    expect(decls.get('background-color') ?? decls.get('background')).toBe('var(--color-bg-hover)');
    expect(decls.get('border-color')).toBe('var(--color-primary)');
  });
});

describe('top bar and user menu rule pins (#2206)', () => {
  const appShell = readCss('components', 'AppShell', 'AppShell.module.css');
  const overflow = readCss('components', 'OverflowMenu', 'OverflowMenu.module.css');
  const sidebarCss = fs.readFileSync(
    path.join(srcDir, 'components', 'Sidebar', 'Sidebar.module.css'),
    'utf8',
  );
  const sidebarRules = parseRules(sidebarCss);
  const topBar = readCss('components', 'TopBar', 'TopBar.module.css');

  const bottomBar = readCss('components', 'BottomBar', 'BottomBar.module.css');
  const moreSheet = readCss('components', 'MoreSheet', 'MoreSheet.module.css');
  const sheet = readCss('components', 'Modal', 'Sheet.module.css');

  it('no shell rule paints a primary-coloured background (the shell has no primary button)', () => {
    for (const rules of [appShell, bottomBar, moreSheet, sheet, topBar]) {
      for (const rule of rules) {
        const bg = rule.decls.get('background-color') ?? rule.decls.get('background');
        expect(`${rule.selectors.join(',')}: ${bg ?? ''}`).not.toMatch(/var\(--color-primary\)/);
      }
    }
  });

  it('AppShell no longer styles the retired floating menu button or overlay', () => {
    for (const selector of ['.menuFab', '.menuFab:hover', '.overlay']) {
      expect(() => ruleFor(appShell, selector)).toThrow(/No rule for/);
    }
    expect(
      stripComments(
        fs.readFileSync(path.join(srcDir, 'components/AppShell/AppShell.module.css'), 'utf8'),
      ),
    ).not.toMatch(/menuFab|overlay/);
  });

  it('OverflowMenu items focus with the focus-border token and inset ring, not the old ring token', () => {
    const decls = ruleFor(overflow, '.item:focus-visible');
    expect(decls.get('box-shadow')).toContain('var(--color-border-focus)');
    expect(decls.get('box-shadow')).not.toContain('--color-focus-ring');
    expect(decls.get('outline')).toBe('none');
  });

  it('Sidebar styles none of the retired drawer and footer controls', () => {
    for (const selector of [
      '.footerLegacy',
      '.logoutButton',
      '.projectInfo',
      '.githubLink',
      '.menuFab',
      ".sidebar[data-open='true']",
      '.sidebar.open',
    ]) {
      expect(sidebarRules.some((r) => r.selectors.includes(selector))).toBe(false);
    }
    expect(stripComments(sidebarCss)).not.toMatch(/footerLegacy|logoutButton|data-open/);
  });

  it('Sidebar has no off-canvas drawer media block and is sticky at every width', () => {
    expect(stripComments(sidebarCss)).not.toMatch(/max-width:\s*1023px/);
    expect(stripComments(sidebarCss)).not.toMatch(/translateX/);
    const decls = ruleFor(sidebarRules, '.sidebar');
    expect(decls.get('position')).toBe('sticky');
    expect(decls.get('top')).toBe('0');
  });

  it('the ThemeToggle component and its stylesheet are gone', () => {
    expect(fs.existsSync(path.join(srcDir, 'components', 'ThemeToggle'))).toBe(false);
  });

  it('the shell breakpoints are 1023 / 1024 px (no 1024 / 1025 pair left to leave a gap)', () => {
    for (const file of [
      'components/AppShell/AppShell.module.css',
      'components/Sidebar/Sidebar.module.css',
      'components/Breadcrumbs/Breadcrumbs.module.css',
      'components/TopBar/TopBar.module.css',
      'components/BottomBar/BottomBar.module.css',
    ]) {
      const css = stripComments(fs.readFileSync(path.join(srcDir, file), 'utf8'));
      expect(css).not.toMatch(/max-width:\s*1024px/);
      expect(css).not.toMatch(/min-width:\s*1025px/);
    }
  });

  it('the top bar is a flex row at every width and hidden in print', () => {
    const all = topBar.filter((r) => r.selectors.includes('.topBar'));
    expect(all.map((r) => r.decls.get('display')).filter(Boolean)).toEqual(['flex', 'none']);
    const css = fs.readFileSync(
      path.join(srcDir, 'components', 'TopBar', 'TopBar.module.css'),
      'utf8',
    );
    expect(css).not.toMatch(/min-width:\s*1024px/);
    expect(css).toMatch(/@media\s+print\s*\{\s*\.topBar\s*\{\s*display:\s*none;/);
  });

  it('the compact top bar pads for the top safe-area inset without growing past --topbar-height', () => {
    const decls = ruleFor(topBar, '.compact');
    expect(decls.get('padding-top')).toBe('env(safe-area-inset-top)');
    expect(decls.has('min-height')).toBe(false);
    expect(decls.has('height')).toBe(false);
    expect(ruleFor(appShell, '.compact').get('--topbar-height')).toBe(
      'calc(var(--spacing-12) + var(--spacing-2) + env(safe-area-inset-top, 0rem))',
    );
  });

  it('the top bar sticks to the viewport above page dropdowns and defines its height token', () => {
    const decls = ruleFor(topBar, '.topBar');
    expect(decls.get('position')).toBe('sticky');
    expect(decls.get('top')).toBe('0');
    expect(decls.get('z-index')).toBe('calc(var(--z-dropdown) + 1)');
    // Exactly the token height: a min-height plus padding made the bar ~61px instead of 56px.
    // Mutation: restoring `min-height` (or the vertical padding) must fail here.
    expect(decls.get('height')).toBe('var(--topbar-height)');
    expect(decls.has('min-height')).toBe(false);
    expect(decls.get('padding-block')).toBe('0');
    expect(decls.get('box-sizing')).toBe('border-box');
    expect(ruleFor(appShell, '.appShell').get('--topbar-height')).toBe(
      'calc(var(--spacing-12) + var(--spacing-2))',
    );
  });

  it.each(['.search', '.newButton'])(
    '%s is a fixed 40px control with no vertical padding',
    (sel) => {
      const decls = ruleFor(topBar, sel);
      expect(decls.get('height')).toBe('var(--spacing-10)');
      expect(decls.get('padding-block')).toBe('0');
      expect(decls.has('min-height')).toBe(false);
    },
  );

  it('the column that holds the bar does not scroll, so the bar can stick', () => {
    const column = ruleFor(appShell, '.shellColumn');
    expect(column.get('display')).toBe('flex');
    expect(column.get('flex-direction')).toBe('column');
    expect(column.get('overflow')).toBeUndefined();
    expect(column.get('overflow-y')).toBeUndefined();
  });

  it('OverflowMenu danger items focus with an inset danger ring', () => {
    const decls = ruleFor(overflow, '.itemDanger:focus-visible');
    expect(decls.get('box-shadow')).toBe('inset 0 0 0 2px var(--color-danger)');
    expect(decls.get('outline')).toBe('none');
  });

  it('the top bar buttons turn their transition off for reduced motion', () => {
    const css = fs.readFileSync(
      path.join(srcDir, 'components', 'TopBar', 'TopBar.module.css'),
      'utf8',
    );
    const block = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([^@]*?\})\s*\}/.exec(css);
    expect(block).not.toBeNull();
    const rules = parseRules(block?.[0] ?? '');
    const rule = rules.find((r) => r.selectors.includes('.search'));
    expect(rule?.selectors).toEqual(['.search', '.newButton']);
    expect(rule?.decls.get('transition')).toBe('none');
  });

  it('the attention bell turns its transition off for reduced motion (#2231)', () => {
    const css = fs.readFileSync(
      path.join(srcDir, 'components', 'TopBar', 'AttentionBell.module.css'),
      'utf8',
    );
    const block = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([^@]*?\})\s*\}/.exec(css);
    expect(block).not.toBeNull();
    const rule = parseRules(block?.[0] ?? '').find((r) => r.selectors.includes('.bell'));
    expect(rule?.selectors).toEqual(['.bell']);
    expect(rule?.decls.get('transition')).toBe('none');
  });

  it('the compact title and search icon turn their transition off for reduced motion', () => {
    const css = fs.readFileSync(
      path.join(srcDir, 'components', 'TopBar', 'TopBar.module.css'),
      'utf8',
    );
    const blocks = [
      ...css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([^@]*?\})\s*\}/g),
    ];
    const rules = blocks.flatMap((b) => parseRules(b[0]));
    const rule = rules.find((r) => r.selectors.includes('.title'));
    expect(rule?.selectors).toEqual(['.title', '.searchIcon']);
    expect(rule?.decls.get('transition')).toBe('none');
  });

  it('the Timeline page is one dynamic-viewport height minus the top bar and the bottom bar, at every width', () => {
    const css = fs.readFileSync(
      path.join(srcDir, 'pages', 'TimelinePage', 'TimelinePage.module.css'),
      'utf8',
    );
    const page = parseRules(css).filter((r) => r.selectors.includes('.page'));
    expect(page[0]?.decls.get('height')).toBe(
      'calc(100dvh - var(--topbar-height) - var(--shell-bottom-height))',
    );
    expect(stripComments(css)).not.toMatch(/-\s*60px/);
    expect(stripComments(css)).not.toMatch(/100vh/);
    expect(stripComments(css)).not.toMatch(/min-width:\s*1024px/);
  });

  it.each([
    ['pages/TimelinePage/TimelinePage.module.css', '.page'],
    ['pages/AutoItemizePage/AutoItemizePage.module.css', '.pageContainer'],
    ['pages/PaperlessInvoiceReviewPage/PaperlessInvoiceReviewPage.module.css', '.pageContainer'],
    ['components/photos/SpotViewer.module.css', '.viewer'],
    ['components/photos/SpotViewer.module.css', '.image'],
    ['pages/PhotoSpotViewerPage/PhotoSpotViewerPage.module.css', '.root'],
  ])('%s %s subtracts the top bar and the bottom bar from the viewport', (file, selector) => {
    const css = fs.readFileSync(path.join(srcDir, file), 'utf8');
    const rules = parseRules(css).filter((r) => r.selectors.includes(selector));
    const subtracts = rules.some((r) =>
      [...r.decls.values()].some(
        (v) =>
          /100dvh/.test(v) &&
          /var\(--topbar-height\)/.test(v) &&
          /var\(--shell-bottom-height\)/.test(v),
      ),
    );
    expect(subtracts).toBe(true);
    // The old 1024 px override is gone: one rule at every width
    expect(rules.every((r) => ![...r.decls.values()].some((v) => /100vh/.test(v)))).toBe(true);
  });

  it('the desktop SpotViewer layout keeps the same two subtractions', () => {
    const rules = readCss('components', 'photos', 'SpotViewer.module.css').filter((r) =>
      r.selectors.includes('.viewer'),
    );
    const heights = rules.flatMap((r) => [r.decls.get('height'), r.decls.get('min-height')]);
    expect(heights.filter(Boolean)).toEqual(
      Array(heights.filter(Boolean).length).fill(
        'calc(100dvh - var(--topbar-height) - var(--shell-bottom-height))',
      ),
    );
  });

  it('Toast lifts above the bottom bar on desktop and phone placements', () => {
    const css = stripComments(
      fs.readFileSync(path.join(srcDir, 'components', 'Toast', 'Toast.module.css'), 'utf8'),
    );
    // Each placement lifts by the bottom bar and by the sticky action bar (0rem fallback).
    expect(
      css.match(
        /bottom:\s*calc\(\s*var\(--spacing-(?:4|6)\) \+ var\(--shell-bottom-height\) \+ var\(--sticky-action-bar-height, 0rem\)\s*\);/g,
      ),
    ).toHaveLength(2);
  });
});

describe('phone and tablet shell rule pins (#2207)', () => {
  const bottomBar = readCss('components', 'BottomBar', 'BottomBar.module.css');
  const indexCss = stripComments(fs.readFileSync(path.join(srcDir, 'styles', 'index.css'), 'utf8'));
  const indexRules = parseRules(indexCss);

  it('the bar content row is exactly 64px: a height, never a min-height', () => {
    const decls = ruleFor(bottomBar, '.list');
    expect(decls.get('height')).toBe('var(--spacing-16)');
    expect(decls.has('min-height')).toBe(false);
  });

  it('the current slot is marked by a 3px top bar as well as colour (not colour alone)', () => {
    const decls = ruleFor(bottomBar, '.slotActive');
    expect(decls.get('box-shadow')).toBe('inset 0 3px 0 var(--color-primary)');
    expect(decls.get('color')).toBe('var(--color-primary)');
    expect(decls.get('font-weight')).toBe('var(--font-weight-semibold)');
  });

  it('keyboard focus on the current slot keeps the top bar and adds the focus ring', () => {
    const decls = ruleFor(bottomBar, '.slotActive:focus-visible');
    expect(decls.get('box-shadow')).toContain('inset 0 3px 0 var(--color-primary)');
    expect(decls.get('box-shadow')).toContain('var(--color-border-focus)');
  });

  it('slot labels never truncate: nowrap, no ellipsis, no clipping (German labels must fit)', () => {
    const decls = ruleFor(bottomBar, '.label');
    expect(decls.get('white-space')).toBe('nowrap');
    expect(decls.has('text-overflow')).toBe(false);
    expect(decls.get('overflow')).toBe('visible');
  });

  it('the bar sits above page dropdowns, under the sheet, and respects the bottom inset', () => {
    const decls = ruleFor(bottomBar, '.bar');
    expect(decls.get('position')).toBe('fixed');
    expect(decls.get('z-index')).toBe('calc(var(--z-dropdown) + 1)');
    expect(decls.get('padding-bottom')).toBe('env(safe-area-inset-bottom)');
  });

  it('the bar hides itself while the on-screen keyboard is open', () => {
    const decls = ruleFor(bottomBar, ".bar[data-keyboard-open='true']");
    expect(decls.get('visibility')).toBe('hidden');
  });

  it('index.css reserves the bar height only while the bar is shown, and locks scroll under the sheet', () => {
    expect(ruleFor(indexRules, ':root').get('--shell-bottom-height')).toBe('0rem');
    expect(ruleFor(indexRules, ":root[data-shell-bar='shown']").get('--shell-bottom-height')).toBe(
      'calc(var(--spacing-16) + env(safe-area-inset-bottom, 0rem))',
    );
    expect(ruleFor(indexRules, "html[data-scroll-locked='true']").get('overflow')).toBe('hidden');
  });

  // The plain pressed wash (--color-bg-tertiary) under the primary label is 4.07:1 in dark, so the
  // current slot repaints its pressed state with --color-bg-hover (4.94 dark / 4.95 light).
  it.each(['light', 'dark'] as const)(
    '%s: the active slot label (primary) on its pressed wash (hover) is at least 4.5:1',
    (theme) => {
      expect(tokenRatio(theme, '--color-primary', '--color-bg-hover')).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('pins the current slot pressed rule: .slotActive:active paints --color-bg-hover', () => {
    expect(ruleFor(bottomBar, '.slotActive:active').get('background-color')).toBe(
      'var(--color-bg-hover)',
    );
  });

  it('the sheet shows at once when opening: visibility transitions over 0s on the open panel and backdrop', () => {
    const sheet = readCss('components', 'Modal', 'Sheet.module.css');
    for (const selector of ['.panelOpen', '.backdropOpen']) {
      const decls = ruleFor(sheet, selector);
      expect(decls.get('visibility')).toBe('visible');
      expect(decls.get('transition')).toMatch(/visibility\s+0s/);
    }
    // Closing keeps the delayed hide so the slide-out stays visible
    expect(ruleFor(sheet, '.panel').get('transition')).toMatch(
      /visibility\s+var\(--transition-slow\)/,
    );
  });

  // Mutation: restoring `.item` `min-width: 0` fails this test (a long German label such as
  // "Bautagebuch" then overflows its slot at 390px instead of widening it).
  it('a bar slot never shrinks below its label: .item min-width is min-content, still flex 1 1 0', () => {
    const item = ruleFor(bottomBar, '.item');
    expect(item.get('min-width')).toBe('min-content');
    expect(item.get('min-width')).not.toBe('0');
    expect(item.get('flex')).toBe('1 1 0');
    expect(item.get('max-width')).toBe('calc(var(--spacing-16) * 2)');
  });

  it('every slot keeps at least the 44px touch target width', () => {
    expect(ruleFor(bottomBar, '.slot').get('min-width')).toBe('var(--touch-target-min)');
  });

  it('the bar border sits on the 64px list, not on the bar (it must not add height under the row)', () => {
    expect(ruleFor(bottomBar, '.list').get('border-top')).toBe('1px solid var(--color-border)');
    expect(ruleFor(bottomBar, '.bar').has('border-top')).toBe(false);
    expect(ruleFor(bottomBar, '.list').get('height')).toBe('var(--spacing-16)');
  });

  it('the current More row keeps its fill on hover and press (no wash that lowers the contrast)', () => {
    const moreSheet = readCss('components', 'MoreSheet', 'MoreSheet.module.css');
    for (const selector of ['.rowCurrent', '.rowCurrent:hover', '.rowCurrent:active']) {
      expect(ruleFor(moreSheet, selector).get('background-color')).toBe('var(--color-primary-bg)');
    }
    expect(ruleFor(moreSheet, '.rowCurrent').get('color')).toBe('var(--color-primary-badge-text)');
  });

  it('the current More row text on its fill is at least 4.5:1 in light and over the composited dark fill', () => {
    expect(
      tokenRatio('light', '--color-primary-badge-text', '--color-primary-bg'),
    ).toBeGreaterThanOrEqual(4.5);
    const dark = compositeOver('dark', '--color-primary-bg', '--color-bg-primary');
    expect(ratio(resolve('dark', '--color-primary-badge-text'), dark)).toBeGreaterThanOrEqual(4.5);
  });

  it('tokens.css defines the 44px minimum touch target', () => {
    expect(tokens.light.get('--touch-target-min')).toBe('2.75rem');
    expect(tokens.dark.get('--touch-target-min')).toBe('2.75rem');
  });

  it('the shell controls use the touch target token, never a literal 44px', () => {
    for (const file of [
      'components/Breadcrumbs/Breadcrumbs.module.css',
      'components/OverflowMenu/OverflowMenu.module.css',
      'components/PageLayout/PageLayout.module.css',
      'components/calendar/CalendarView.module.css',
      'components/calendar/CalendarMilestone.module.css',
      'components/calendar/CalendarHouseholdItem.module.css',
      'components/reports/ReportInvoiceList.module.css',
      'components/StatusMenu/StatusMenu.module.css',
      'components/ConfirmDialog/ConfirmDialog.module.css',
      'components/Toast/Toast.module.css',
      'components/Modal/Modal.module.css',
      'components/Modal/AnchoredPanel.module.css',
    ]) {
      const full = path.join(srcDir, file);
      if (!fs.existsSync(full)) continue;
      expect(stripComments(fs.readFileSync(full, 'utf8'))).not.toMatch(/\b44px\b/);
    }
  });

  it('the shell and sheet transitions turn off for reduced motion', () => {
    for (const file of [
      'components/BottomBar/BottomBar.module.css',
      'components/Modal/Sheet.module.css',
    ]) {
      const css = fs.readFileSync(path.join(srcDir, file), 'utf8');
      const block = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^@]*?\}\s*\}/.exec(css);
      expect(block).not.toBeNull();
      expect(parseRules(block?.[0] ?? '').every((r) => r.decls.get('transition') === 'none')).toBe(
        true,
      );
    }
  });
});

// ── Same-rule colour/background scan ─────────────────────────────────────────

const VAR_ONLY = /^var\((--[\w-]+)\s*(?:,[^)]*)?\)$/;

function themesFor(selector: string): Theme[] {
  if (/:disabled|\[aria-disabled/.test(selector)) return [];
  if (/\[data-theme=['"]dark['"]\]/.test(selector)) return ['dark'];
  if (/\[data-theme=['"]light['"]\]/.test(selector)) return ['light'];
  return ['light', 'dark'];
}

interface Offender {
  key: string;
  ratio: number;
}

/** Measures every rule that sets both `color` and a background as plain var() references. */
function scanCss(rel: string, css: string): { offenders: Offender[]; measured: number } {
  const offenders: Offender[] = [];
  let measured = 0;
  for (const rule of parseRules(css)) {
    const fgRef = VAR_ONLY.exec(rule.decls.get('color') ?? '');
    const bgRef = VAR_ONLY.exec(
      rule.decls.get('background-color') ?? rule.decls.get('background') ?? '',
    );
    if (!fgRef || !bgRef) continue;
    for (const selector of rule.selectors) {
      for (const theme of themesFor(selector)) {
        const fg = resolveOrNull(theme, fgRef[1] ?? '');
        const bg = resolveOrNull(theme, bgRef[1] ?? '');
        if (!fg || !bg) continue;
        measured++;
        const value = ratio(fg, bg);
        if (value < 4.5) {
          offenders.push({
            key: `${rel}|${selector}|${theme}|${fgRef[1]} on ${bgRef[1]}`,
            ratio: value,
          });
        }
      }
    }
  }
  return { offenders, measured };
}

/**
 * Frozen list of known below-AA pairs. It is EMPTY on purpose and may never grow: only
 * `:disabled` / `[aria-disabled` selectors are exempt (WCAG 1.4.3).
 */
const KNOWN_BELOW_AA: string[] = [];

describe('every CSS rule that sets both colour and background', () => {
  const skipped = [path.join('styles', 'tokens.css'), path.join('styles', 'print.css')];
  const all = cssFiles
    .map((file) => ({ rel: path.relative(srcDir, file), file }))
    .filter(({ rel }) => !skipped.includes(rel))
    .map(({ rel, file }) => scanCss(rel, fs.readFileSync(file, 'utf8')));
  const offenders = all.flatMap((r) => r.offenders);
  const measured = all.reduce((sum, r) => sum + r.measured, 0);

  it('measures a meaningful number of pairs', () => {
    expect(measured).toBeGreaterThan(300);
  });

  it('has no pair below 4.5:1 in any theme', () => {
    const unexpected = offenders
      .filter((o) => !KNOWN_BELOW_AA.includes(o.key))
      .map((o) => `${o.key} = ${o.ratio.toFixed(2)}`);
    expect(unexpected).toEqual([]);
  });

  it('keeps the known-failures list empty', () => {
    expect(KNOWN_BELOW_AA).toEqual([]);
  });
});

describe('rule scanner', () => {
  it('skips disabled selectors and honours theme-scoped selectors', () => {
    expect(themesFor('.saveButton:disabled')).toEqual([]);
    expect(themesFor(".a[aria-disabled='true']")).toEqual([]);
    expect(themesFor("[data-theme='dark'] .x")).toEqual(['dark']);
    expect(themesFor("[data-theme='light'] .x")).toEqual(['light']);
    expect(themesFor('.x')).toEqual(['light', 'dark']);
  });

  it('parses rules inside @media and ignores @keyframes', () => {
    const rules = parseRules(
      '@media (max-width: 1px) { .a { color: red; } } @keyframes k { from { color: blue; } } .b { color: green; }',
    );
    expect(rules.map((r) => r.selectors[0])).toEqual(['.a', '.b']);
  });

  it('flags a deliberately low-contrast pair in both themes where it fails', () => {
    // dark muted text on dark tertiary background was the regression class fixed by F9
    const { offenders } = scanCss(
      'x.css',
      '.bad { color: var(--color-bg-secondary); background: var(--color-bg-tertiary); }',
    );
    expect(offenders.length).toBeGreaterThan(0);
    expect(offenders.every((o) => o.key.startsWith('x.css|.bad|'))).toBe(true);
  });

  it('does not flag a disabled low-contrast pair, nor a passing pair', () => {
    const css =
      '.ok:disabled { color: var(--color-bg-secondary); background: var(--color-bg-tertiary); }' +
      '.fine { color: var(--color-text-primary); background: var(--color-bg-primary); }';
    const { offenders, measured } = scanCss('y.css', css);
    expect(offenders).toEqual([]);
    expect(measured).toBe(2);
  });
});

// ── Grammar foundations (#2209): StatusMenu, Toast, ConfirmDialog ─────────────

describe('grammar foundations contrast (#2209)', () => {
  it('light: success toast text on its background is at least 6.8:1', () => {
    expect(
      tokenRatio('light', '--color-success-text-on-light', '--color-toast-success-bg'),
    ).toBeGreaterThanOrEqual(6.8);
  });

  it.each(['--color-bg-page', '--color-bg-primary'])(
    'dark: success toast text on its translucent background composited over %s is at least 8.2:1',
    (base) => {
      const bg = compositeOver('dark', '--color-toast-success-bg', base);
      expect(ratio(resolve('dark', '--color-success-text-on-light'), bg)).toBeGreaterThanOrEqual(
        8.2,
      );
    },
  );

  it.each(['light', 'dark'] as const)(
    '%s: muted text on the panel surface (--color-bg-primary) is at least 4.5:1',
    (theme) => {
      expect(tokenRatio(theme, '--color-text-muted', '--color-bg-primary')).toBeGreaterThanOrEqual(
        4.5,
      );
    },
  );
});

describe('grant, funding-source and defect badge classes (#2209 round 2)', () => {
  const badge = readCss('components', 'Badge', 'Badge.module.css');
  const CLASSES = [
    '.grantEligible',
    '.grantApplied',
    '.grantApproved',
    '.grantReceived',
    '.grantRejected',
    '.fundingActive',
    '.fundingExhausted',
    '.fundingClosed',
    '.defectOpen',
    '.defectInProgress',
    '.defectFixed',
  ];
  const TOKEN = /^var\((--[\w-]+)\)$/;

  /** Opaque hex of a background token; translucent ones are composited over the card surface. */
  function backgroundHex(theme: Theme, token: string): string {
    const raw = tokens[theme].get(token) ?? '';
    return raw.startsWith('rgba(')
      ? compositeOver(theme, token, '--color-bg-primary')
      : resolve(theme, token);
  }

  it('defines exactly the 11 classes the spec lists, each with a token-only colour pair', () => {
    for (const selector of CLASSES) {
      const decls = ruleFor(badge, selector);
      expect(decls.get('background-color')).toMatch(TOKEN);
      expect(decls.get('color')).toMatch(TOKEN);
    }
  });

  it.each(CLASSES.flatMap((c) => (['light', 'dark'] as const).map((t) => [c, t] as const)))(
    '%s text on its background is at least 4.5:1 in %s',
    (selector, theme) => {
      const decls = ruleFor(badge, selector);
      const bg = TOKEN.exec(decls.get('background-color') ?? '')![1]!;
      const fg = TOKEN.exec(decls.get('color') ?? '')![1]!;
      expect(ratio(resolve(theme, fg), backgroundHex(theme, bg))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('keeps the moved pairs unchanged (no visual change)', () => {
    const pair = (selector: string) => {
      const d = ruleFor(badge, selector);
      return [d.get('background-color'), d.get('color')];
    };
    expect(pair('.grantEligible')).toEqual([
      'var(--color-status-in-progress-bg)',
      'var(--color-status-in-progress-text)',
    ]);
    expect(pair('.grantRejected')).toEqual([
      'var(--color-status-blocked-bg)',
      'var(--color-status-blocked-text)',
    ]);
    expect(pair('.grantApproved')).toEqual([
      'var(--color-success-badge-bg)',
      'var(--color-success-badge-text)',
    ]);
    expect(pair('.fundingActive')).toEqual([
      'var(--color-success-badge-bg-alt)',
      'var(--color-success-badge-text)',
    ]);
  });

  it('defect colours reuse the blocked / in-progress / completed pairs (R2-D4)', () => {
    const pair = (selector: string) => {
      const d = ruleFor(badge, selector);
      return [d.get('background-color'), d.get('color')];
    };
    expect(pair('.defectOpen')).toEqual(pair('.grantRejected'));
    expect(pair('.defectInProgress')).toEqual(pair('.grantEligible'));
    expect(pair('.defectFixed')).toEqual([
      'var(--color-status-completed-bg)',
      'var(--color-status-completed-text)',
    ]);
  });
});

describe('grammar foundations rule pins (#2209)', () => {
  const statusMenu = readCss('components', 'StatusMenu', 'StatusMenu.module.css');

  it('StatusMenu .chip:focus-visible draws the two-ring form (page ring, then the focus colour)', () => {
    const decls = ruleFor(statusMenu, '.chip:focus-visible');
    expect(decls.get('outline')).toBe('none');
    const shadow = decls.get('box-shadow') ?? '';
    const rings = shadow.split(',').map((r) => r.trim().replace(/\s+/g, ' '));
    expect(rings).toEqual([
      '0 0 0 2px var(--color-bg-primary)',
      '0 0 0 4px var(--color-border-focus)',
    ]);
  });

  it('StatusMenu .chip::before grows the hit area to --touch-target-min, never literals', () => {
    const decls = ruleFor(statusMenu, '.chip::before');
    expect(decls.get('position')).toBe('absolute');
    expect(decls.has('inset')).toBe(false);
    expect(decls.get('width')).toBe('max(100%, var(--touch-target-min))');
    expect(decls.get('height')).toBe('max(100%, var(--touch-target-min))');
    expect(decls.get('transform')).toBe('translate(-50%, -50%)');
  });

  it('StatusMenu draws no hover ring on a busy (aria-disabled) chip', () => {
    const css = stripComments(
      fs.readFileSync(
        path.join(srcDir, 'components', 'StatusMenu', 'StatusMenu.module.css'),
        'utf8',
      ),
    );
    expect(css).toMatch(/\.chip:hover:not\(\[aria-disabled='true'\]\)/);
  });

  it('Toast .dismiss and Modal .closeButton grow to --touch-target-min at <=1023px', () => {
    for (const [file, selector] of [
      ['Toast/Toast.module.css', '.dismiss'],
      ['Modal/Modal.module.css', '.closeButton'],
    ] as const) {
      const css = stripComments(
        fs.readFileSync(path.join(srcDir, 'components', ...file.split('/')), 'utf8'),
      );
      const media = /@media\s*\(max-width:\s*1023px\)\s*\{([\s\S]*?)\n\}/.exec(css);
      expect(media).not.toBeNull();
      const decls = ruleFor(parseRules(media?.[1] ?? ''), selector);
      expect(decls.get('min-width')).toBe('var(--touch-target-min)');
      expect(decls.get('min-height')).toBe('var(--touch-target-min)');
    }
  });

  it('Toast slides in with --transition-medium and turns the animation off for reduced motion', () => {
    const css = stripComments(
      fs.readFileSync(path.join(srcDir, 'components', 'Toast', 'Toast.module.css'), 'utf8'),
    );
    expect(ruleFor(parseRules(css), '.toast').get('animation')).toBe(
      'slideIn var(--transition-medium) forwards',
    );
    const reduced = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(reduced).not.toBeNull();
    expect(ruleFor(parseRules(reduced?.[1] ?? ''), '.toast').get('animation')).toBe('none');
  });

  it('Toast is hidden in print', () => {
    const css = stripComments(
      fs.readFileSync(path.join(srcDir, 'components', 'Toast', 'Toast.module.css'), 'utf8'),
    );
    const print = /@media\s+print\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(print).not.toBeNull();
    expect(ruleFor(parseRules(print?.[1] ?? ''), '.container').get('display')).toBe('none');
  });

  it('ConfirmDialog footer stacks (column) and its buttons go full width at 639px', () => {
    const css = stripComments(
      fs.readFileSync(
        path.join(srcDir, 'components', 'ConfirmDialog', 'ConfirmDialog.module.css'),
        'utf8',
      ),
    );
    const media = /@media\s*\(max-width:\s*639px\)\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(media).not.toBeNull();
    const rules = parseRules(media?.[1] ?? '');
    expect(ruleFor(rules, '.footer').get('flex-direction')).toBe('column');
    expect(ruleFor(rules, '.cancelButton').get('width')).toBe('100%');
    expect(ruleFor(rules, '.cancelButton').get('min-height')).toBe('var(--touch-target-min)');
  });

  describe('busy (aria-disabled) controls keep their resting colour on hover', () => {
    const confirm = readCss('components', 'ConfirmDialog', 'ConfirmDialog.module.css');
    const status = readCss('components', 'StatusMenu', 'StatusMenu.module.css');
    const bg = (decls: Map<string, string>) =>
      decls.get('background-color') ?? decls.get('background');

    it("ConfirmDialog button.confirmButton[aria-disabled='true']:hover stays on --color-danger-bg", () => {
      expect(bg(ruleFor(confirm, "button.confirmButton[aria-disabled='true']:hover"))).toBe(
        'var(--color-danger-bg)',
      );
    });

    it("ConfirmDialog button.cancelButton[aria-disabled='true']:hover stays on --color-bg-tertiary", () => {
      expect(bg(ruleFor(confirm, "button.cancelButton[aria-disabled='true']:hover"))).toBe(
        'var(--color-bg-tertiary)',
      );
    });

    it("StatusMenu button.plainButton[aria-disabled='true']:hover stays on --color-bg-tertiary", () => {
      expect(bg(ruleFor(status, "button.plainButton[aria-disabled='true']:hover"))).toBe(
        'var(--color-bg-tertiary)',
      );
    });

    it('the pinned tokens exist in both themes', () => {
      for (const theme of ['light', 'dark'] as const) {
        expect(tokens[theme].has('--color-danger-bg')).toBe(true);
        expect(tokens[theme].has('--color-bg-tertiary')).toBe(true);
      }
    });
  });

  describe('#2209 UX review pins', () => {
    const cssText = (...segments: string[]) =>
      stripComments(fs.readFileSync(path.join(srcDir, ...segments), 'utf8'));

    it('StatusMenu .chip composes the plain badge class; button.chip composes nothing (build fix)', () => {
      const rules = readCss('components', 'StatusMenu', 'StatusMenu.module.css');
      expect(ruleFor(rules, '.chip').get('composes')).toBe(
        "badge from '../Badge/Badge.module.css'",
      );
      const raised = ruleFor(rules, 'button.chip');
      expect(raised.has('composes')).toBe(false);
      expect(raised.get('cursor')).toBe('pointer');
      expect(raised.get('font-family')).toBe('inherit');
    });

    it('ConfirmDialog buttons are at least --touch-target-min high at <=1023px', () => {
      const css = cssText('components', 'ConfirmDialog', 'ConfirmDialog.module.css');
      const media = /@media\s*\(max-width:\s*1023px\)\s*\{([\s\S]*?)\n\}/.exec(css);
      expect(media).not.toBeNull();
      const rule = parseRules(media?.[1] ?? '').find((r) =>
        ['.cancelButton', '.confirmButton', '.retryButton'].every((sel) =>
          r.selectors.includes(sel),
        ),
      );
      expect(rule?.decls.get('min-height')).toBe('var(--touch-target-min)');
    });

    it('the date chip gets the focus border colour on :focus-visible', () => {
      const decls = ruleFor(
        readCss('components', 'StatusMenu', 'StatusMenu.module.css'),
        'button.dateChip:focus-visible',
      );
      expect(decls.get('border-color')).toBe('var(--color-border-focus)');
    });

    it('the Toast container has no gap; the regions are spaced only when both have content', () => {
      const rules = readCss('components', 'Toast', 'Toast.module.css');
      expect(ruleFor(rules, '.container').has('gap')).toBe(false);
      expect(ruleFor(rules, '.region:not(:empty) + .region:not(:empty)').get('margin-top')).toBe(
        'var(--spacing-3)',
      );
      expect(ruleFor(rules, '.region').get('gap')).toBe('var(--spacing-3)');
    });

    it('a busy (aria-disabled) Modal close button is dimmed, not-allowed and has no hover wash', () => {
      const rules = readCss('components', 'Modal', 'Modal.module.css');
      const busy = ruleFor(rules, ".closeButton[aria-disabled='true']");
      expect(busy.get('opacity')).toBe('0.5');
      expect(busy.get('cursor')).toBe('not-allowed');
      const hover = ruleFor(rules, ".closeButton[aria-disabled='true']:hover");
      expect(hover.get('background')).toBe('transparent');
      expect(hover.get('color')).toBe('var(--color-text-muted)');
    });
  });

  it('ConfirmDialog footer is a right-aligned row above 639px', () => {
    const decls = ruleFor(
      readCss('components', 'ConfirmDialog', 'ConfirmDialog.module.css').slice(0, 20),
      '.footer',
    );
    expect(decls.get('justify-content')).toBe('flex-end');
  });
});

describe('ObjectForm "added" confirmation (#2212)', () => {
  const objectForm = readCss('components', 'ObjectForm', 'ObjectForm.module.css');

  it('pairs the success badge tokens (no hardcoded colours)', () => {
    const decls = ruleFor(objectForm, '.status');
    expect(decls.get('background-color')).toBe('var(--color-success-badge-bg)');
    expect(decls.get('color')).toBe('var(--color-success-badge-text)');
  });

  it.each(['light', 'dark'] as const)(
    'the success badge text on its (composited) wash over the page is at least 4.5:1 in %s',
    (theme) => {
      const raw = tokens[theme].get('--color-success-badge-bg') ?? '';
      const bg = raw.startsWith('rgba(')
        ? compositeOver(theme, '--color-success-badge-bg', '--color-bg-primary')
        : resolve(theme, '--color-success-badge-bg');
      expect(ratio(resolve(theme, '--color-success-badge-text'), bg)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(['light', 'dark'] as const)(
    'the success badge text on the plain page background is at least 4.5:1 in %s',
    (theme) => {
      expect(
        tokenRatio(theme, '--color-success-badge-text', '--color-bg-primary'),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );
});

// ── Accessibility pass (#2261) ──────────────────────────────────────────────

describe('focus ring tokens (#2261)', () => {
  const TWO_RING = (ring: string) => `0 0 0 2px var(--color-bg-primary), 0 0 0 4px var(${ring})`;

  it.each(['light', 'dark'] as const)(
    '%s: --shadow-focus is the solid var-based two-ring value',
    (theme) => {
      expect(tokens[theme].get('--shadow-focus')).toBe(TWO_RING('--color-border-focus'));
      expect(tokens[theme].get('--shadow-focus')).not.toContain('rgba(');
    },
  );

  it.each(['light', 'dark'] as const)(
    '%s: --shadow-focus-danger is the solid var-based two-ring value',
    (theme) => {
      expect(tokens[theme].get('--shadow-focus-danger')).toBe(TWO_RING('--color-danger'));
      expect(tokens[theme].get('--shadow-focus-danger')).not.toContain('rgba(');
    },
  );

  it('the dark block repeats both shadows so a dark subtree recomputes the ring', () => {
    const darkBlock = tokensCss.slice(tokensCss.indexOf("[data-theme='dark']"));
    expect(darkBlock).toMatch(/--shadow-focus\s*:/);
    expect(darkBlock).toMatch(/--shadow-focus-danger\s*:/);
  });

  it('keeps --shadow-focus-subtle (a halo that needs a paired border) and drops the primary-alt ring', () => {
    expect(tokens.light.has('--shadow-focus-subtle')).toBe(true);
    expect(tokens.dark.has('--shadow-focus-subtle')).toBe(true);
    expect(tokens.light.has('--shadow-focus-primary-alt')).toBe(false);
    expect(tokens.dark.has('--shadow-focus-primary-alt')).toBe(false);
  });

  it.each(['--color-photo-stage-bg', '--color-photo-panel-bg'])(
    'the photo focus ring composited over %s is at least 3:1 (light block; the photo tokens are theme-independent)',
    (base) => {
      const ring = compositeOver('light', '--color-photo-focus-ring', base);
      expect(ratio(ring, resolve('light', base))).toBeGreaterThanOrEqual(3);
    },
  );

  it('the photo tokens resolve identically in dark', () => {
    expect(tokens.dark.get('--color-photo-focus-ring')).toBe(
      tokens.light.get('--color-photo-focus-ring'),
    );
    expect(resolve('dark', '--color-photo-stage-bg')).toBe(
      resolve('light', '--color-photo-stage-bg'),
    );
  });

  // Mutation proof: dark --color-border-control -> var(--color-slate-300) drops the bg-tertiary
  // row to 2.18 and fails the rows above. This test pins that the guard detects it.
  it('a dark control border of slate-300 fails the 3:1 bar on bg-tertiary (2.18)', () => {
    const mutated = parseTokens(tokensCss);
    mutated.dark.set('--color-border-control', 'var(--color-slate-300)');
    const value = tokenRatio('dark', '--color-border-control', '--color-bg-tertiary', mutated);
    expect(value).toBeLessThan(3);
    expect(value).toBeCloseTo(2.18, 1);
  });
});

// ── Upload progress (#2405) ──────────────────────────────────────────────────

describe('UploadStatus progress colours (#2405)', () => {
  const css = readCss('components', 'FileList', 'UploadStatus.module.css');
  const var1 = (value: string | undefined) => /^var\((--[\w-]+)\)$/.exec(value ?? '')?.[1] ?? '';

  const panelBg = var1(ruleFor(css, '.panel').get('background-color'));
  const trackBg = var1(ruleFor(css, '.progress').get('background-color'));
  const trackBorder = var1(
    (ruleFor(css, '.progress').get('border') ?? '').match(/var\((--[\w-]+)\)/)?.[0],
  );
  const fillBg = var1(ruleFor(css, '.progress::-webkit-progress-value').get('background-color'));

  it('draws the panel, track, border and fill from tokens', () => {
    expect([panelBg, trackBg, trackBorder, fillBg]).toEqual([
      '--color-bg-secondary',
      '--color-bg-tertiary',
      '--color-border-strong',
      '--color-primary',
    ]);
  });

  it('uses the same fill in every engine (WebKit, Firefox, and the static reduced-motion bar)', () => {
    expect(var1(ruleFor(css, '.progress::-moz-progress-bar').get('background-color'))).toBe(fillBg);
    const reduced = css.find(
      (r) => r.selectors.includes('.progress:not([value])') && r.decls.has('background-color'),
    );
    expect(var1(reduced?.decls.get('background-color'))).toBe(fillBg);
  });

  it.each(['light', 'dark'] as const)('the fill reaches 3:1 against the track in %s', (theme) => {
    expect(tokenRatio(theme, fillBg, trackBg)).toBeGreaterThanOrEqual(3);
  });

  it.each(['light', 'dark'] as const)('the fill reaches 3:1 against the panel in %s', (theme) => {
    expect(tokenRatio(theme, fillBg, panelBg)).toBeGreaterThanOrEqual(3);
  });

  it.each(['light', 'dark'] as const)(
    'the percent text is at least 4.5:1 on the panel in %s',
    (theme) => {
      const percent = var1(ruleFor(css, '.percent').get('color'));
      expect(tokenRatio(theme, percent, panelBg)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(['light', 'dark'] as const)(
    'the file name and size are at least 4.5:1 on the panel in %s',
    (theme) => {
      expect(
        tokenRatio(theme, var1(ruleFor(css, '.nameLine').get('color')), panelBg),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        tokenRatio(theme, var1(ruleFor(css, '.size').get('color')), panelBg),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('turns the sliding animation off under reduced motion', () => {
    const reduced = css.filter((r) => r.selectors.includes('.progress:not([value])'));
    expect(reduced.some((r) => r.decls.get('animation') === 'none')).toBe(true);
  });
});
