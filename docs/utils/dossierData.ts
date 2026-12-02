/**
 * dossierData.ts — field resolution for the Athlete Dossier (AthleteProfilePage
 * + share snapshot). Keeps the dossier reading the SAME keys the capture forms
 * write, instead of guessing field names.
 *
 *  - Wellness: FIFA daily form keys (FifaDailyWellnessForm → wellness_responses.responses)
 *  - Testing:  testRegistry definitions (primaryField → numeric fields → calculations)
 *  - Injuries: InjuryReport / PublicInjuryForm shape (areas[], severityGrade,
 *              classification, currentStatus, returnToPlayPhase, dateOfInjury)
 */
import { getTestById } from './testRegistry';
import { RM_EXERCISE_MAP } from './constants';

// ── Wellness ────────────────────────────────────────────────────────────────

export type WellnessTone = 'emerald' | 'amber' | 'rose' | 'slate';

type WellnessMeta = { label: string; kind: 'negative' | 'positive' | 'hours'; unit: string };

/** Known numeric keys from the FIFA daily form. 1–10 scales unless kind = hours. */
export const WELLNESS_META: Record<string, WellnessMeta> = {
    fatigue:       { label: 'Fatigue',       kind: 'negative', unit: '/10' },
    soreness:      { label: 'Soreness',      kind: 'negative', unit: '/10' },
    stress:        { label: 'Stress',        kind: 'negative', unit: '/10' },
    sleep_quality: { label: 'Sleep Quality', kind: 'positive', unit: '/10' },
    mood:          { label: 'Mood',          kind: 'positive', unit: '/10' },
    sleep_hours:   { label: 'Sleep',         kind: 'hours',    unit: 'h' },
};

export const wellnessLabel = (key: string) =>
    WELLNESS_META[key]?.label || key.replace(/_/g, ' ');

/** Tone for a wellness value. Unknown keys (custom questionnaires) stay neutral —
 *  we don't know their scale or polarity. */
export const wellnessTone = (key: string, val: number): WellnessTone => {
    const meta = WELLNESS_META[key];
    if (!meta) return 'slate';
    if (meta.kind === 'hours') {
        if (val >= 7) return 'emerald';
        if (val >= 6) return 'amber';
        return 'rose';
    }
    if (meta.kind === 'negative') {
        if (val >= 7) return 'rose';
        if (val >= 5) return 'amber';
        return 'emerald';
    }
    if (val >= 7) return 'emerald';
    if (val >= 5) return 'amber';
    return 'rose';
};

