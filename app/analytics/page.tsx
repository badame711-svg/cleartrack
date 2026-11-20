'use client';
import React, { useEffect, useState, useMemo, useCallback, useRef, Suspense } from 'react';
import { toast } from 'sonner';
import { useSession } from 'next-auth/react';
import { useRouter, useSearchParams } from 'next/navigation';
import AppLayout from '@/components/app-layout';
import { usePreviewRole } from '@/components/preview-role-context';
import { formatDate } from '@/lib/format';
import { displayMilestoneLabel } from '@/lib/milestones';
import { PageHeader, PrimaryButton } from '@/components/primitives';
import {
  ANALYTICS_SECTIONS, LAYOUT_SPANS, SPAN_LABELS, defaultLayout, normalizeLayout, isDefaultLayout, sectionMeta,
  type AnalyticsLayoutView, type LayoutItem, type LayoutSpan,
} from '@/lib/analytics-layout';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
  BarChart, Bar,
} from 'recharts';
import {
  TrendingUp, Download, Calendar, Filter, BarChart3, Timer,
  ChevronDown, ChevronUp, Users, CheckCircle2, FileText, ClipboardList, RefreshCw, LayoutGrid,
} from 'lucide-react';

type AnalyticsData = {
  rows: any[];
  overall: {
    totalCandidates: number;
    activeCount: number;
    completeCount: number;
    avgDaysToComplete: number | null;
    avgDaysSecurityTraining: number | null;
    securityTrainingCount: number;
    avgTasksPerCandidate: number;
  };
  timeSeries: { month: string; created: number; completed: number; avgDaysToComplete: number | null }[];
  volumeByQuarter: Record<string, number>;
  volumeByFY: Record<string, number>;
  volumeByClearance: Record<string, number>;
  volumeByContract: Record<string, number>;
  volumeByProcessingType: Record<string, number>;
  statusBreakdown: Record<string, number>;
  completionByClearance: { group: string; avgDays: number | null; medianDays: number | null; count: number }[]; // Phase 78 §2.5: kept in the API, no longer rendered
  // Phase 78 §2: closed candidate cycles (initial / upgrade), final − initiated whole days, by clearance group.
  initialClearanceTiming: { group: string; avgDays: number; count: number }[];
  upgradeClearanceTiming: { group: string; avgDays: number; count: number }[];
  // Phase 81: closed continuous_vetting cycles, final − approved whole days (Employees view, all-time).
  ceProcessingTiming?: { overall: { avgDays: number | null; count: number }; groups: { group: string; avgDays: number; count: number }[] };
  completionDistribution: { bucket: string; count: number }[];
  taskFrequency: { label: string; count: number; avgDaysFromIntake: number | null }[];
  taskStats?: { excludedPreIntake: number; milestoneEventCount: number }; // Phase 47
  docTurnaround: { name: string; sent: number; received: number; overdue: number; avgTurnaroundDays: number | null; pending: number }[];
  recruiterWorkload: { name: string; active: number; complete: number; total: number; avgDaysToComplete: number | null }[];
  candidateLocations?: { id: number; name: string; location: string | null; latitude: number | null; longitude: number | null; geocodeStatus: string | null }[];
  employeeAnalytics?: {
    employeeCount: number;
    cyclesTotal: number;
    aggregatedCycles: number;
    excludedFromAggregates: number;
    byVariant: {
      variant: string; count: number; closedCount: number; openCount: number;
      avgSeg1: number | null;
      avgSeg2: number | null;
      avgTotal: number | null;
    }[];
    openCycles: { id: number; employeeName: string; candidateId: number; variant: string; initiatedDate: string | null; ageDays: number | null }[];
    employees: {
      candidateId: number; name: string;
      cycles: { id: number; candidateId: number; employeeName: string; variant: string; state: string; initiatedDate: string | null; approvedDate: string | null; finalDate: string | null; seg1Days: number | null; seg2Days: number | null; totalDays: number | null; openAgeDays: number | null }[];
    }[];
  };
  // Phase 74 §2.3: Employees view (all-time, non-deleted employee records only).
  employeeView?: {
    totalEmployees: number;
    employeesWithOpenCycle: number;
    cycles: { total: number; open: number; closed: number };
    avgSosiReview: { days: number | null; cycles: number };
    avgGovProcessing: { days: number | null; cycles: number };
    byClearance: Record<string, number>;
    byContract: Record<string, number>;
    actionFrequency: { label: string; count: number }[];
  };
};

// Chart tooltip (shared by both views; hoisted to module scope in Phase 74, body unchanged).
const TooltipBox = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white rounded-lg px-4 py-3 border border-gray-200/70">
      <p className="text-sm font-semibold text-gray-700 mb-1.5">
        {typeof label === 'string' && label.includes('-') ? formatMonth(label) : label}
      </p>
      {payload.map((p: any) => (
        <div key={p.dataKey} className="flex items-center gap-2 text-sm">
          <div className="w-2.5 h-2.5 rounded-lg" style={{ background: p.color }} />
          <span className="text-gray-500">{p.name}:</span>
          <span className="font-semibold text-[#1E2A45] tabular-nums">
            {p.value === null || p.value === undefined ? '—' : p.value}
          </span>
        </div>
      ))}
    </div>
  );
};

const EAPP_VARIANT_LABELS: Record<string, string> = {
  upgrade: 'Upgrade',
  initial: 'Initial',
  continuous_vetting: 'Continuous Vetting',
};

// Instrument standard (Phase 50 colour audit): one navy series for every bar
// and line; green reserved for completion semantics (the Completed series and
// closed-cycle counts); gray for context. Position and length carry meaning.
const NAVY = '#1E2A45';
const COMPLETION_GREEN = '#16A34A';
const CONTEXT_GRAY = '#9CA3AF';

// Phase 52 §1: section separation — a hairline rule above each section title,
// spanning the column; 40px (mt-10) above the rule, 12px (pt-3) rule → title,
// 12px (mb-3) title → content. No cards, fills or shadows around content.
const SECTION_TITLE = 'flex items-center gap-2 border-t border-gray-200/70 mt-10 pt-3 mb-3 lg:min-h-[37px]';
// Phase 80 §2: every chart/table section lives in ONE 6-column grid per view at lg+
// (Third = 2, Half = 3, Two-thirds = 4, Full = 6 columns; 32px column gap, no row gap).
// Sections flow in the saved order and wrap when a row is full; below lg they stack in
// the same order. Section headers align along the top of each row because every grid
// item starts at its row's top and SECTION_TITLE reserves a fixed header box
// (1px rule + 12px + 24px title = 37px) — bodies may differ in height. The Phase 63b
// Row 3 subgrid idiom is retired (one grid now, no per-row tracks).
// Tailwind JIT: spans must be literal class names, never template strings.
const COL_SPAN: Record<LayoutSpan, string> = {
  2: 'lg:col-span-2',
  3: 'lg:col-span-3',
  4: 'lg:col-span-4',
  6: 'lg:col-span-6',
};

// Phase 52 §3: categorical palette — four hues plus navy, applied ONLY where a
// chart encodes distinct categories. A category keeps its hue on every chart
// (Secret is blue in By Clearance Type AND in Average Days for Initial Clearance). Ranked single-measure
// charts (Top Contracts, Most Frequent Tasks) stay navy. Green stays reserved for
// completion; red is never used. Unknown / unspecified categories fall to gray.
const HUE = {
  blue: '#3D7CC9',
  teal: '#14717D',
  violet: '#5B3FA6',
  amber: '#D6931A',
} as const;
const CLEARANCE_HUE: Record<string, string> = {
  'Secret': HUE.blue,
  'Top Secret': HUE.violet,
  'TS/SCI': HUE.teal,
  'Other': HUE.amber,
};
const PROCESSING_HUE: Record<string, string> = {
  'Initial': HUE.blue,
  'Upgrade': HUE.violet,
  'Crossover': HUE.teal,
  'Transfer': HUE.amber,
  'Periodic Reinvestigation': NAVY,
};
const categoryHue = (map: Record<string, string>, key: string) => map[key] ?? CONTEXT_GRAY;

// Phase 50 §5: render-side fold for task labels that differ only by case or
// trailing period (the candidate catalog spells 'eApp approved by SOSi…' while
// the employee catalog spells 'eApp approved by SOSi…'; the API buckets by
// exact string). Catalog constants and stored labels are NOT changed.
function taskFoldKey(label: string) {
  return label.trim().replace(/\.$/, '').toLowerCase();
}

// Phase 78 §1.5: every average of days renders with one decimal place, a
// trailing ".0" dropped (the API already rounds to one decimal); no data →
// "—" on the page, "N/A" in the Analytics Summary export.
function fmtDays(v: number | null | undefined, empty: string = '—'): string | number {
  if (v === null || v === undefined || Number.isNaN(v)) return empty;
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? r : Number(r.toFixed(1));
}

