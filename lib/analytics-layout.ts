// Phase 80 (owner order): admin-arranged /analytics layout.
// Shared by the page (client) and /api/analytics-layout (server) — no server-only
// imports here. One saved arrangement per view (Candidates, Employees) applies to
// every viewer; stored in app_settings under analytics_layout.<view>. A missing
// row means DEFAULT, and the default is today's arrangement expressed in the
// six-column grid (Third = 2, Half = 3, Two-thirds = 4, Full = 6).
//
// Section KEYS are identity (never rename a key — stored arrangements reference
// them). Unknown saved keys are ignored on read; registry sections missing from a
// saved arrangement are appended at the end at their default width.

export type AnalyticsLayoutView = 'candidates' | 'employees';
export type LayoutSpan = 2 | 3 | 4 | 6;
export type LayoutItem = { key: string; span: LayoutSpan };

export const LAYOUT_SPANS: readonly LayoutSpan[] = [2, 3, 4, 6] as const;
export const SPAN_LABELS: Record<LayoutSpan, string> = { 2: 'Third', 3: 'Half', 4: 'Two-thirds', 6: 'Full' };

export type SectionMeta = {
  key: string;
  title: string;       // registry title (arrange-mode labels / audit readability)
  minSpan: LayoutSpan; // owner ruling 2.2
  defaultSpan: LayoutSpan; // owner ruling 2.3 (today's arrangement)
};

export const ANALYTICS_SECTIONS: Record<AnalyticsLayoutView, readonly SectionMeta[]> = {
  candidates: [
    { key: 'throughput',      title: 'Pipeline Throughput',                 minSpan: 3, defaultSpan: 4 },
    { key: 'clearance',       title: 'By Clearance Type',                   minSpan: 2, defaultSpan: 2 },
    { key: 'volume',          title: 'Candidate Volume',                    minSpan: 2, defaultSpan: 2 },
    { key: 'contracts',       title: 'Contracts',                           minSpan: 3, defaultSpan: 4 },
    { key: 'initial_timing',  title: 'Average Days for Initial Clearance',  minSpan: 2, defaultSpan: 3 },
    { key: 'upgrade_timing',  title: 'Average Days for Clearance Upgrade',  minSpan: 2, defaultSpan: 3 },
    { key: 'tasks',           title: 'Most Frequent Tasks',                 minSpan: 3, defaultSpan: 3 },
    { key: 'processing_type', title: 'Volume by Processing Type',           minSpan: 2, defaultSpan: 3 },
  ],
  employees: [
    { key: 'cycles',    title: 'eApp Cycles by type',    minSpan: 6, defaultSpan: 6 },
    // Phase 81 (owner order): any width, default Half, directly after the cycles table.
    { key: 'ce_processing', title: 'Average Days for CE Processing', minSpan: 2, defaultSpan: 3 },
    { key: 'clearance', title: 'By Clearance Type',      minSpan: 2, defaultSpan: 2 },
    { key: 'contracts', title: 'Contracts',              minSpan: 3, defaultSpan: 4 },
    { key: 'actions',   title: 'Most Frequent Actions',  minSpan: 3, defaultSpan: 3 },
  ],
};

export function parseLayoutView(v: unknown): AnalyticsLayoutView | null {
  return v === 'candidates' || v === 'employees' ? v : null;
}

export function layoutSettingKey(view: AnalyticsLayoutView): string {
  return `analytics_layout.${view}`;
}

export function sectionMeta(view: AnalyticsLayoutView, key: string): SectionMeta | undefined {
  return ANALYTICS_SECTIONS[view].find((s) => s.key === key);
}

export function defaultLayout(view: AnalyticsLayoutView): LayoutItem[] {
  return ANALYTICS_SECTIONS[view].map((s) => ({ key: s.key, span: s.defaultSpan }));
}

function isSpan(v: unknown): v is LayoutSpan {
  return typeof v === 'number' && (LAYOUT_SPANS as readonly number[]).includes(v);
}

// Lenient read path (GET / page render): drop unknown keys and duplicates, fall
// back to the default width when a stored width is not allowed or below minSpan,
// append any registry section the saved arrangement lacks.
export function normalizeLayout(view: AnalyticsLayoutView, saved: unknown): LayoutItem[] {
  const out: LayoutItem[] = [];
  const seen = new Set<string>();
  if (Array.isArray(saved)) {
    for (const raw of saved) {
      const key = raw && typeof raw === 'object' ? (raw as any).key : undefined;
      if (typeof key !== 'string' || seen.has(key)) continue;
      const meta = sectionMeta(view, key);
      if (!meta) continue;
      const span = (raw as any).span;
      out.push({ key, span: isSpan(span) && span >= meta.minSpan ? span : meta.defaultSpan });
      seen.add(key);
    }
  }
  for (const meta of ANALYTICS_SECTIONS[view]) {
    if (!seen.has(meta.key)) out.push({ key: meta.key, span: meta.defaultSpan });
  }
  return out;
}

// Strict write path (PUT): known keys only, each exactly once, width allowed and
// >= minSpan. Any violation rejects the whole arrangement (400) — nothing is written.
export function validateLayout(view: AnalyticsLayoutView, body: unknown): { ok: true; layout: LayoutItem[] } | { ok: false; error: string } {
  if (!Array.isArray(body)) return { ok: false, error: 'layout must be an array of { key, span }' };
  const registry = ANALYTICS_SECTIONS[view];
  if (body.length !== registry.length) return { ok: false, error: `layout must list every section exactly once (${registry.length} expected, ${body.length} given)` };
  const seen = new Set<string>();
  const layout: LayoutItem[] = [];
  for (const raw of body) {
    const key = raw && typeof raw === 'object' ? (raw as any).key : undefined;
    const span = raw && typeof raw === 'object' ? (raw as any).span : undefined;
    if (typeof key !== 'string') return { ok: false, error: 'each item needs a string key' };
    const meta = sectionMeta(view, key);
    if (!meta) return { ok: false, error: `unknown section key "${key}"` };
    if (seen.has(key)) return { ok: false, error: `section "${key}" listed more than once` };
    if (!isSpan(span)) return { ok: false, error: `width for "${key}" must be one of 2, 3, 4, 6` };
    if (span < meta.minSpan) return { ok: false, error: `width for "${key}" must be at least ${meta.minSpan} (${SPAN_LABELS[meta.minSpan]})` };
    seen.add(key);
    layout.push({ key, span });
  }
  return { ok: true, layout };
}

export function isDefaultLayout(view: AnalyticsLayoutView, layout: LayoutItem[]): boolean {
  const def = defaultLayout(view);
  return layout.length === def.length && layout.every((item, i) => item.key === def[i].key && item.span === def[i].span);
}