/** Numeric response fields in display order: known keys first, then any custom ones. */
export const wellnessNumericFields = (responses: Record<string, any> | null | undefined) => {
    if (!responses) return [] as { key: string; value: number; label: string; unit: string; tone: WellnessTone }[];
    const entries = Object.entries(responses).filter(([, v]) => typeof v === 'number') as [string, number][];
    const order = Object.keys(WELLNESS_META);
    entries.sort((a, b) => {
        const ia = order.indexOf(a[0]); const ib = order.indexOf(b[0]);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    return entries.map(([key, value]) => ({
        key, value,
        label: wellnessLabel(key),
        unit: WELLNESS_META[key]?.unit ?? '',
        tone: wellnessTone(key, value),
    }));
};

// ── Testing ─────────────────────────────────────────────────────────────────

export interface TestHeadline {
    groupKey: string;          // grouping key (test_type, or 1rm:<exercise>)
    label: string;             // display name
    metricKey: string | null;  // which field/calc the value came from
    metricLabel: string | null;
    unit: string;
    /** true = lower is better, false = higher is better, null = no good/bad direction */
    lowerIsBetter: boolean | null;
}

const isTimeUnit = (unit?: string) => unit === 's' || unit === 'sec';

/** Resolve how a test type should be headlined. Uses the registry so every test
 *  reads its real field (e.g. CMJ → height_cm, Yo-Yo → distance). */
export const resolveTestHeadline = (rec: any): TestHeadline => {
    // Performance Lab estimated 1RMs share test_type '1rm' — split per exercise
    if (rec.type === '1rm') {
        const ex = rec.exerciseLabel || RM_EXERCISE_MAP[rec.exerciseId] || 'Unknown lift';
        return { groupKey: `1rm:${ex}`, label: `Est. 1RM — ${ex}`, metricKey: 'value', metricLabel: 'Estimated 1RM', unit: rec.unit || 'kg', lowerIsBetter: false };
    }
    // NordBord saves via HamstringReport as test_type 'hamstring' with avgForce (string) + left/right
    if (rec.type === 'hamstring') {
        return { groupKey: 'hamstring', label: 'NordBord', metricKey: '__nordbord__', metricLabel: 'Avg Peak Force (L/R)', unit: 'N', lowerIsBetter: false };
    }
    const def = getTestById(rec.type);
    if (!def) {
        return { groupKey: rec.type, label: String(rec.type || 'Test').replace(/_/g, ' '), metricKey: null, metricLabel: null, unit: rec.unit || '', lowerIsBetter: null };
    }
    const label = def.shortName || def.name;
    const neutral = def.category === 'anthropometry';
    return { groupKey: def.id, label, metricKey: null, metricLabel: null, unit: '', lowerIsBetter: neutral ? null : false };
};

/** Ordered candidate metric keys for a registered test. */
const candidateKeys = (testId: string): { key: string; label: string; unit: string; isTime: boolean }[] => {
    const def = getTestById(testId);
    if (!def) return [];
    const out: { key: string; label: string; unit: string; isTime: boolean }[] = [];
    const push = (key: string) => {
        if (out.some(c => c.key === key)) return;
        const f = def.fields.find(x => x.key === key);
        const c = (def.calculations || []).find(x => x.key === key);
        if (!f && !c) return;
        const unit = f?.unit || c?.unit || '';
        out.push({ key, label: f?.label || c?.label || key, unit, isTime: f?.type === 'time_seconds' || isTimeUnit(unit) });
    };
    if (def.norms?.primaryField) push(def.norms.primaryField);
    def.fields.filter(f => f.type === 'number' || f.type === 'time_seconds' || f.type === 'score_pills').forEach(f => push(f.key));
    (def.calculations || []).forEach(c => push(c.key));
    return out;
};

/** Read one metric from a record — stored field first, else run the registry calculation. */
export const readTestMetric = (rec: any, key: string): number | null => {
    if (key === '__nordbord__') {
        const num = (v: any) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
        const avg = num(rec.avgForce) ?? num(rec.value);
        if (avg != null) return avg;
        const l = num(rec.left), r = num(rec.right);
        return l != null && r != null ? (l + r) / 2 : (l ?? r);
    }
    if (key === '__legacy__') {
        const v = rec.value ?? rec.weight ?? rec.height ?? rec.time ?? rec.avgForce;
        return v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v);
    }
    const raw = rec[key];
    if (raw != null && raw !== '' && !Number.isNaN(Number(raw))) return Number(raw);
    const def = getTestById(rec.type);
    const calc = def?.calculations?.find(c => c.key === key);
    if (calc) {
        try { const v = calc.formula(rec); return v == null || Number.isNaN(Number(v)) ? null : Number(v); } catch { return null; }
    }
    return null;
};

/** Pick the metric for a group of results (newest first): the first candidate the
 *  LATEST result actually has, so latest and previous are compared like-for-like. */
export const resolveGroupMetric = (results: any[]) => {
    const latest = results[0];
    const head = resolveTestHeadline(latest);
    if (latest.type === '1rm' || latest.type === 'hamstring') return head;
    const cands = candidateKeys(latest.type);
    for (const c of cands) {
        if (readTestMetric(latest, c.key) != null) {
            const lowerIsBetter = head.lowerIsBetter === null ? null : c.isTime;
            return { ...head, metricKey: c.key, metricLabel: c.label, unit: c.unit, lowerIsBetter };
        }
    }
    // Unregistered type or nothing matched — legacy generic fields
    return { ...head, metricKey: '__legacy__', unit: head.unit || latest.unit || '' };
};

/** Number formatting by unit: times to 2dp, big numbers whole, otherwise 1dp. */
export const fmtMetric = (v: number | null | undefined, unit?: string) => {
    if (v == null || Number.isNaN(Number(v))) return '—';
    const n = Number(v);
    if (isTimeUnit(unit)) return n.toFixed(2);
    if (Math.abs(n) >= 100) return Math.round(n).toLocaleString();
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(Math.abs(n) < 10 ? 2 : 1);
};

// ── Injuries ────────────────────────────────────────────────────────────────

/** An injury report is closed once the athlete is back in full training or has
 *  reached the final return-to-play phase. Legacy records used status: 'resolved'. */
export const injuryIsActive = (r: any) => {
    if (r.status === 'resolved') return false;
    if (r.currentStatus === 'Full Training') return false;
    if (r.returnToPlayPhase === 'Phase 4 - Full Return') return false;
    return true;
};

const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

export const injuryAreaLabel = (r: any): string => {
    if (Array.isArray(r.areas) && r.areas.length > 0) {
        return r.areas.map((a: any) => {
            const name = titleCase(String(a.area || ''));
            const side = a.side && a.side !== 'both' ? ` (${a.side[0].toUpperCase()})` : '';
            return name + side;
        }).filter(Boolean).join(', ');
    }
    return r.body_area || r.area || 'Injury';
};

export const injurySeverityLabel = (r: any): string | null => {
    if (r.severityGrade != null && r.severityGrade !== '') return `Grade ${r.severityGrade}`;
    return r.severity || null;
};

export const injuryTypeLabel = (r: any): string | null => r.classification || r.type || null;

export const injuryDate = (r: any): string | null => r.dateOfInjury || r.date_of_injury || r.date || r.createdAt || r.created_at || null;