// Phase 62 (taste): Top Contracts label gutter. Names render on ONE line at
// CONTRACT_LABEL_FONT px inside a CONTRACT_LABEL_W px gutter; a name wider than
// the gutter is truncated with an ellipsis and carries the full name in a
// <title> tooltip — never wrapped (Recharts' default tick wraps long words onto
// a second line and crowds the row above). Measurement uses a canvas with the
// page's body font; falls back to a character budget if canvas is unavailable.
const CONTRACT_LABEL_W = 190;
// Phase 79 §2.2: the Contracts chart lists every contract, so its height grows with
// the bar count; never shrinks below the old 240px (≤8 bars render exactly as before).
// Recharts geometry today: 240 − 10 margin − 30 x-axis = 200px of plot for 8 bands
// (25px band → 20px bar). bars × 25 + 40 reproduces that pitch for any count.
const CONTRACT_ROW_H = 25;
const contractChartHeight = (bars: number) => Math.max(240, bars * CONTRACT_ROW_H + 40);
const CONTRACT_LABEL_FONT = 13;
const CONTRACT_LABEL_PAD = 8; // gap between label end and the axis line
let contractLabelCtx: CanvasRenderingContext2D | null | undefined;
function measureLabel(text: string): number {
  if (contractLabelCtx === undefined) {
    contractLabelCtx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    if (contractLabelCtx) contractLabelCtx.font = `${CONTRACT_LABEL_FONT}px ${getComputedStyle(document.body).fontFamily || 'sans-serif'}`;
  }
  return contractLabelCtx ? contractLabelCtx.measureText(text).width : text.length * CONTRACT_LABEL_FONT * 0.55;
}
function fitContractLabel(full: string): string {
  const max = CONTRACT_LABEL_W - CONTRACT_LABEL_PAD;
  if (measureLabel(full) <= max) return full;
  let lo = 0, hi = full.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measureLabel(full.slice(0, mid).trimEnd() + '…') <= max) lo = mid; else hi = mid - 1;
  }
  return full.slice(0, lo).trimEnd() + '…';
}
function ContractTick({ x, y, payload }: { x?: number; y?: number; payload?: { value?: string } }) {
  const full = String(payload?.value ?? '');
  const shown = fitContractLabel(full);
  return (
    <text x={x} y={y} dy={4} textAnchor="end" fill="#4B5563" fontSize={CONTRACT_LABEL_FONT}>
      {shown !== full && <title>{full}</title>}
      {shown}
    </text>
  );
}

function formatMonth(m: string) {
  const [y, mo] = m.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[parseInt(mo, 10) - 1]} ${y}`;
}

// Phase 70: Export menu items, in owner order. Server exports carry a fixed
// filename (owner-specified, exact); Analytics Summary is the client-built
// workbook and names itself (unchanged ClearTrack_Analytics<range>.xlsx).
type ExportKey = 'eqip_timeline' | 'initial_training_tracker' | 'crossover_matrix' | 'analytics_summary';
const EXPORT_ITEMS: { key: ExportKey; label: string; url?: string; filename?: string }[] = [
  { key: 'eqip_timeline', label: 'EQIP Timeline', url: '/api/kpi/cycles-export', filename: 'EQIP Timeline.xlsx' },
  { key: 'initial_training_tracker', label: 'Initial Training Tracker', url: '/api/kpi/training-tracker-export', filename: 'Initial Training Tracker.xlsx' },
  { key: 'crossover_matrix', label: 'Crossover Matrix', url: '/api/kpi/crossover-matrix-export', filename: 'Crossover Matrix.xlsx' },
  { key: 'analytics_summary', label: 'Analytics Summary' },
];

// Phase 74 §2.1: useSearchParams needs a Suspense boundary for the static
// prerender; the page body is otherwise unchanged. Single mount at /analytics.
// Phase 78 progress-bar idiom shared by the timing sections (Candidates initial /
// upgrade timing; Phase 81 Employees CE processing). Module-level so both views
// use it. `overall` (Phase 81) renders a first "All clearances" row; the bar
// scale is the largest average across every row rendered.
const timingSection = (_d: AnalyticsData, sec: { title: string; rows: { group: string; avgDays: number; count: number }[]; empty: string; overall?: { avgDays: number | null; count: number } }) => {
  const sorted = [...sec.rows].sort((a, b) => b.avgDays - a.avgDays);
  const allRows = sec.overall && sec.overall.avgDays !== null && sec.overall.count > 0
    ? [{ group: 'All clearances', avgDays: sec.overall.avgDays, count: sec.overall.count, overall: true }, ...sorted.map((r) => ({ ...r, overall: false }))]
    : sorted.map((r) => ({ ...r, overall: false }));
  const maxAvg = Math.max(...allRows.map((r) => r.avgDays), 0);
  return (
    <>
      <div className={SECTION_TITLE}><CheckCircle2 className="w-4 h-4 text-[#1E2A45]" /><h2 className="font-heading text-base font-semibold text-[#1E2A45]">{sec.title}</h2></div>
      {allRows.length === 0 ? (
        <div className="flex items-center justify-center h-32 text-gray-400 text-sm">{sec.empty}</div>
      ) : (
        <div className="space-y-3">
          {allRows.map((row) => {
            const pct = maxAvg > 0 ? Math.round((row.avgDays / maxAvg) * 100) : 0;
            return (
              <div key={row.group}>
                <div className="flex items-center justify-between mb-1.5">
                  <span className={`text-sm font-medium ${row.overall ? 'text-[#1E2A45]' : 'text-gray-700'}`}>{row.group}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold tabular-nums text-[#1E2A45]">{fmtDays(row.avgDays)}</span>
                    <span className="text-xs text-gray-400 tabular-nums">days avg · {row.count} completed</span>
                  </div>
                </div>
                <div className="w-full h-1.5 bg-gray-100 rounded-lg overflow-hidden">
                  <div className="h-full rounded-lg transition-all duration-500" style={{ width: `${pct}%`, backgroundColor: row.overall ? '#1E2A45' : categoryHue(CLEARANCE_HUE, row.group) }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};

export default function AnalyticsPage() {
  return (
    <Suspense fallback={null}>
      <AnalyticsPageInner />
    </Suspense>
  );
}

type AnalyticsView = 'candidates' | 'employees';

function AnalyticsPageInner() {
  const { status } = useSession() || {};
  const router = useRouter();
  const searchParams = useSearchParams();
  // Phase 74 §2.1: Candidates | Employees held in the URL (?view=employees) so
  // refresh / back keep it. Default Candidates. Permissions unchanged.
  const view: AnalyticsView = searchParams?.get('view') === 'employees' ? 'employees' : 'candidates';
  const setView = (v: AnalyticsView) => router.replace(v === 'employees' ? '/analytics?view=employees' : '/analytics');
  // Phase 42: effective perms (previewed role defaults under an admin preview).
  const { effectivePerms: perms, realRole, previewRole } = usePreviewRole();
  // Phase 80 §2.5: Arrange is for real admins only — same gate as the Demo Data page;
  // hidden while an admin is previewing another role.
  const canArrange = realRole === 'admin' && !previewRole;
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'fy' | 'custom'>('all');
  const [fyYear, setFyYear] = useState<number | null>(null);
  const [activeQuarter, setActiveQuarter] = useState<number | null>(null);
  const [volumeView, setVolumeView] = useState<'quarter' | 'fy'>('quarter');
  // Phase 79 §1.2: hairline rule under the top band only while it is stuck. A 0px
  // sentinel sits just above the band; once it scrolls out past the top edge the band
  // is pinned. Observed only at lg+ (the band is static below lg).
  // Callback-ref state (not useRef): the page returns null until permissions load, so
  // a mount-time effect would see no sentinel; the effect re-runs once it exists.
  const [sentinelEl, setSentinelEl] = useState<HTMLDivElement | null>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = sentinelEl;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const io = new IntersectionObserver(
      // The band is pulled up 32px over main's lg padding (lg:-mt-8), so it pins once
      // the 1px sentinel (sitting at y=32 when unscrolled) passes y=32 — hence the top
      // rootMargin: unscrolled it still overlaps the shrunken root, so not stuck.
      ([entry]) => setStuck(mq.matches && !entry.isIntersecting && entry.boundingClientRect.top < 40),
      { threshold: [0], rootMargin: '-32px 0px 0px 0px' },
    );
    io.observe(el);
    const onMq = () => { if (!mq.matches) setStuck(false); };
    mq.addEventListener('change', onMq);
    return () => { io.disconnect(); mq.removeEventListener('change', onMq); };
  }, [sentinelEl]);
  const [showVolDropdown, setShowVolDropdown] = useState(false);
  const [exporting, setExporting] = useState(false);
  // Phase 70: single Export menu (popover with one checkbox per export).
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportChecked, setExportChecked] = useState<ExportKey[]>([]);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  // Phase 80 §2: one saved arrangement per view (app_settings analytics_layout.<view>);
  // no row = default (today's arrangement). Read once for both views; sections wait for
  // it so a saved arrangement never flashes through the default first.
  const [layouts, setLayouts] = useState<Record<AnalyticsLayoutView, LayoutItem[]>>({
    candidates: defaultLayout('candidates'),
    employees: defaultLayout('employees'),
  });
  const [layoutsReady, setLayoutsReady] = useState(false);
  const [arranging, setArranging] = useState(false);
  const [draft, setDraft] = useState<LayoutItem[] | null>(null);
  const [savingLayout, setSavingLayout] = useState(false);
  useEffect(() => {
    let cancelled = false;
    Promise.all((['candidates', 'employees'] as const).map(async (v) => {
      try {
        const r = await fetch(`/api/analytics-layout?view=${v}`);
        if (!r.ok) return [v, defaultLayout(v)] as const;
        const j = await r.json();
        return [v, normalizeLayout(v, j.layout)] as const;
      } catch {
        return [v, defaultLayout(v)] as const;
      }
    })).then((pairs) => {
      if (cancelled) return;
      setLayouts({ candidates: pairs[0][1], employees: pairs[1][1] });
      setLayoutsReady(true);
    });
    return () => { cancelled = true; };
  }, []);
  // Switching view leaves arrange mode (the draft belongs to the view it was opened on).
  useEffect(() => { setArranging(false); setDraft(null); }, [view]);
  const activeLayout: LayoutItem[] = arranging && draft ? draft : layouts[view];
  const startArrange = () => { setDraft(layouts[view].map((i) => ({ ...i }))); setArranging(true); };
  const cancelArrange = () => { setArranging(false); setDraft(null); };
  const resetDraft = () => setDraft(defaultLayout(view));
  const moveSection = useCallback((key: string, dir: -1 | 1) => {
    setDraft((d) => {
      if (!d) return d;
      const i = d.findIndex((x) => x.key === key);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= d.length) return d;
      const n = [...d];
      [n[i], n[j]] = [n[j], n[i]];
      return n;
    });
  }, []);
  const setSectionSpan = useCallback((key: string, span: LayoutSpan) => {
    setDraft((d) => (d ? d.map((x) => (x.key === key ? { ...x, span } : x)) : d));
  }, []);
  // Save persists the draft: a non-default draft is PUT; a draft equal to the default
  // clears the saved row (the reset route) so "Reset to default" + Save leaves no row.
  const saveArrange = async () => {
    if (!draft) return;
    setSavingLayout(true);
    try {
      const toDefault = isDefaultLayout(view, draft);
      const r = toDefault
        ? await fetch(`/api/analytics-layout?view=${view}`, { method: 'DELETE' })
        : await fetch('/api/analytics-layout', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ view, layout: draft }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error || 'Could not save layout');
      setLayouts((p) => ({ ...p, [view]: normalizeLayout(view, j.layout) }));
      setArranging(false);
      setDraft(null);
      toast.success(toDefault ? 'Layout reset to default' : 'Layout saved');
    } catch (e: any) {
      toast.error(e?.message || 'Could not save layout');
    } finally {
      setSavingLayout(false);
    }
  };

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) setExportMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setExportMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [exportMenuOpen]);

  const FY_MIN = 20;
  const FY_MAX = 35;

  const FY_QUARTER_LABELS = [
    { q: 1, label: 'Q1', months: 'Oct – Dec' },
    { q: 2, label: 'Q2', months: 'Jan – Mar' },
    { q: 3, label: 'Q3', months: 'Apr – Jun' },
    { q: 4, label: 'Q4', months: 'Jul – Sep' },
  ];

  const getDateRange = useCallback((fy: number | null, q: number | null): { from: string; to: string } => {
    if (fy === null) return { from: '', to: '' };
    const fullYear = 2000 + fy;
    const startYear = fullYear - 1;
    if (q === null) {
      return { from: `${startYear}-10-01`, to: `${fullYear}-09-30` };
    }
    // Phase 80 §1.1: quarter bounds are built as date strings exactly like the
    // full-year branch above — never through a local-midnight Date + toISOString,
    // which shifted from/to one day early in browsers east of UTC. Custom range
    // passes the <input type="date"> strings through untouched (already immune).
    const quarters: Record<number, { from: string; to: string }> = {
      1: { from: `${startYear}-10-01`, to: `${startYear}-12-31` },
      2: { from: `${fullYear}-01-01`, to: `${fullYear}-03-31` },
      3: { from: `${fullYear}-04-01`, to: `${fullYear}-06-30` },
      4: { from: `${fullYear}-07-01`, to: `${fullYear}-09-30` },
    };
    return quarters[q] ?? { from: `${startYear}-10-01`, to: `${fullYear}-09-30` };
  }, []);

  useEffect(() => {
    if (status !== 'authenticated') return; // don't redirect on the transient empty-perms state during session load
    if (!perms.includes('view_analytics')) {
      router.replace('/candidates');
    }
  }, [perms, router, status]);

  const fetchData = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (dateFrom) params.set('from', dateFrom);
    if (dateTo) params.set('to', dateTo);
    fetch(`/api/kpi/analytics?${params.toString()}`)
      .then((r) => r.json())
      .then((d) => setData(d))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [dateFrom, dateTo]);

  useEffect(() => {
    if (perms.includes('view_analytics')) fetchData();
  }, [perms, fetchData]);

  // §7.6a: ONE segmented control — All time | Fiscal year | Custom range
  const selectAllTime = () => { setFilterMode('all'); setFyYear(null); setActiveQuarter(null); setDateFrom(''); setDateTo(''); };
  const switchToFYMode = () => {
    setFilterMode('fy');
    const fy = fyYear ?? 26;
    setFyYear(fy);
    setActiveQuarter(null);
    const range = getDateRange(fy, null);
    setDateFrom(range.from);
    setDateTo(range.to);
  };
  const switchToCustomMode = () => { setFilterMode('custom'); setFyYear(null); setActiveQuarter(null); setDateFrom(''); setDateTo(''); };

  const changeFY = (delta: number) => {
    const current = fyYear ?? 26;
    const next = Math.max(FY_MIN, Math.min(FY_MAX, current + delta));
    setFyYear(next);
    setActiveQuarter(null);
    const range = getDateRange(next, null);
    setDateFrom(range.from);
    setDateTo(range.to);
  };

  const selectQuarter = (q: number | null) => {
    setActiveQuarter(q);
    const range = getDateRange(fyYear, q);
    setDateFrom(range.from);
    setDateTo(range.to);
  };

  const handleDateChange = (field: 'from' | 'to', value: string) => {
    if (field === 'from') setDateFrom(value);
    else setDateTo(value);
  };

  const fyShown = fyYear ?? 26;
  const activeLabel = filterMode === 'fy'
    ? activeQuarter !== null
      ? `FY${fyShown} Q${activeQuarter} (${FY_QUARTER_LABELS[activeQuarter - 1].months})`
      : `FY${fyShown} (Oct ${2000 + fyShown - 1} – Sep ${2000 + fyShown})`
    : filterMode === 'custom' && (dateFrom || dateTo)
      ? `${dateFrom || '∞'} — ${dateTo || '∞'}`
      : 'All time';

  const volumeChartData = useMemo(() => {
    if (!data) return [];
    const source = volumeView === 'quarter' ? data.volumeByQuarter : data.volumeByFY;
    return Object.entries(source)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, count]) => ({ label, count }));
  }, [data, volumeView]);

  const contractChartData = useMemo(() => {
    if (!data) return [];
    return Object.entries(data.volumeByContract)
      .sort(([, a], [, b]) => (b as number) - (a as number))
      .map(([label, count]) => ({ label, count }));
  }, [data]);

  // Phase 74 §2.3d: Contracts (employees) — same 'Unassigned' idiom as the candidate chart.
  // Phase 79 §2.2: both charts list EVERY contract with ≥1 record in scope (no top-8 cap).
  const employeeContractChartData = useMemo(() => {
    if (!data?.employeeView) return [];
    return Object.entries(data.employeeView.byContract)
      .sort(([, a], [, b]) => (b as number) - (a as number))
      .map(([label, count]) => ({ label, count }));
  }, [data]);
  // Phase 74 §2.3e: Most Frequent Actions — employee action events only, top 10.
  const topEmployeeActions = useMemo(() => (data?.employeeView?.actionFrequency || []).slice(0, 10), [data]);

  // Phase 50 §5: fold case/period-only duplicate labels at render time. Counts
  // are summed; avgDaysFromIntake is recombined as a count-weighted mean of the
  // folded rows (the API averages dated tasks only, so this is an approximation
  // when a folded row contains undated tasks). The display label is the spelling
  // of the first-seen row (the API sorts by count desc, so the higher-count
  // spelling wins). The Export 'Tasks' sheet uses the same folded rows (Phase 50 A-2).
  const foldedTasks = useMemo(() => {
    const rows = data?.taskFrequency || [];
    const byKey = new Map<string, { label: string; count: number; avgDaysFromIntake: number | null; weighted: number; weightedCount: number }>();
    for (const t of rows) {
      const key = taskFoldKey(t.label);
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, {
          label: t.label,
          count: t.count,
          avgDaysFromIntake: t.avgDaysFromIntake,
          weighted: t.avgDaysFromIntake !== null ? t.avgDaysFromIntake * t.count : 0,
          weightedCount: t.avgDaysFromIntake !== null ? t.count : 0,
        });
        continue;
      }
      existing.count += t.count;
      if (t.avgDaysFromIntake !== null) {
        existing.weighted += t.avgDaysFromIntake * t.count;
        existing.weightedCount += t.count;
      }
      existing.avgDaysFromIntake = existing.weightedCount > 0 ? Math.round(existing.weighted / existing.weightedCount) : null;
    }
    return Array.from(byKey.values())
      .map(({ label, count, avgDaysFromIntake }) => ({ label, count, avgDaysFromIntake }))
      .sort((a, b) => b.count - a.count);
  }, [data]);

  const topTasks = useMemo(() => foldedTasks.slice(0, 10), [foldedTasks]);

  // Phase 70: "Analytics Summary" — the original client-built workbook, unchanged;
  // only its trigger moved into the Export menu (runner owns the exporting flag).
  const handleExport = async () => {
    if (!data) return;
    {
      const XLSX = await import('xlsx');

      // Summary
      const summary = [
        { Metric: 'Total Candidates', Value: data.overall.totalCandidates },
        { Metric: 'Active', Value: data.overall.activeCount },
        { Metric: 'Complete', Value: data.overall.completeCount },
        { Metric: 'Avg Days to Complete', Value: fmtDays(data.overall.avgDaysToComplete, 'N/A') },
        { Metric: 'Avg Days — Security Training', Value: fmtDays(data.overall.avgDaysSecurityTraining, 'N/A') },
        { Metric: 'Avg Tasks per Candidate', Value: data.overall.avgTasksPerCandidate },
        { Metric: 'Date Range', Value: activeLabel },
      ];

      // §7.8c: record the export in the audit log as a data_access event
      fetch('/api/kpi/analytics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ range: activeLabel }),
      }).catch(() => {});

      const ts = data.timeSeries.map((t) => ({
        Period: formatMonth(t.month),
        'Candidates Added': t.created,
        'Candidates Completed': t.completed,
        'Avg Days to Complete': t.avgDaysToComplete ?? '',
      }));

      const candidates = data.rows.map((r: any) => ({
        Name: r.name,
        Clearance: r.clearanceRequired ?? '',
        Group: r.clearanceGroup,
        Contract: r.contractName ?? '',
        Status: r.status,
        Assignees: r.assignees,
        Added: formatDate(r.createdAt),
        'Completed On': r.clearedAt ? formatDate(r.clearedAt) : '',
        'Days to Complete': r.daysToComplete ?? '',
        'Days Active': r.daysActive ?? '',
        'Tasks Done': r.taskCount,
        'Docs Received': r.docsReceived,
      }));

      const tasks = foldedTasks.map((t) => ({
        Task: t.label,
        'Times Completed': t.count,
        'Avg Days from Intake': t.avgDaysFromIntake ?? '',
      }));

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary), 'Summary');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(ts), 'Monthly Throughput');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(candidates), 'Candidates');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(tasks), 'Tasks');

      const dateLabel = (dateFrom || dateTo) ? `_${dateFrom || 'start'}_to_${dateTo || 'now'}` : '_all_time';
      XLSX.writeFile(wb, `ClearTrack_Analytics${dateLabel}.xlsx`);
    }
  };

  if (!perms.includes('view_analytics')) return null;


  // Phase 70: server-built exports are fetched so a failure (403/500) can be
  // surfaced per item instead of silently navigating to an error body.
  const downloadServerExport = async (url: string, filename: string) => {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  };

  const runExport = async (key: ExportKey) => {
    const item = EXPORT_ITEMS.find((i) => i.key === key)!;
    if (item.url) return downloadServerExport(item.url, item.filename!);
    return handleExport();
  };

  // Phase 70: run every checked export one after another; one failure does not
  // block the rest and each failure is surfaced by name.
  const handleExportSelected = async () => {
    if (!data || exportChecked.length === 0) return;
    const queue = EXPORT_ITEMS.filter((i) => exportChecked.includes(i.key));
    setExportMenuOpen(false);
    setExporting(true);
    const failed: string[] = [];
    try {
      for (const item of queue) {
        try {
          await runExport(item.key);
        } catch (e) {
          console.error(`Export failed: ${item.label}`, e);
          failed.push(item.label);
          toast.error(`${item.label} export failed.`);
        }
      }
    } finally {
      setExporting(false);
    }
    if (failed.length === 0) setExportChecked([]);
  };

  const toggleExport = (key: ExportKey) =>
    setExportChecked((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

  // Phase 80 §2.1: Candidates section renderers keyed by the registry (lib/analytics-layout).
  // Bodies are the Phase 52–79 sections verbatim; only the per-row grids around them are
  // gone — ArrangedGrid places each in the saved order/width. KEY IS IDENTITY.
  const candidateRenderers: Record<string, (d: AnalyticsData) => React.ReactNode> = {
    throughput: (data) => (
      <>
      <div className={SECTION_TITLE}>
        <TrendingUp className="w-4 h-4 text-[#1E2A45]" />
        <h2 className="font-heading text-base font-semibold text-[#1E2A45]">Pipeline Throughput</h2>
        <span className="ml-auto text-xs text-gray-400">candidates added vs completed per month</span>
      </div>
      {data.timeSeries.length < 2 ? (
        <div className="flex items-center justify-center h-32 text-gray-400 text-sm">
          <div className="text-center">
            <Timer className="w-10 h-10 mx-auto mb-2 text-gray-300" />
            <p>Need at least 2 months of data to show trends</p>
          </div>
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={260}>
          <LineChart data={data.timeSeries} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#F3F4F6" />
            <XAxis dataKey="month" tickFormatter={formatMonth} tick={{ fontSize: 12, fill: CONTEXT_GRAY }} axisLine={{ stroke: '#E5E7EB' }} />
            <YAxis yAxisId="left" tick={{ fontSize: 12, fill: CONTEXT_GRAY }} axisLine={{ stroke: '#E5E7EB' }} allowDecimals={false} />
            <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 12, fill: CONTEXT_GRAY }} axisLine={{ stroke: '#E5E7EB' }} label={{ value: 'Days', angle: 90, position: 'insideRight', style: { fontSize: 12, fill: CONTEXT_GRAY } }} />
            <Tooltip content={<TooltipBox />} />
            <Legend verticalAlign="top" height={36} iconType="circle" wrapperStyle={{ fontSize: 12 }} />
            <Line yAxisId="left" type="monotone" dataKey="created" name="Added" stroke={NAVY} strokeWidth={2} dot={{ fill: NAVY, r: 3 }} activeDot={{ r: 5 }} />
            <Line yAxisId="left" type="monotone" dataKey="completed" name="Completed" stroke={COMPLETION_GREEN} strokeWidth={2} dot={{ fill: COMPLETION_GREEN, r: 3 }} activeDot={{ r: 5 }} />
            <Line yAxisId="right" type="monotone" dataKey="avgDaysToComplete" name="Avg Days to Complete" stroke={CONTEXT_GRAY} strokeWidth={1.5} strokeDasharray="5 3" dot={{ fill: CONTEXT_GRAY, r: 3 }} connectNulls />
          </LineChart>
        </ResponsiveContainer>
      )}
      </>
    ),
    clearance: (data) => (
      <>
      <div className={SECTION_TITLE}>
        <Timer className="w-4 h-4 text-[#1E2A45]" />
        <h2 className="font-heading text-base font-semibold text-[#1E2A45]">By Clearance Type</h2>
      </div>
      <div className="space-y-3">
        {Object.entries(data.volumeByClearance).sort(([, a], [, b]) => (b as number) - (a as number)).map(([type, count]) => {
          const total = data.overall.totalCandidates || 1;
          const pct = Math.round(((count as number) / total) * 100);
          return (
            <div key={type}>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-sm font-medium text-gray-700">{type}</span>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold tabular-nums text-[#1E2A45]">{count as number}</span>
                  <span className="text-xs text-gray-400 tabular-nums">({pct}%)</span>
                </div>
              </div>
              <div className="w-full h-1.5 bg-gray-100 rounded-lg overflow-hidden">
                <div className="h-full rounded-lg transition-all duration-500" style={{ width: `${pct}%`, backgroundColor: categoryHue(CLEARANCE_HUE, type) }} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-4 pt-3 border-t border-gray-200/70 flex justify-between text-sm">
        <span className="text-gray-500">Total Candidates</span>
        <span className="font-bold text-[#1E2A45] tabular-nums">{data.overall.totalCandidates}</span>
      </div>
      </>
    ),
    volume: () => (
      <>
      <div className={`${SECTION_TITLE} flex-wrap content-start gap-y-2`}>
        <BarChart3 className="w-4 h-4 text-[#1E2A45]" />
        <h2 className="font-heading text-base font-semibold text-[#1E2A45]">Candidate Volume</h2>
        <div className="ml-auto pl-6 relative">
          <button onClick={() => setShowVolDropdown(!showVolDropdown)} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-gray-200/70 hover:bg-gray-50 transition-all">
            <Calendar className="w-3.5 h-3.5 text-gray-400" />
            {volumeView === 'quarter' ? 'By Quarter' : 'By Fiscal Year'}
            <ChevronDown className="w-3 h-3 text-gray-400" />
          </button>
          {showVolDropdown && (
            <div className="absolute right-0 top-full mt-1 bg-white rounded-lg border border-gray-200/70 py-1 z-10 min-w-[140px]">
              <button onClick={() => { setVolumeView('quarter'); setShowVolDropdown(false); }} className={`w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 ${volumeView === 'quarter' ? 'font-semibold text-[#1E2A45]' : 'text-gray-600'}`}>By Quarter</button>
              <button onClick={() => { setVolumeView('fy'); setShowVolDropdown(false); }} className={`w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 ${volumeView === 'fy' ? 'font-semibold text-[#1E2A45]' : 'text-gray-600'}`}>By Fiscal Year</button>
            </div>
          )}
        </div>
      </div>
      {volumeChartData.length === 0 ? (
        <div className="flex items-center justify-center h-40 text-gray-400 text-sm">No volume data</div>
      ) : (
        <ResponsiveContainer width="100%" height={230}>
          <BarChart data={volumeChartData} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#F3F4F6" />
            <XAxis dataKey="label" tick={{ fontSize: 11, fill: CONTEXT_GRAY }} axisLine={{ stroke: '#E5E7EB' }} />
            <YAxis tick={{ fontSize: 11, fill: CONTEXT_GRAY }} axisLine={{ stroke: '#E5E7EB' }} allowDecimals={false} />
            <Tooltip content={<TooltipBox />} />
            <Bar dataKey="count" name="Candidates" fill={NAVY} />
          </BarChart>
        </ResponsiveContainer>
      )}
      </>
    ),
    contracts: () => (
      <>
      <div className={SECTION_TITLE}><BarChart3 className="w-4 h-4 text-[#1E2A45]" /><h2 className="font-heading text-base font-semibold text-[#1E2A45]">Contracts</h2></div>
      {contractChartData.length === 0 ? (
        <div className="flex items-center justify-center h-32 text-gray-400 text-sm">No contracts</div>
      ) : (
        <ResponsiveContainer width="100%" height={contractChartHeight(contractChartData.length)}>
          <BarChart data={contractChartData} layout="vertical" margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#F3F4F6" />
            <XAxis type="number" tick={{ fontSize: 11, fill: CONTEXT_GRAY }} axisLine={{ stroke: '#E5E7EB' }} allowDecimals={false} />
            {/* Phase 62: 11px/100px wrapping ticks → 13px one-line ticks in a 190px gutter (ContractTick). */}
            <YAxis type="category" dataKey="label" tick={<ContractTick />} axisLine={{ stroke: '#E5E7EB' }} width={CONTRACT_LABEL_W} interval={0} />
            <Tooltip content={<TooltipBox />} />
            <Bar dataKey="count" name="Candidates" fill={NAVY} />
          </BarChart>
        </ResponsiveContainer>
      )}
      </>
    ),
    initial_timing: (data) => timingSection(data, { title: 'Average Days for Initial Clearance', rows: data.initialClearanceTiming ?? [], empty: 'No completed initial clearances in this range' }),
    upgrade_timing: (data) => timingSection(data, { title: 'Average Days for Clearance Upgrade', rows: data.upgradeClearanceTiming ?? [], empty: 'No completed clearance upgrades in this range' }),
    tasks: (data) => (
      <>
      <div className={SECTION_TITLE}><ClipboardList className="w-4 h-4 text-[#1E2A45]" /><h2 className="font-heading text-base font-semibold text-[#1E2A45]">Most Frequent Tasks</h2><span className="ml-auto text-xs text-gray-400 tabular-nums">{foldedTasks.length} distinct tasks logged{(data.taskStats?.excludedPreIntake ?? 0) > 0 ? ` · ${data.taskStats!.excludedPreIntake} excluded (dated before intake)` : ''}</span></div>
      {topTasks.length === 0 ? (
        <div className="flex items-center justify-center h-40 text-gray-400 text-sm">No tasks have been checked off yet</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200/70">
                <th className="text-left py-2.5 px-3 first:pl-0 text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Task</th>
                <th className="text-center py-2.5 px-3 text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Times Completed</th>
                <th className="text-center py-2.5 px-3 text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Avg Days from Intake</th>
                <th className="py-2.5 px-3 w-1/3"></th>
              </tr>
            </thead>
            <tbody>
              {topTasks.map((t) => {
                const maxCount = topTasks[0]?.count || 1;
                const pct = Math.round((t.count / maxCount) * 100);
                return (
                  <tr key={t.label} className="border-b border-gray-200/70">
                    <td className="py-2.5 px-3 first:pl-0 font-medium text-gray-700">{displayMilestoneLabel(t.label)}</td>
                    <td className="py-2.5 px-3 text-center font-bold text-[#1E2A45] tabular-nums">{t.count}</td>
                    <td className="py-2.5 px-3 text-center">
                      {t.avgDaysFromIntake !== null ? <span className="font-semibold text-[#1E2A45] tabular-nums">{t.avgDaysFromIntake}</span> : <span className="text-gray-300">—</span>}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="w-full h-1.5 bg-gray-100 rounded-lg overflow-hidden">
                        <div className="h-full rounded-lg bg-[#1E2A45]" style={{ width: `${pct}%` }} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      </>
    ),
    processing_type: (data) => (
      <>
      <div className={SECTION_TITLE}><RefreshCw className="w-4 h-4 text-[#1E2A45]" /><h2 className="font-heading text-base font-semibold text-[#1E2A45]">Volume by Processing Type</h2></div>
      {(!data.volumeByProcessingType || Object.keys(data.volumeByProcessingType).length === 0) ? (
        <div className="flex items-center justify-center h-32 text-gray-400 text-sm">No processing type data</div>
      ) : (
        <div className="space-y-3">
          {Object.entries(data.volumeByProcessingType).sort(([, a], [, b]) => (b as number) - (a as number)).map(([type, count]) => {
            const total = data.overall.totalCandidates || 1;
            const pct = Math.round(((count as number) / total) * 100);
            return (
              <div key={type}>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-sm font-medium text-gray-700">{type}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-[#1E2A45] tabular-nums">{count as number}</span>
                    <span className="text-xs text-gray-400 tabular-nums">{pct}%</span>
                  </div>
                </div>
                <div className="w-full h-1.5 bg-gray-100 rounded-lg overflow-hidden">
                  <div className="h-full rounded-lg transition-all duration-500" style={{ width: `${pct}%`, backgroundColor: categoryHue(PROCESSING_HUE, type) }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
      </>
    ),
  };

  return (
    <AppLayout bgColor="#FFFFFF">
      {/* Phase 50 §1: full-bleed. AppLayout's <main> pads every page (p-4 / sm:p-6 /
          lg:p-8); the negative margins cancel that here only, then px-4 re-adds a
          16px gutter on every breakpoint so cards never touch the viewport edge.
          tabular-nums on the wrapper is inherited by every figure, chart tick included. */}
      <div className="-mx-4 sm:-mx-6 lg:-mx-8 px-4 tabular-nums">
        {/* Phase 79 §1.2: the title row + filter/KPI band stick to the top of the viewport
            at lg+ (window scroll; AppLayout <main> is not a scroll container). The band
            re-covers the page gutter (-mx-4 px-4) and main's lg top padding (-mt-[33px] pt-8:
            32px padding + the 1px sentinel, whose -mb-px collapses into this margin)
            so nothing scrolls past beside or above it. z-20 sits above chart content and
            chart tooltips; the Export popover lives inside the band so it stays on top.
            Hairline bottom rule only while stuck (sentinel observer). Below lg: static. */}
        <div ref={setSentinelEl} aria-hidden="true" className="h-px -mb-px" />
        <div
          data-testid="analytics-sticky-band"
          data-stuck={stuck ? 'true' : 'false'}
          className={`bg-white -mx-4 px-4 lg:sticky lg:top-0 lg:z-20 lg:-mt-[33px] lg:pt-8 ${stuck ? 'lg:border-b lg:border-gray-200/70' : ''}`}
        >
        <PageHeader
          title="Clearance Processing Analytics"
          subtitle={/* Phase 79 §1.1: dropped below 1340px — the title row then holds the toggle
                       without truncating the title (sidebar 240 + gutters leave ~1060px). */
                    <span className={arranging ? 'hidden' : 'hidden min-[1340px]:inline'}>Throughput, completion time, and workload based on your candidate pipeline</span>}
          afterTitle={
            /* Phase 74 §2.1 / Phase 79 §1.1: Candidates | Employees segmented control on
               the title row, directly after the title — same pill idiom/tokens as the date
               filter; visible to every role that can view analytics (outside the
               export_data-gated header actions). */
            <div className="flex items-center self-center" data-testid="analytics-view-toggle">
              <div className="flex items-center bg-gray-100 rounded-lg p-0.5 flex-shrink-0" role="tablist" aria-label="Analytics view">
                <button role="tab" aria-selected={view === 'candidates'} onClick={() => setView('candidates')} className={`px-3 py-1.5 rounded-lg text-[11px] font-bold tracking-wide transition-all ${view === 'candidates' ? 'bg-[#1E2A45] text-white' : 'text-gray-500 hover:text-gray-700'}`}>Candidates</button>
                <button role="tab" aria-selected={view === 'employees'} onClick={() => setView('employees')} className={`px-3 py-1.5 rounded-lg text-[11px] font-bold tracking-wide transition-all ${view === 'employees' ? 'bg-[#1E2A45] text-white' : 'text-gray-500 hover:text-gray-700'}`}>Employees</button>
              </div>
            </div>
          }
          actions={(canArrange || perms.includes('export_data')) ? (
            <div className="flex items-center gap-2">
            {/* Phase 80 §2.5: Arrange (real admins only). In arrange mode the title row
                holds Reset to default / Cancel / Save; nothing persists until Save. */}
            {canArrange && !arranging && (
              <button
                type="button"
                data-testid="analytics-arrange"
                onClick={startArrange}
                disabled={loading || !data || !layoutsReady}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-gray-200/70 text-[13px] font-medium text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <LayoutGrid className="w-4 h-4 text-[#1E2A45]" />
                Arrange
              </button>
            )}
            {canArrange && arranging && (
              <div className="flex items-center gap-2" role="group" aria-label="Arrange layout" data-testid="analytics-arrange-bar">
                <span className="text-xs text-gray-400 hidden sm:inline">Arranging {view === 'employees' ? 'Employees' : 'Candidates'}</span>
                <button type="button" data-testid="arrange-reset" onClick={resetDraft} disabled={savingLayout} className="h-8 px-3 rounded-lg border border-gray-200/70 text-[13px] font-medium text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50">Reset to default</button>
                <button type="button" data-testid="arrange-cancel" onClick={cancelArrange} disabled={savingLayout} className="h-8 px-3 rounded-lg border border-gray-200/70 text-[13px] font-medium text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50">Cancel</button>
                <PrimaryButton onClick={saveArrange} disabled={savingLayout} data-testid="arrange-save">{savingLayout ? 'Saving…' : 'Save'}</PrimaryButton>
              </div>
            )}
            {perms.includes('export_data') && (
            /* Phase 70: one Export button → popover menu (same idiom/tokens as the
               Candidate Volume selector). Disabled until page data has loaded. */
            <div ref={exportMenuRef} className="relative">
              <PrimaryButton
                onClick={() => setExportMenuOpen((o) => !o)}
                disabled={exporting || !data}
                className="pr-2.5"
                aria-haspopup="menu"
                aria-expanded={exportMenuOpen}
                aria-controls="analytics-export-menu"
              >
                <Download className="w-4 h-4" />
                {exporting ? 'Exporting…' : 'Export'}
                <ChevronDown className={`w-3.5 h-3.5 opacity-80 transition-transform ${exportMenuOpen ? 'rotate-180' : ''}`} />
              </PrimaryButton>
              {exportMenuOpen && (
                <div
                  id="analytics-export-menu"
                  role="menu"
                  aria-label="Export"
                  className="absolute right-0 top-full mt-1 bg-white rounded-lg border border-gray-200/70 shadow-md py-1 z-20 min-w-[224px]"
                >
                  {EXPORT_ITEMS.map((item) => {
                    const checked = exportChecked.includes(item.key);
                    return (
                      <label
                        key={item.key}
                        role="menuitemcheckbox"
                        aria-checked={checked}
                        className="flex items-center gap-2.5 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 cursor-pointer select-none"
                      >
                        <input
                          type="checkbox"
                          className="w-3.5 h-3.5 rounded border-gray-300 text-[#1E2A45] accent-[#1E2A45] focus:ring-[#1E2A45]"
                          checked={checked}
                          onChange={() => toggleExport(item.key)}
                        />
                        <span className={checked ? 'font-semibold text-[#1E2A45]' : ''}>{item.label}</span>
                      </label>
                    );
                  })}
                  <div className="border-t border-gray-200/70 mt-1 pt-1 px-2">
                    <button
                      type="button"
                      onClick={handleExportSelected}
                      disabled={exportChecked.length === 0 || exporting}
                      className="w-full h-8 rounded-lg bg-[#1E2A45] text-white text-[13px] font-medium hover:bg-[#2a3a5a] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Export selected
                    </button>
                  </div>
                </div>
              )}
            </div>
            )}
            </div>
          ) : undefined}
        />

        {view === 'employees' ? (
          <EmployeesBand data={data} loading={loading} />
        ) : (
        /* Filter + KPI strip side by side */
        <div className="grid grid-cols-1 xl:grid-cols-5 gap-x-10 gap-y-4 items-center pb-[17px] mb-2">
        <div className="xl:col-span-2">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <Filter className="w-4 h-4 text-gray-400 flex-shrink-0" />
              <div className="flex items-center bg-gray-100 rounded-lg p-0.5 flex-shrink-0">
                <button onClick={selectAllTime} className={`px-3 py-1.5 rounded-lg text-[11px] font-bold tracking-wide transition-all ${filterMode === 'all' ? 'bg-[#1E2A45] text-white' : 'text-gray-500 hover:text-gray-700'}`}>All time</button>
                <button onClick={switchToFYMode} className={`px-3 py-1.5 rounded-lg text-[11px] font-bold tracking-wide transition-all ${filterMode === 'fy' ? 'bg-[#1E2A45] text-white' : 'text-gray-500 hover:text-gray-700'}`}>Fiscal year{filterMode === 'fy' ? ` · FY${fyShown}` : ''}</button>
                <button onClick={switchToCustomMode} className={`px-3 py-1.5 rounded-lg text-[11px] font-bold tracking-wide transition-all ${filterMode === 'custom' ? 'bg-[#1E2A45] text-white' : 'text-gray-500 hover:text-gray-700'}`}>Custom range</button>
              </div>
              <span className="ml-auto px-3 py-1.5 rounded-lg border border-gray-200/70 text-[11px] font-semibold text-gray-500 flex-shrink-0">{activeLabel}</span>
            </div>

            {filterMode === 'fy' && (
              <div className="flex items-center gap-2 flex-wrap">
                <div className="flex items-center bg-gray-100 rounded-lg flex-shrink-0">
                  <button onClick={() => changeFY(-1)} className="p-1.5 text-gray-400 hover:text-gray-700 transition-colors disabled:opacity-30" disabled={fyShown <= FY_MIN}><ChevronDown className="w-3.5 h-3.5 rotate-90" /></button>
                  <div className="px-2.5 py-1 text-[12px] font-bold tracking-wide select-none min-w-[44px] text-center rounded-lg bg-[#1E2A45] text-white">FY{fyShown}</div>
                  <button onClick={() => changeFY(1)} className="p-1.5 text-gray-400 hover:text-gray-700 transition-colors disabled:opacity-30" disabled={fyShown >= FY_MAX}><ChevronDown className="w-3.5 h-3.5 -rotate-90" /></button>
                </div>
                <div className="w-px h-5 bg-gray-200 flex-shrink-0" />
                <div className="flex items-center bg-gray-100 rounded-lg p-0.5 flex-shrink-0">
                  <button onClick={() => selectQuarter(null)} className={`px-2.5 py-1 rounded-lg text-[11px] font-bold tracking-wide transition-all ${activeQuarter === null ? 'bg-[#1E2A45] text-white' : 'text-gray-500 hover:text-gray-700'}`}>Full Year</button>
                  {FY_QUARTER_LABELS.map(({ q, label, months }) => (
                    <button key={q} onClick={() => selectQuarter(q)} title={months} className={`px-2.5 py-1 rounded-lg text-[11px] font-bold tracking-wide transition-all whitespace-nowrap ${activeQuarter === q ? 'bg-[#1E2A45] text-white' : 'text-gray-500 hover:text-gray-700'}`}>{label} <span className={`font-normal ${activeQuarter === q ? 'text-white/60' : 'text-gray-400'}`}>({months})</span></button>
                  ))}
                </div>
              </div>
            )}

            {filterMode === 'custom' && (
              <div className="flex items-center gap-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <label className="text-xs text-gray-500 font-medium">From</label>
                  <input type="date" value={dateFrom} onChange={(e) => handleDateChange('from', e.target.value)} className="px-2.5 py-1.5 border border-gray-200/70 rounded-lg text-sm focus:border-[#1E2A45] outline-none transition-all w-[140px]" />
                </div>
                <span className="text-gray-300 text-sm">—</span>
                <div className="flex items-center gap-1.5">
                  <label className="text-xs text-gray-500 font-medium">To</label>
                  <input type="date" value={dateTo} onChange={(e) => handleDateChange('to', e.target.value)} className="px-2.5 py-1.5 border border-gray-200/70 rounded-lg text-sm focus:border-[#1E2A45] outline-none transition-all w-[140px]" />
                </div>
                {(dateFrom || dateTo) && (
                  <button onClick={() => { setDateFrom(''); setDateTo(''); }} className="px-3 py-1.5 text-gray-400 hover:text-gray-600 text-xs font-medium transition-all">Clear</button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* KPI Summary — beside the filters */}
        <div className="xl:col-span-3">
          {!loading && data && data.overall.totalCandidates > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-gray-200/70">
              <div className="py-2 sm:pr-4">
                <div className="flex items-center gap-2 mb-1"><Users className="w-4 h-4 text-gray-400" /><p className="text-[11px] uppercase tracking-wider font-semibold text-gray-400">Total Candidates</p></div>
                <p className="font-heading text-3xl font-bold tabular-nums text-[#1E2A45]">{data.overall.totalCandidates}</p>
                <p className="text-xs text-gray-400 mt-0.5">{data.overall.activeCount} active · {data.overall.completeCount} complete</p>
              </div>
              <div className="py-2 sm:px-4">
                <div className="flex items-center gap-2 mb-1"><CheckCircle2 className="w-4 h-4 text-gray-400" /><p className="text-[11px] uppercase tracking-wider font-semibold text-gray-400">Avg Days to Complete</p></div>
                <p className="font-heading text-3xl font-bold tabular-nums text-[#1E2A45]">{fmtDays(data.overall.avgDaysToComplete)}</p>
                <p className="text-xs text-gray-400 mt-0.5">from intake to complete · {data.overall.completeCount} completed</p>
              </div>
              <div className="py-2 sm:px-4">
                <div className="flex items-center gap-2 mb-1"><Timer className="w-4 h-4 text-gray-400" /><p className="text-[11px] uppercase tracking-wider font-semibold text-gray-400">Avg Days — Security Training</p></div>
                <p className="font-heading text-3xl font-bold tabular-nums text-[#1E2A45]">{fmtDays(data.overall.avgDaysSecurityTraining)}</p>
                <p className="text-xs text-gray-400 mt-0.5">sent → completed · {data.overall.securityTrainingCount ?? 0} candidates</p>
              </div>
              <div className="py-2 sm:pl-4">
                <div className="flex items-center gap-2 mb-1"><ClipboardList className="w-4 h-4 text-gray-400" /><p className="text-[11px] uppercase tracking-wider font-semibold text-gray-400">Avg Tasks / Candidate</p></div>
                <p className="font-heading text-3xl font-bold tabular-nums text-[#1E2A45]">{data.overall.avgTasksPerCandidate}</p>
                <p className="text-xs text-gray-400 mt-0.5">milestones checked off</p>
              </div>
            </div>
          )}
        </div>
        </div>
        )}
        </div>

        {view === 'employees' ? (
          <EmployeesView
            data={data}
            loading={loading || !layoutsReady}
            contractChartData={employeeContractChartData}
            topActions={topEmployeeActions}
            layout={activeLayout}
            arranging={arranging}
            onMove={moveSection}
            onSpan={setSectionSpan}
          />
        ) : (
        <>
        {loading || !layoutsReady ? (
          <div className="space-y-8 mt-8">
            <div className="h-24 bg-black/[0.03] rounded-lg animate-pulse" />
            <div className="h-80 bg-black/[0.03] rounded-lg animate-pulse" />
          </div>
        ) : !data || data.overall.totalCandidates === 0 ? (
          <div className="py-24 text-center">
            <BarChart3 className="w-12 h-12 mx-auto text-gray-300 mb-3" />
            <p className="text-gray-500 text-sm">No candidates in this date range</p>
            <p className="text-xs text-gray-400 mt-1">Adjust the filter or add candidates to see analytics</p>
          </div>
        ) : (
          /* Phase 80 §2: one 6-column grid; default order/widths reproduce the Phase 78/79
             rows exactly (Throughput 4 + Clearance 2 · Volume 2 + Contracts 4 · Initial 3 +
             Upgrade 3 · Tasks 3 + Processing Type 3). */
          <ArrangedGrid
            view="candidates"
            layout={activeLayout}
            arranging={arranging}
            onMove={moveSection}
            onSpan={setSectionSpan}
            render={(key) => candidateRenderers[key]?.(data) ?? null}
          />
        )}
        </>
        )}
      </div>
    </AppLayout>
  );
}


// Phase 74 §2.3: EMPLOYEES view. All-time scope (date filter controls hidden,
// "All time" chip shown), non-deleted employee records only. Built from the
// page's existing idioms and tokens — KPI strip, section rule/title, clearance
// bars, Top Contracts bar chart, Most Frequent Tasks table — no new colours,
// cards or shadows. Export menu / handleExport are untouched by this view.
// Phase 79 §1.3: the Employees top band ("All time" chip + four tiles) is rendered
// inside the shared sticky wrapper, separately from the EmployeesView body.
// Phase 80 §2: the arranged grid shared by both views. One 6-column grid at lg+ (single
// column below), sections in `layout` order at their saved width. In arrange mode each
// section gets a toolbar — Earlier / Later and a Third | Half | Two-thirds | Full width
// control with options below the section's minSpan disabled — rendered in the 40px
// whitespace above the section rule (h-10 -mb-10), so geometry is untouched. Native
// buttons → keyboard operable; instrument tokens only (navy, gray-100 pills, hairlines).
const SECTION_TESTID: Record<AnalyticsLayoutView, (key: string) => string> = {
  candidates: (key) => (key === 'initial_timing' || key === 'upgrade_timing' ? `cand-section-${key.replace('_timing', '')}-timing` : `cand-section-${key}`),
  employees: (key) => `emp-section-${key}`,
};
function ArrangedGrid({ view, layout, arranging, onMove, onSpan, render }: {
  view: AnalyticsLayoutView;
  layout: LayoutItem[];
  arranging: boolean;
  onMove: (key: string, dir: -1 | 1) => void;
  onSpan: (key: string, span: LayoutSpan) => void;
  render: (key: string) => React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-6 gap-x-8 mb-4" data-testid={`analytics-grid-${view}`} data-arranging={arranging ? 'true' : 'false'}>
      {layout.map((item, idx) => {
        const meta = sectionMeta(view, item.key);
        if (!meta) return null;
        const content = render(item.key);
        if (content === null) return null;
        return (
          <section
            key={item.key}
            data-testid={SECTION_TESTID[view](item.key)}
            data-section-key={item.key}
            data-span={item.span}
            className={`min-w-0 ${COL_SPAN[item.span]} ${arranging ? 'rounded-lg outline outline-1 outline-dashed outline-gray-300 outline-offset-4' : ''}`}
          >
            {arranging && (
              <div className="h-10 -mb-10 relative z-10 flex items-center justify-end gap-2" role="group" aria-label={`Arrange ${meta.title}`}>
                <span className="mr-auto text-[11px] font-semibold text-gray-400 uppercase tracking-wider truncate">{meta.title}</span>
                <div className="flex items-center bg-gray-100 rounded-lg p-0.5 flex-shrink-0" role="group" aria-label={`${meta.title} width`}>
                  {LAYOUT_SPANS.map((sp) => {
                    const allowed = sp >= meta.minSpan;
                    const active = item.span === sp;
                    return (
                      <button
                        key={sp}
                        type="button"
                        data-testid={`arrange-span-${item.key}-${sp}`}
                        aria-pressed={active}
                        aria-label={`${meta.title}: ${SPAN_LABELS[sp]} width`}
                        disabled={!allowed}
                        onClick={() => allowed && onSpan(item.key, sp)}
                        className={`px-2 py-1 rounded-lg text-[11px] font-bold tracking-wide transition-all ${active ? 'bg-[#1E2A45] text-white' : 'text-gray-500 hover:text-gray-700'} disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-gray-500`}
                      >
                        {SPAN_LABELS[sp]}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  <button type="button" data-testid={`arrange-earlier-${item.key}`} aria-label={`Move ${meta.title} earlier`} disabled={idx === 0} onClick={() => onMove(item.key, -1)} className="inline-flex items-center gap-1 h-7 px-2 rounded-lg border border-gray-200/70 text-[11px] font-bold text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"><ChevronUp className="w-3.5 h-3.5" />Earlier</button>
                  <button type="button" data-testid={`arrange-later-${item.key}`} aria-label={`Move ${meta.title} later`} disabled={idx === layout.length - 1} onClick={() => onMove(item.key, 1)} className="inline-flex items-center gap-1 h-7 px-2 rounded-lg border border-gray-200/70 text-[11px] font-bold text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">Later<ChevronDown className="w-3.5 h-3.5" /></button>
                </div>
              </div>
            )}
            {content}
          </section>
        );
      })}
    </div>
  );
}

function EmployeesBand({ data, loading }: { data: AnalyticsData | null; loading: boolean }) {
  const ev = data?.employeeView;
  return (
      <div className="grid grid-cols-1 xl:grid-cols-5 gap-x-10 gap-y-4 items-center pb-[17px] mb-2">
        <div className="xl:col-span-2">
          <div className="flex items-center gap-3">
            <Filter className="w-4 h-4 text-gray-400 flex-shrink-0" />
            <span className="ml-auto px-3 py-1.5 rounded-lg border border-gray-200/70 text-[11px] font-semibold text-gray-500 flex-shrink-0">All time</span>
          </div>
        </div>
        <div className="xl:col-span-3">
          {!loading && ev && ev.totalEmployees > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-gray-200/70" data-testid="emp-kpi-strip">
              <div className="py-2 sm:pr-4">
                <div className="flex items-center gap-2 mb-1"><Users className="w-4 h-4 text-gray-400" /><p className="text-[11px] uppercase tracking-wider font-semibold text-gray-400">Total Employees</p></div>
                <p className="font-heading text-3xl font-bold tabular-nums text-[#1E2A45]">{ev.totalEmployees}</p>
                <p className="text-xs text-gray-400 mt-0.5">{ev.employeesWithOpenCycle} with an open eApp cycle</p>
              </div>
              <div className="py-2 sm:px-4">
                <div className="flex items-center gap-2 mb-1"><RefreshCw className="w-4 h-4 text-gray-400" /><p className="text-[11px] uppercase tracking-wider font-semibold text-gray-400">eApp Cycles</p></div>
                <p className="font-heading text-3xl font-bold tabular-nums text-[#1E2A45]">{ev.cycles.total}</p>
                <p className="text-xs text-gray-400 mt-0.5">{ev.cycles.open} open · {ev.cycles.closed} closed</p>
              </div>
              <div className="py-2 sm:px-4">
                <div className="flex items-center gap-2 mb-1"><Timer className="w-4 h-4 text-gray-400" /><p className="text-[11px] uppercase tracking-wider font-semibold text-gray-400">Avg Days — SOSi Review</p></div>
                <p className="font-heading text-3xl font-bold tabular-nums text-[#1E2A45]">{fmtDays(ev.avgSosiReview.days)}</p>
                <p className="text-xs text-gray-400 mt-0.5">initiated → submitted to gov · {ev.avgSosiReview.cycles} cycles</p>
              </div>
              <div className="py-2 sm:pl-4">
                <div className="flex items-center gap-2 mb-1"><CheckCircle2 className="w-4 h-4 text-gray-400" /><p className="text-[11px] uppercase tracking-wider font-semibold text-gray-400">Avg Days — Gov Processing</p></div>
                <p className="font-heading text-3xl font-bold tabular-nums text-[#1E2A45]">{fmtDays(ev.avgGovProcessing.days)}</p>
                <p className="text-xs text-gray-400 mt-0.5">submitted to gov → complete · {ev.avgGovProcessing.cycles} cycles</p>
              </div>
            </div>
          )}
        </div>
      </div>
  );
}

function EmployeesView({ data, loading, contractChartData, topActions, layout, arranging, onMove, onSpan }: {
  data: AnalyticsData | null;
  loading: boolean;
  contractChartData: { label: string; count: number }[];
  topActions: { label: string; count: number }[];
  layout: LayoutItem[];
  arranging: boolean;
  onMove: (key: string, dir: -1 | 1) => void;
  onSpan: (key: string, span: LayoutSpan) => void;
}) {
  const ev = data?.employeeView;
  // Phase 80 §2.1: Employees section renderers keyed by the registry. `cycles` renders
  // nothing (section omitted) when employeeAnalytics is absent, as before.
  const renderers: Record<string, (d: AnalyticsData, e: NonNullable<AnalyticsData['employeeView']>) => React.ReactNode> = {
    // Phase 81: Average Days for CE Processing (same bar idiom as the Candidates timing sections).
    ce_processing: (data) => timingSection(data, { title: 'Average Days for CE Processing', rows: data.ceProcessingTiming?.groups ?? [], overall: data.ceProcessingTiming?.overall, empty: 'No completed CE submissions yet' }),
    cycles: (data) => data.employeeAnalytics ? (
      <>
      <div className={`${SECTION_TITLE} mb-1`}>
        <Users className="w-4 h-4 text-[#1E2A45]" />
        <h2 className="font-heading text-base font-semibold text-[#1E2A45]">Employee Analytics — eApp Cycles</h2>
        <span className="ml-auto text-xs text-gray-400 tabular-nums">
          {data.employeeAnalytics.employeeCount} employee{data.employeeAnalytics.employeeCount === 1 ? '' : 's'} · {data.employeeAnalytics.cyclesTotal} cycle{data.employeeAnalytics.cyclesTotal === 1 ? '' : 's'}
        </span>
      </div>
      <p className="text-xs text-gray-400 mb-3 tabular-nums">
        All-time scope (not affected by the date filter above). Aggregates cover {data.employeeAnalytics.aggregatedCycles} open/closed cycle{data.employeeAnalytics.aggregatedCycles === 1 ? '' : 's'}; {data.employeeAnalytics.excludedFromAggregates} voided/superseded cycle{data.employeeAnalytics.excludedFromAggregates === 1 ? '' : 's'} excluded from aggregates. Durations in whole days.
      </p>
      {data.employeeAnalytics.cyclesTotal === 0 ? (
        <div className="flex items-center justify-center h-24 text-gray-400 text-sm">No eApp cycles recorded yet</div>
      ) : (
        <>
          <div className="overflow-x-auto mb-4">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200/70">
                  <th className="text-left py-2.5 px-2 first:pl-0 text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Variant</th>
                  <th className="text-center py-2.5 px-2 text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Cycles</th>
                  <th className="text-center py-2.5 px-2 text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Open</th>
                  <th className="text-center py-2.5 px-2 text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Closed</th>
                  <th className="text-center py-2.5 px-2 text-[11px] font-semibold text-gray-400 uppercase tracking-wider"><span className="block">SOSI Review</span><span className="block whitespace-nowrap">Avg Days</span></th>
                  <th className="text-center py-2.5 px-2 text-[11px] font-semibold text-gray-400 uppercase tracking-wider"><span className="block">Gov Adjudication</span><span className="block whitespace-nowrap">Avg Days</span></th>
                  <th className="text-center py-2.5 px-2 text-[11px] font-semibold text-gray-400 uppercase tracking-wider whitespace-nowrap"><span className="block">Total</span><span className="block">Avg Days</span></th>
                </tr>
              </thead>
              <tbody>
                {data.employeeAnalytics.byVariant.map((v) => (
                  <tr key={v.variant} className="border-b border-gray-200/70">
                    <td className="py-2.5 px-3 first:pl-0 font-medium text-gray-700">{EAPP_VARIANT_LABELS[v.variant] ?? v.variant}</td>
                    <td className="py-2.5 px-3 text-center font-bold text-[#1E2A45] tabular-nums">{v.count}</td>
                    <td className="py-2.5 px-3 text-center tabular-nums text-[#1E2A45]">{v.openCount}</td>
                    <td className="py-2.5 px-3 text-center tabular-nums text-green-700">{v.closedCount}</td>
                    <td className="py-2.5 px-3 text-center tabular-nums whitespace-nowrap">{v.avgSeg1 !== null ? fmtDays(v.avgSeg1) : <span className="text-gray-300">—</span>}</td>
                    <td className="py-2.5 px-3 text-center tabular-nums whitespace-nowrap">{v.avgSeg2 !== null ? fmtDays(v.avgSeg2) : <span className="text-gray-300">—</span>}</td>
                    <td className="py-2.5 px-3 text-center tabular-nums whitespace-nowrap">{v.avgTotal !== null ? fmtDays(v.avgTotal) : <span className="text-gray-300">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-[11px] text-gray-400 mt-1">Average days per cycle · SOSi review = initiated → approved/submitted to gov · Gov adjudication = approved → final eligibility · Total = initiated → final.</p>
          </div>
          {data.employeeAnalytics.openCycles.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2 tabular-nums">Open Cycles ({data.employeeAnalytics.openCycles.length})</h3>
              <div className="flex flex-wrap gap-2">
                {data.employeeAnalytics.openCycles.map((c) => (
                  <div key={c.id} className="flex items-center gap-2 border border-gray-200/70 bg-white rounded-lg px-3 py-1.5 text-xs">
                    <span className="font-medium text-gray-700">{c.employeeName}</span>
                    <span className="text-gray-400">{EAPP_VARIANT_LABELS[c.variant] ?? c.variant}</span>
                    <span className="text-gray-400 tabular-nums">initiated {c.initiatedDate ? formatDate(c.initiatedDate) : '—'}</span>
                    <span className="font-semibold text-[#1E2A45] tabular-nums">{c.ageDays !== null ? `${c.ageDays}d open` : '—'}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
      </>
    ) : null,
    clearance: (_d, ev) => (
      <>
      <div className={SECTION_TITLE}>
        <Timer className="w-4 h-4 text-[#1E2A45]" />
        <h2 className="font-heading text-base font-semibold text-[#1E2A45]">By Clearance Type</h2>
      </div>
      {Object.keys(ev.byClearance).length === 0 ? (
        <div className="flex items-center justify-center h-32 text-gray-400 text-sm">No clearance data</div>
      ) : (
        <>
          <div className="space-y-3">
            {Object.entries(ev.byClearance).sort(([, a], [, b]) => (b as number) - (a as number)).map(([type, count]) => {
              const total = ev.totalEmployees || 1;
              const pct = Math.round(((count as number) / total) * 100);
              return (
                <div key={type}>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-sm font-medium text-gray-700">{type}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold tabular-nums text-[#1E2A45]">{count as number}</span>
                      <span className="text-xs text-gray-400 tabular-nums">({pct}%)</span>
                    </div>
                  </div>
                  <div className="w-full h-1.5 bg-gray-100 rounded-lg overflow-hidden">
                    <div className="h-full rounded-lg transition-all duration-500" style={{ width: `${pct}%`, backgroundColor: categoryHue(CLEARANCE_HUE, type) }} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-4 pt-3 border-t border-gray-200/70 flex justify-between text-sm">
            <span className="text-gray-500">Total Employees</span>
            <span className="font-bold text-[#1E2A45] tabular-nums">{ev.totalEmployees}</span>
          </div>
        </>
      )}
      </>
    ),
    contracts: () => (
      <>
      <div className={SECTION_TITLE}><BarChart3 className="w-4 h-4 text-[#1E2A45]" /><h2 className="font-heading text-base font-semibold text-[#1E2A45]">Contracts</h2></div>
      {contractChartData.length === 0 ? (
        <div className="flex items-center justify-center h-32 text-gray-400 text-sm">No contracts</div>
      ) : (
        <ResponsiveContainer width="100%" height={contractChartHeight(contractChartData.length)}>
          <BarChart data={contractChartData} layout="vertical" margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#F3F4F6" />
            <XAxis type="number" tick={{ fontSize: 11, fill: CONTEXT_GRAY }} axisLine={{ stroke: '#E5E7EB' }} allowDecimals={false} />
            <YAxis type="category" dataKey="label" tick={<ContractTick />} axisLine={{ stroke: '#E5E7EB' }} width={CONTRACT_LABEL_W} interval={0} />
            <Tooltip content={<TooltipBox />} />
            <Bar dataKey="count" name="Employees" fill={NAVY} />
          </BarChart>
        </ResponsiveContainer>
      )}
      </>
    ),
    actions: (_d, ev) => (
      <>
      <div className={SECTION_TITLE}><ClipboardList className="w-4 h-4 text-[#1E2A45]" /><h2 className="font-heading text-base font-semibold text-[#1E2A45]">Most Frequent Actions</h2><span className="ml-auto text-xs text-gray-400 tabular-nums">{ev.actionFrequency.length} distinct actions recorded</span></div>
      {topActions.length === 0 ? (
        <div className="flex items-center justify-center h-40 text-gray-400 text-sm">No actions have been recorded yet</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200/70">
                <th className="text-left py-2.5 px-3 first:pl-0 text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Action</th>
                <th className="text-center py-2.5 px-3 text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Times Recorded</th>
                <th className="py-2.5 px-3 w-1/3"></th>
              </tr>
            </thead>
            <tbody>
              {topActions.map((t) => {
                const maxCount = topActions[0]?.count || 1;
                const pct = Math.round((t.count / maxCount) * 100);
                return (
                  <tr key={t.label} className="border-b border-gray-200/70">
                    <td className="py-2.5 px-3 first:pl-0 font-medium text-gray-700">{displayMilestoneLabel(t.label)}</td>
                    <td className="py-2.5 px-3 text-center font-bold text-[#1E2A45] tabular-nums">{t.count}</td>
                    <td className="py-2.5 px-3">
                      <div className="w-full h-1.5 bg-gray-100 rounded-lg overflow-hidden">
                        <div className="h-full rounded-lg bg-[#1E2A45]" style={{ width: `${pct}%` }} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      </>
    ),
  };
  return (
    <>
      {loading ? (
        <div className="space-y-8 mt-8">
          <div className="h-24 bg-black/[0.03] rounded-lg animate-pulse" />
          <div className="h-80 bg-black/[0.03] rounded-lg animate-pulse" />
        </div>
      ) : !data || !ev || ev.totalEmployees === 0 ? (
        <div className="py-24 text-center">
          <BarChart3 className="w-12 h-12 mx-auto text-gray-300 mb-3" />
          <p className="text-gray-500 text-sm">No employees yet</p>
          <p className="text-xs text-gray-400 mt-1">Convert a candidate to an employee to see employee analytics</p>
        </div>
      ) : (
        /* Phase 80 §2: one 6-column grid; default = Cycles 6 · Clearance 2 + Contracts 4 · Actions 3. */
        <ArrangedGrid
          view="employees"
          layout={layout}
          arranging={arranging}
          onMove={onMove}
          onSpan={onSpan}
          render={(key) => renderers[key]?.(data, ev) ?? null}
        />
      )}
    </>
  );
}
