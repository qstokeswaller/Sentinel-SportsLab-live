/**
 * dossierModel.ts — builds the Athlete Dossier view-model from raw data.
 *
 * ONE pure function (`buildDossierModel`) used by:
 *   - the authenticated dossier page (raw data from app state + per-athlete fetches)
 *   - share snapshots (the model itself is stored as snapshot_data, v: 2)
 *   - live share links (raw data from the share RPC, model built in the viewer)
 * so all three can never drift apart.
 *
 * Output is plain JSON (no functions / Dates / Sets) so it can be stored.
 *
 * Section states:
 *   ok    → render normally
 *   stale → data exists but is older than the section's cutoff → collapsed with a note
 *   empty → no data at all → one-line "No … to display" at the bottom of the page
 */
import { ACWR_UTILS, ACWR_METRIC_TYPES } from './constants';
import { computeAthleteBaseline, computeComposite, scoreSleepHours, scoreToHex } from './wellnessScoring';
import { TEST_CATEGORIES, getTestById } from './testRegistry';
import {
    resolveGroupMetric, readTestMetric, fmtMetric,
    injuryIsActive, injuryAreaLabel, injurySeverityLabel, injuryTypeLabel, injuryDate,
} from './dossierData';

export const DOSSIER_VERSION = 2;

/** Cutoffs (days unless stated). Kept together so they're easy to tune. */
export const DOSSIER_CUTOFFS = {
    checkinFreshDays: 3,     // availability / readiness pills: older than this = "No check-in for N days"
    wellnessStaleDays: 30,   // wellness section collapses when the last check-in is older
    flagWindowDays: 30,      // open daily flags shown from the last N days
    concernWindowDays: 42,   // deep-check concerns shown from the last N days (unless still open)
    loadStaleDays: 28,       // load/ACWR collapses when the last logged load is older
    loadWindowDays: 28,      // load chart window
    gpsStaleDays: 30,        // GPS collapses when the last session is older
    gpsHistorySessions: 10,
    testingStaleDays: 365,   // testing collapses when the most recent test is over a year old
    tonnageWeeks: 8,
};

// ── Types ───────────────────────────────────────────────────────────────────

export type Tone = 'emerald' | 'amber' | 'rose' | 'sky' | 'slate';
export type SectionState = 'ok' | 'stale' | 'empty';
export interface SectionStatus { state: SectionState; note?: string; lastDate?: string | null; hidden?: boolean }

export interface DossierModel {
    v: 2;
    generatedAt: string;
    athlete: {
        id: string; name: string; position: string | null; sport: string | null; team_name: string | null;
        age: number | null; gender: string | null; height_cm: number | null; weight_kg: number | null;
        image_url: string | null; goals: string | null; notes: string | null;
    };
    availability: { level: 'available' | 'modified' | 'unavailable' | 'unknown'; label: string; detail: string };
    checkin: { lastDate: string | null; daysAgo: number | null; fresh: boolean; label: string };
    readiness: { score: number | null; color: string; label: string };
    insights: { severity: 'critical' | 'warning' | 'info' | 'positive'; category: string; text: string }[];
    wellness: {
        status: SectionStatus;
        entries: number;
        rows: { key: string; label: string; value: number | null; unit: string; series: number[]; tag: string; tone: Tone }[];
        postSession: { label: string; tone: Tone } | null;
    };
    concerns: {
        count: number;
        highest: 'red' | 'amber' | null;
        items: { kind: 'flag' | 'injury' | 'illness' | 'trend'; severity: 'red' | 'amber'; date: string; title: string; detail: string }[];
    };
    load: {
        status: SectionStatus;
        unit: string;
        methodLabel: string;
        acwr: { state: 'off' | 'nodata' | 'gathering' | 'stale' | 'ok'; value: number | null; zone: string; tone: Tone; text: string };
        series: { date: string; label: string; load: number; acwr: number | null }[];
        last7: number; prev7: number;
    };
    gps: {
        status: SectionStatus;
        latest: { date: string; session: string | null; totalDistance: number | null; hsr: number | null; sprintDistance: number | null; maxSpeed: number | null } | null;
        avgDistance: number | null; avgCount: number;
        history: { date: string; label: string; distance: number }[];
    };
    testing: {
        status: SectionStatus;
        total: number;
        groups: { category: string; label: string; tests: TestCardModel[] }[];
        progression: { key: string; label: string; unit: string; points: { date: string; value: number }[] }[];
        defaultProgressionKey: string | null;
    };
    injuries: {
        status: SectionStatus;
        active: InjuryItem[];
        history: InjuryItem[];
    };
    tonnage: { status: SectionStatus; weeks: { week: string; date: string; tonnage: number }[]; thisWeek: number; avg4: number };
    program: {
        current: { title: string; date: string; status?: string } | null;
        previous: { title: string; date: string; status?: string } | null;
    };
    phase: {
        name: string; startDate: string; endDate: string | null; trainingPhase: string | null; progress: number;
        planName: string | null; block: { name: string | null; intensityLevel: string | null; volumeLevel: string | null } | null;
    } | null;
}

export interface TestCardModel {
    key: string; label: string; metricLabel: string | null; unit: string;
    value: number | null; valueText: string;
    previous: number | null; previousText: string | null;
    delta: number | null; deltaText: string | null; isBetter: boolean | null;
    date: string; dateLabel: string; count: number;
}

export interface InjuryItem {
    area: string; type: string | null; severity: string | null; status: string | null; rtp: string | null;
    date: string | null; daysSince: number | null; notes: string | null;
}

export interface DossierInput {
    now?: Date;
    athlete: any;
    teamId?: string | null;
    teamName?: string | null;
    wellnessRows: any[];       // wellness_responses rows for this athlete (daily + weekly)
    flags: any[];              // wellness_flags rows for this athlete
    classifications: any[];    // injury_classifications rows for this athlete
    injuryReports: any[];      // injury reports, mapped (report_data spread)
    tests: any[];              // assessments mapped as { ...metrics, id, date, type }
    loadRecords: any[];        // training load records (any athlete — filtered here)
    acwr: { enabled: boolean; options: any };
    gpsRows: any[];            // gps rows (any athlete — matched here by id or name)
    gpsMapping?: { platformField: string; csvColumn: string }[] | null;
    tonnageRows: { date: string; total_tonnage: number | string }[];
    scheduledSessions?: any[];
    periodizationPlans?: any[];
    includeNotes: boolean;     // coach notes + injury notes (app page) — stripped for shares
    hideInjuries?: boolean;    // share excludes injuries — section is omitted, not shown as "none"
}

// ── Date helpers (local-date safe) ──────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0');
export const localIso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseIso = (iso: string) => {
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
};
export const daysSince = (iso: string | null | undefined, now: Date): number | null => {
    if (!iso) return null;
    const a = parseIso(String(iso)); const b = parseIso(localIso(now));
    if (Number.isNaN(a.getTime())) return null;
    return Math.round((b.getTime() - a.getTime()) / 86400000);
};
export const relDays = (d: number | null): string => {
    if (d == null) return '—';
    if (d <= 0) return 'today';
    if (d === 1) return 'yesterday';
    if (d < 14) return `${d} days ago`;
    if (d < 60) return `${Math.round(d / 7)} weeks ago`;
    if (d < 365) return `${Math.round(d / 30)} months ago`;
    const y = Math.floor(d / 365);
    return y === 1 ? 'over a year ago' : `over ${y} years ago`;
};
export const fmtDate = (s: string | null | undefined) => {
    if (!s) return '—';
    const d = parseIso(String(s));
    if (Number.isNaN(d.getTime())) return String(s);
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};
const shortLabel = (iso: string) => parseIso(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const titleCase = (s: string) => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

// ── Wellness ────────────────────────────────────────────────────────────────

const WELLNESS_ITEMS: { key: string; label: string; kind: 'negative' | 'positive' | 'hours'; baselineKey: string }[] = [
    { key: 'fatigue',       label: 'Fatigue',       kind: 'negative', baselineKey: 'fatigue' },
    { key: 'soreness',      label: 'Soreness',      kind: 'negative', baselineKey: 'soreness' },
    { key: 'stress',        label: 'Stress',        kind: 'negative', baselineKey: 'stress' },
    { key: 'sleep_quality', label: 'Sleep Quality', kind: 'positive', baselineKey: 'sleep_quality' },
    { key: 'mood',          label: 'Mood',          kind: 'positive', baselineKey: 'mood' },
    { key: 'sleep_hours',   label: 'Sleep',         kind: 'hours',    baselineKey: 'sleep_hours_score' },
];

const POST_SESSION: Record<string, { label: string; tone: Tone }> = {
    ready:       { label: 'Feeling good', tone: 'emerald' },
    compromised: { label: 'Somewhat fatigued', tone: 'amber' },
    not_ready:   { label: 'Heavily fatigued', tone: 'rose' },
};

/** Absolute tone when there isn't enough history for a personal baseline. */
const absoluteTone = (kind: string, v: number): Tone => {
    if (kind === 'hours') return v >= 7 ? 'emerald' : v >= 6 ? 'amber' : 'rose';
    if (kind === 'negative') return v >= 7 ? 'rose' : v >= 5 ? 'amber' : 'emerald';
    return v >= 7 ? 'emerald' : v >= 5 ? 'amber' : 'rose';
};
const ABS_TAG: Record<Tone, string> = { emerald: 'Good', amber: 'Fair', rose: 'Poor', sky: '', slate: '' };

const FLAG_LABELS: Record<string, string> = {
    availability: 'Availability', health_complaint: 'Health complaint', fatigue: 'Fatigue',
    sleep_hours: 'Sleep', sleep_quality: 'Sleep quality', soreness: 'Soreness', stress: 'Stress',
    readiness: 'Post-session feeling', mood: 'Mood',
};
const IMPACT: Record<string, string> = { none: 'No impact', minor: 'Minor impact', moderate: 'Reduced performance', severe: 'Cannot complete training' };
const DC_STATUS: Record<string, string> = { new: 'New problem', recurrence: 'Recurrence', exacerbation: 'Exacerbation' };

// ── GPS ─────────────────────────────────────────────────────────────────────

const GPS_FALLBACK_KEYS: Record<string, string[]> = {
    total_distance:  ['total_distance', 'total distance', 'total distance [m]', 'total distance (m)', 'distance', 'distance (m)',
                      'total distance [km]', 'total distance (km)', 'distance [km]', 'distance (km)'],
    hsr:             ['hsr', 'hsr_distance', 'hsr distance', 'high speed running', 'high_speed_distance', 'high speed distance'],
    sprint_distance: ['sprint_distance', 'sprint distance', 'sprint distance [m]', 'sprint distance (m)'],
    max_speed:       ['max_speed', 'max speed', 'maximum speed [km/h]', 'max speed (km/h)', 'top_speed', 'top speed'],
};
const normName = (s: any) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const toNum = (v: any): number | null => {
    if (v == null || v === '') return null;
    const n = Number(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
};

// ── Build ───────────────────────────────────────────────────────────────────

export function buildDossierModel(rawInput: DossierInput): DossierModel {
    const now = rawInput.now || new Date();
    const today = localIso(now);
    // Performed / recorded data dated after today (pre-entered or timezone-ahead
    // rows) is ignored until its day arrives — otherwise check-ins read as
    // "−3 days ago" and ACWR runs ahead. Planned data (sessions, tonnage, phases)
    // is forward-looking by design and is not filtered.
    const notFuture = (d: any) => !d || String(d).slice(0, 10) <= today;
    const input: DossierInput = {
        ...rawInput,
        wellnessRows: (rawInput.wellnessRows || []).filter(r => notFuture(r.session_date)),
        flags: (rawInput.flags || []).filter(r => notFuture(r.flag_date)),
        classifications: (rawInput.classifications || []).filter(r => notFuture(r.classification_date)),
        injuryReports: (rawInput.injuryReports || []).filter(r => notFuture(r.dateOfInjury || r.date_of_injury)),
        tests: (rawInput.tests || []).filter(r => notFuture(r.date)),
        loadRecords: (rawInput.loadRecords || []).filter(r => notFuture(r.date)),
        gpsRows: (rawInput.gpsRows || []).filter(r => notFuture(r.date)),
    };
    const a = input.athlete || {};
    const athleteId = a.id;

    // ── Wellness rows ──
    const sortDesc = (x: any, y: any) =>
        String(y.session_date || '').localeCompare(String(x.session_date || '')) ||
        String(y.submitted_at || '').localeCompare(String(x.submitted_at || ''));
    const allW = (input.wellnessRows || []).filter(r => !r.athlete_id || r.athlete_id === athleteId).slice().sort(sortDesc);
    const daily = allW.filter(r => r.tier !== 'weekly');
    const weekly = allW.filter(r => r.tier === 'weekly');

    const latestDaily = daily[0] || null;
    const checkinDays = latestDaily ? daysSince(latestDaily.session_date, now) : null;
    const fresh = checkinDays != null && checkinDays <= DOSSIER_CUTOFFS.checkinFreshDays;
    const checkinLabel = checkinDays == null
        ? 'No check-ins yet'
        : fresh
            ? `Check-in ${relDays(checkinDays)}`
            : `No check-in for ${checkinDays} days`;

    // Baseline from the last 28 days of daily check-ins
    const baselineRows = daily.filter(r => { const d = daysSince(r.session_date, now); return d != null && d <= 28; });
    const baseline = computeAthleteBaseline(baselineRows.map(r => r.responses || {}));

    // ── Readiness ──
    let readinessScore: number | null = null;
    if (latestDaily && fresh) {
        const s = computeComposite({ ...(latestDaily.responses || {}), availability: latestDaily.availability }, baseline);
        readinessScore = s == null ? null : Math.round(s * 10) / 10;
    }
    const readiness = {
        score: readinessScore,
        color: scoreToHex(readinessScore),
        label: readinessScore != null ? `${readinessScore.toFixed(1)} / 10` : (latestDaily ? `No check-in for ${checkinDays} days` : 'No check-ins yet'),
    };

    // ── Wellness section ──
    const last7 = daily.slice(0, 7);
    const wellnessRowsOut = WELLNESS_ITEMS.map(item => {
        const raw = latestDaily?.responses?.[item.key];
        const value = typeof raw === 'number' ? raw : null;
        const series = last7.slice().reverse()
            .map(r => r.responses?.[item.key]).filter((v: any) => typeof v === 'number') as number[];
        let tag = ''; let tone: Tone = 'slate';
        if (value != null) {
            const b = (baseline as any)[item.baselineKey] as { mean: number; sd: number; n: number };
            if (b && b.n >= 3) {
                const v = item.kind === 'hours' ? scoreSleepHours(value) : value;
                const z = item.kind === 'negative' ? (b.mean - v) / b.sd : (v - b.mean) / b.sd;
                if (z <= -2) { tag = 'Concern'; tone = 'rose'; }
                else if (z <= -1) { tag = 'Watch'; tone = 'amber'; }
                else if (z >= 1) { tag = 'Good'; tone = 'emerald'; }
                else { tag = 'Usual'; tone = 'slate'; }
            } else {
                tone = absoluteTone(item.kind, value); tag = ABS_TAG[tone];
            }
        }
        return { key: item.key, label: item.label, value, unit: item.kind === 'hours' ? 'h' : '/10', series, tag, tone };
    }).filter(r => r.value != null || r.series.length > 0);

    const ps = latestDaily?.responses?.readiness || latestDaily?.readiness;
    const postSession = ps && POST_SESSION[ps] ? POST_SESSION[ps] : null;

    const wellnessStatus: SectionStatus = !latestDaily
        ? { state: 'empty', note: 'No wellness check-ins to display' }
        : (checkinDays! > DOSSIER_CUTOFFS.wellnessStaleDays
            ? { state: 'stale', note: `Last check-in ${relDays(checkinDays)} (${fmtDate(latestDaily.session_date)})`, lastDate: latestDaily.session_date }
            : { state: 'ok', lastDate: latestDaily.session_date });

    // ── Concerns: open daily flags + deep-check concerns ──
    const concerns: DossierModel['concerns']['items'] = [];
    for (const f of (input.flags || [])) {
        if (f.athlete_id && f.athlete_id !== athleteId) continue;
        if (f.weekly_completed === true) continue;
        const d = daysSince(f.flag_date, now);
        if (d == null || d > DOSSIER_CUTOFFS.flagWindowDays) continue;
        // Injury-triggered flags are injury information — omit when the share hides injuries.
        if (input.hideInjuries && /injur|complaint|pain/i.test(`${f.trigger_field} ${f.trigger_value ?? ''}`)) continue;
        concerns.push({
            kind: 'flag', severity: f.flag_type === 'red' ? 'red' : 'amber', date: f.flag_date,
            title: `${FLAG_LABELS[f.trigger_field] || titleCase(f.trigger_field)}${f.trigger_value != null && f.trigger_value !== '' ? `: ${titleCase(String(f.trigger_value))}` : ''}`,
            detail: `Daily check flag${f.threshold_used ? ` · threshold ${f.threshold_used}` : ''} · deep check ${f.weekly_assigned ? 'assigned' : 'not yet assigned'}`,
        });
    }
    for (const c of (input.classifications || [])) {
        if (c.athlete_id && c.athlete_id !== athleteId) continue;
        // Recent (last 42 days) and not yet marked returned
        const d = daysSince(c.classification_date, now);
        if (d == null || d > DOSSIER_CUTOFFS.concernWindowDays || c.return_date) continue;
        const severe = c.performance_impact === 'severe' || c.time_loss_category === '29+' || c.time_loss_category === '8-28';
        const area = c.body_area ? titleCase(c.body_area) + (c.body_side ? ` (${titleCase(c.body_side)})` : '') : 'Injury';
        const bits = [
            c.onset ? `${titleCase(c.onset)} onset` : null,
            DC_STATUS[c.status] || null,
            c.performance_impact ? IMPACT[c.performance_impact] || titleCase(c.performance_impact) : null,
            c.time_loss_category ? `Expected time-loss ${c.time_loss_category} days` : null,
            c.mechanism ? titleCase(c.mechanism) : null,
            c.contact_type ? titleCase(String(c.contact_type).replace(/^direct_/, 'direct ')) : null,
        ].filter(Boolean);
        concerns.push({ kind: 'injury', severity: severe ? 'red' : 'amber', date: c.classification_date, title: `Reported injury — ${area}`, detail: bits.join(' · ') });
    }
    for (const w of weekly) {
        const d = daysSince(w.session_date, now);
        if (d == null || d > DOSSIER_CUTOFFS.concernWindowDays) continue;
        const r = w.responses || {};
        if (r.problem_type === 'illness' || r.problem_type === 'both') {
            const urti = Object.entries(r).filter(([k, v]) => k.startsWith('urti_') && v && v !== 'No Symptoms');
            const bits = [
                r.illness_impact ? IMPACT[r.illness_impact] || titleCase(r.illness_impact) : null,
                r.illness_time_loss ? `Expected time-loss ${r.illness_time_loss} days` : null,
                urti.length ? `${urti.length} cold/flu symptom${urti.length > 1 ? 's' : ''}` : null,
            ].filter(Boolean);
            concerns.push({ kind: 'illness', severity: r.illness_impact === 'severe' ? 'red' : 'amber', date: w.session_date, title: 'Reported illness', detail: bits.join(' · ') || 'Deep check' });
        }
        const worsening = [r.fatigue_trend === 'Worsening' ? 'Fatigue' : null, r.sleep_trend === 'Worsening' ? 'Sleep' : null].filter(Boolean);
        if (worsening.length) {
            concerns.push({ kind: 'trend', severity: 'amber', date: w.session_date, title: `${worsening.join(' & ')} worsening`, detail: 'Reported in deep check' });
        }
    }
    concerns.sort((x, y) => (x.severity === y.severity ? String(y.date).localeCompare(String(x.date)) : x.severity === 'red' ? -1 : 1));
    const concernsOut = {
        count: concerns.length,
        highest: concerns.some(c => c.severity === 'red') ? 'red' as const : concerns.length ? 'amber' as const : null,
        items: concerns.slice(0, 12),
    };

    // ── Injuries (physio reports) ──
    const reps = (input.injuryReports || [])
        .filter(r => r.athleteId === athleteId || r.athlete_id === athleteId)
        .slice()
        .sort((x, y) => String(injuryDate(y) || '').localeCompare(String(injuryDate(x) || '')));
    const toItem = (r: any): InjuryItem => ({
        area: injuryAreaLabel(r), type: injuryTypeLabel(r), severity: injurySeverityLabel(r),
        status: r.currentStatus || null, rtp: r.returnToPlayPhase || null,
        date: injuryDate(r), daysSince: daysSince(injuryDate(r), now),
        notes: input.includeNotes ? (r.notes || r.treatmentRecommendations || null) : null,
    });
    const activeInj = reps.filter(injuryIsActive).map(toItem);
    const historyInj = reps.filter(r => !injuryIsActive(r)).slice(0, 12).map(toItem);
    const injuriesStatus: SectionStatus = input.hideInjuries ? { state: 'empty', hidden: true }
        : reps.length === 0 ? { state: 'empty', note: 'No injuries on record' } : { state: 'ok' };

    // ── Availability ──
    const rank = { available: 0, modified: 1, unavailable: 2 } as const;
    type Lvl = keyof typeof rank;
    let checkinLvl: Lvl | null = null;
    if (latestDaily && fresh) {
        const av = latestDaily.availability;
        checkinLvl = av === 'available' ? 'available' : av === 'modified' ? 'modified' : av ? 'unavailable' : null;
    }
    let injuryLvl: Lvl | null = null; let injuryNote = '';
    for (const r of reps.filter(injuryIsActive)) {
        const lvl: Lvl = r.currentStatus === 'Rehab Only' || r.currentStatus === 'Complete Rest' ? 'unavailable' : 'modified';
        if (injuryLvl == null || rank[lvl] > rank[injuryLvl]) { injuryLvl = lvl; injuryNote = `${injuryAreaLabel(r)}${r.currentStatus ? ` — ${r.currentStatus}` : ''}`; }
    }
    let level: DossierModel['availability']['level'] = 'unknown';
    if (checkinLvl && injuryLvl) level = rank[checkinLvl] >= rank[injuryLvl] ? checkinLvl : injuryLvl;
    else level = (checkinLvl || injuryLvl || 'unknown') as any;
    const availLabel = { available: 'Available', modified: 'Modified training', unavailable: 'Unavailable', unknown: fresh ? 'Not reported' : 'No recent check-in' }[level];
    const availDetail = [injuryLvl ? injuryNote : null, checkinLabel].filter(Boolean).join(' · ');

    // ── Load & ACWR ──
    const opts = input.acwr?.options || {};
    const metricType = opts.metricType || 'srpe';
    const meta = (ACWR_METRIC_TYPES as any)[metricType] || ACWR_METRIC_TYPES.srpe;
    const myLoads = (input.loadRecords || []).filter(r => r.athleteId === athleteId || r.athlete_id === athleteId);
    const ofMetric = myLoads.filter(r => (r.metric_type || 'srpe') === metricType);
    let acwrResult: any = null;
    if (input.acwr?.enabled) {
        try { acwrResult = ACWR_UTILS.calculateAthleteACWR(input.loadRecords || [], athleteId, opts); } catch { acwrResult = null; }
    }
    const acwrState: DossierModel['load']['acwr']['state'] = !input.acwr?.enabled ? 'off'
        : !acwrResult || acwrResult.dates.length === 0 ? 'nodata'
        : acwrResult.gapStatus === 'auto_reset' ? 'stale'
        : acwrResult.gatheringPhase ? 'gathering' : 'ok';
    const acwrValue = acwrState === 'ok' ? Number(acwrResult.ratio) : null;
    const zone = acwrValue == null ? { zone: '—', tone: 'slate' as Tone }
        : acwrValue < 0.8 ? { zone: 'Underexposed', tone: 'sky' as Tone }
        : acwrValue <= 1.3 ? { zone: 'Optimal', tone: 'emerald' as Tone }
        : acwrValue <= 1.5 ? { zone: 'Caution', tone: 'amber' as Tone }
        : { zone: 'Danger', tone: 'rose' as Tone };
    const acwrText = acwrState === 'off' ? 'ACWR not enabled for this team'
        : acwrState === 'nodata' ? 'No training load logged yet'
        : acwrState === 'gathering' ? `Gathering baseline — ${acwrResult?.dataDays ?? 0} of 7 load days logged`
        : acwrState === 'stale' ? `No load logged for ${acwrResult?.gapDays ?? 14}+ days — ratio paused`
        : `${zone.zone} zone`;

    const byDay = new Map<string, number>();
    for (const r of ofMetric) {
        const d = String(r.date || '').slice(0, 10);
        if (!d) continue;
        byDay.set(d, (byDay.get(d) || 0) + (Number(r.value) || Number(r.sRPE) || 0));
    }
    const acwrByDate = new Map<string, number>();
    if (acwrResult && acwrState === 'ok') {
        acwrResult.dates.forEach((d: string, i: number) => { if (acwrResult.phases[i] === 'reliable') acwrByDate.set(d, acwrResult.ratioHistory[i]); });
    }
    const series: DossierModel['load']['series'] = [];
    for (let i = DOSSIER_CUTOFFS.loadWindowDays - 1; i >= 0; i--) {
        const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const iso = localIso(dt);
        series.push({ date: iso, label: shortLabel(iso), load: Math.round(byDay.get(iso) || 0), acwr: acwrByDate.has(iso) ? acwrByDate.get(iso)! : null });
    }
    const sumRange = (from: number, to: number) => series.slice(series.length - to, series.length - from).reduce((s, p) => s + p.load, 0);
    const lastLoadDate = Array.from(byDay.keys()).sort().pop() || null;
    const lastLoadDays = daysSince(lastLoadDate, now);
    const loadStatus: SectionStatus = !lastLoadDate
        ? { state: 'empty', note: 'No training load to display' }
        : lastLoadDays! > DOSSIER_CUTOFFS.loadStaleDays
            ? { state: 'stale', note: `Last training load logged ${relDays(lastLoadDays)} (${fmtDate(lastLoadDate)})`, lastDate: lastLoadDate }
            : { state: 'ok', lastDate: lastLoadDate };

    // ── GPS ──
    const mapping = new Map<string, string>();
    for (const m of (input.gpsMapping || [])) if (m.platformField && m.csvColumn) mapping.set(m.platformField, m.csvColumn);
    const gpsVal = (row: any, field: string): number | null => {
        const raw = row.rawColumns || row;
        // Distances are shown in metres; columns named in km (e.g. Polar "Total distance [km]") are scaled.
        const scaled = (col: string, v: any) => {
            const n = toNum(v);
            const isKm = field !== 'max_speed' && /[\[(]\s*km\s*[\])]/i.test(col);
            return n == null ? null : isKm ? n * 1000 : n;
        };
        const mapped = mapping.get(field);
        if (mapped && raw[mapped] != null && raw[mapped] !== '') return scaled(mapped, raw[mapped]);
        if (row[field] != null) return toNum(row[field]);
        const lower: Record<string, any> = {};
        for (const k of Object.keys(raw)) lower[k.toLowerCase().trim()] = raw[k];
        for (const k of GPS_FALLBACK_KEYS[field] || []) if (lower[k] != null && lower[k] !== '') return scaled(k, lower[k]);
        return null;
    };
    const myName = normName(a.name);
    const gpsMine = (input.gpsRows || []).filter(g =>
        g.athleteId === athleteId || g.athlete_id === athleteId || g.playerId === athleteId ||
        (myName && (normName(g.playerName) === myName || normName(g.matchedName) === myName)))
        .slice().sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')) || String(y.timestamp || '').localeCompare(String(x.timestamp || '')));
    const gpsLatestRow = gpsMine[0] || null;
    const withDist = gpsMine.map(g => ({ g, dist: gpsVal(g, 'total_distance') })).filter(x => x.dist != null);
    const prev = withDist.slice(1, 6);
    const avgDistance = prev.length ? prev.reduce((s, x) => s + (x.dist as number), 0) / prev.length : null;
    const gpsDays = gpsLatestRow ? daysSince(gpsLatestRow.date, now) : null;
    const gpsStatus: SectionStatus = !gpsLatestRow
        ? { state: 'empty', note: 'No GPS data to display' }
        : gpsDays! > DOSSIER_CUTOFFS.gpsStaleDays
            ? { state: 'stale', note: `Last GPS session ${relDays(gpsDays)} (${fmtDate(gpsLatestRow.date)})`, lastDate: gpsLatestRow.date }
            : { state: 'ok', lastDate: gpsLatestRow.date };
    const gpsOut: DossierModel['gps'] = {
        status: gpsStatus,
        latest: gpsLatestRow ? {
            date: String(gpsLatestRow.date || '').slice(0, 10),
            session: gpsLatestRow.session || gpsLatestRow.sessionName || gpsLatestRow.category || null,
            totalDistance: gpsVal(gpsLatestRow, 'total_distance'),
            hsr: gpsVal(gpsLatestRow, 'hsr'),
            sprintDistance: gpsVal(gpsLatestRow, 'sprint_distance'),
            maxSpeed: gpsVal(gpsLatestRow, 'max_speed'),
        } : null,
        avgDistance: avgDistance == null ? null : Math.round(avgDistance),
        avgCount: prev.length,
        history: withDist.slice(0, DOSSIER_CUTOFFS.gpsHistorySessions).reverse()
            .map(x => ({ date: String(x.g.date).slice(0, 10), label: shortLabel(String(x.g.date)), distance: Math.round(x.dist as number) })),
    };

    // ── Testing ──
    const testGroups = new Map<string, any[]>();
    for (const m of (input.tests || [])) {
        if (!m.type || m.type === 'evaluation' || m.type === 'kpi') continue;
        const key = m.type === '1rm' ? `1rm:${m.exerciseLabel || m.exerciseId || 'unknown'}` : m.type;
        if (!testGroups.has(key)) testGroups.set(key, []);
        testGroups.get(key)!.push(m);
    }
    const cards: (TestCardModel & { category: string })[] = [];
    const progression: DossierModel['testing']['progression'] = [];
    for (const [key, results] of testGroups.entries()) {
        results.sort((x, y) => String(y.date).localeCompare(String(x.date)));
        const meta2 = resolveGroupMetric(results);
        const read = (r: any) => (meta2.metricKey ? readTestMetric(r, meta2.metricKey) : null);
        const value = read(results[0]);
        const previous = results[1] ? read(results[1]) : null;
        const delta = value != null && previous != null ? Math.round((value - previous) * 1000) / 1000 : null;
        const isBetter = delta == null || delta === 0 || meta2.lowerIsBetter == null ? null : (meta2.lowerIsBetter ? delta < 0 : delta > 0);
        const category = results[0].type === '1rm' ? 'strength_power'
            : results[0].type === 'hamstring' ? 'musculoskeletal'
            : (getTestById(results[0].type)?.category || 'sport_specific');
        const d = daysSince(results[0].date, now);
        cards.push({
            key, category, label: meta2.label, metricLabel: meta2.metricLabel, unit: meta2.unit,
            value, valueText: fmtMetric(value, meta2.unit),
            previous, previousText: previous != null ? fmtMetric(previous, meta2.unit) : null,
            delta, deltaText: delta != null && delta !== 0 ? `${delta > 0 ? '+' : '−'}${fmtMetric(Math.abs(delta), meta2.unit)}` : (delta === 0 ? '0' : null),
            isBetter, date: String(results[0].date).slice(0, 10), dateLabel: relDays(d), count: results.length,
        });
        const pts = results.slice().reverse().map(r => ({ date: String(r.date).slice(0, 10), value: read(r) }))
            .filter((p): p is { date: string; value: number } => p.value != null);
        if (pts.length >= 2) progression.push({ key, label: meta2.label, unit: meta2.unit, points: pts });
    }
    const catOrder = ['strength_power', 'speed_agility', 'aerobic', 'anaerobic', 'musculoskeletal', 'flexibility', 'anthropometry', 'sport_specific'];
    const groups = catOrder.map(cat => ({
        category: cat,
        label: TEST_CATEGORIES.find(c => c.id === cat)?.name || titleCase(cat),
        tests: cards.filter(c => c.category === cat).sort((x, y) => y.date.localeCompare(x.date)).map(({ category, ...rest }) => rest),
    })).filter(g => g.tests.length > 0);
    progression.sort((x, y) => y.points.length - x.points.length || y.points[y.points.length - 1].date.localeCompare(x.points[x.points.length - 1].date));
    const lastTest = cards.map(c => c.date).sort().pop() || null;
    const lastTestDays = daysSince(lastTest, now);
    const testingStatus: SectionStatus = !lastTest
        ? { state: 'empty', note: 'No testing data to display' }
        : lastTestDays! > DOSSIER_CUTOFFS.testingStaleDays
            ? { state: 'stale', note: `Testing data is ${relDays(lastTestDays)} — last test ${fmtDate(lastTest)}`, lastDate: lastTest }
            : { state: 'ok', lastDate: lastTest };

    // ── Tonnage ──
    const buckets = new Map<string, number>();
    for (const r of (input.tonnageRows || [])) {
        const d = parseIso(String(r.date));
        const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
        const key = localIso(monday);
        buckets.set(key, (buckets.get(key) || 0) + Number(r.total_tonnage || 0));
    }
    const thisMonday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const weeks: DossierModel['tonnage']['weeks'] = [];
    for (let i = DOSSIER_CUTOFFS.tonnageWeeks - 1; i >= 0; i--) {
        const wk = new Date(thisMonday.getFullYear(), thisMonday.getMonth(), thisMonday.getDate() - i * 7);
        const iso = localIso(wk);
        weeks.push({ week: shortLabel(iso), date: iso, tonnage: Math.round(buckets.get(iso) || 0) });
    }
    const anyTonnage = weeks.some(w => w.tonnage > 0);
    const prev4 = weeks.slice(-5, -1);
    const tonnageOut = {
        status: anyTonnage ? { state: 'ok' as const } : { state: 'empty' as const, note: `No planned tonnage in the last ${DOSSIER_CUTOFFS.tonnageWeeks} weeks` },
        weeks,
        thisWeek: weeks[weeks.length - 1]?.tonnage || 0,
        avg4: prev4.length ? Math.round(prev4.reduce((s, w) => s + w.tonnage, 0) / prev4.length) : 0,
    };

    // ── Program & phase ──
    const teamId = input.teamId || null;
    const relevant = (input.scheduledSessions || []).filter(s => {
        const tt = s.target_type || s.targetType; const tid = s.target_id || s.targetId;
        if (tt === 'Individual' && tid === athleteId) return true;
        if (tt === 'Team' && teamId && tid === teamId) return true;
        return false;
    }).sort((x, y) => String(y.date).localeCompare(String(x.date)));
    const upcoming = relevant.filter(s => s.date >= today).sort((x, y) => String(x.date).localeCompare(String(y.date)))[0];
    const past = relevant.find(s => s.date < today);
    const sess = (s: any) => s ? { title: s.title || s.session_name || 'Session', date: s.date, status: s.status } : null;

    let phaseOut: DossierModel['phase'] = null;
    for (const plan of (input.periodizationPlans || [])) {
        const ok = (plan.targetType === 'Individual' && plan.targetId === athleteId) || (plan.targetType === 'Team' && teamId && plan.targetId === teamId);
        if (!ok) continue;
        const phase = (plan.phases || []).find((ph: any) => (ph.startDate || '') <= today && today <= (ph.endDate || '9999-12-31'));
        if (!phase) continue;
        const block = (phase.blocks || []).find((b: any) => (b.startDate || '') <= today && today <= (b.endDate || '9999-12-31'));
        const start = parseIso(phase.startDate).getTime();
        const end = phase.endDate ? parseIso(phase.endDate).getTime() : start + 28 * 86400000;
        phaseOut = {
            name: phase.name, startDate: phase.startDate, endDate: phase.endDate || null, trainingPhase: phase.trainingPhase || null,
            progress: Math.min(Math.max((parseIso(today).getTime() - start) / Math.max(end - start, 1), 0), 1),
            planName: plan.name || null,
            block: block ? { name: block.name || block.label || null, intensityLevel: block.intensityLevel || null, volumeLevel: block.volumeLevel || null } : null,
        };
        break;
    }

    // ── Insights (rule-based observations, no advice) ──
    const insights: DossierModel['insights'] = [];
    const flatWellness = latestDaily && fresh ? [{
        athleteId, date: latestDaily.session_date,
        fatigue: latestDaily.responses?.fatigue, soreness: latestDaily.responses?.soreness,
        stress: latestDaily.responses?.stress, sleep: latestDaily.responses?.sleep_quality,
    }] : [];
    // Reuse the Wellness Hub's risk reasoning so both pages describe risk identically.
    // When the ratio isn't reliable, pass a neutral result so only wellness reasons fire.
    const reasoningInput = acwrState === 'ok' ? acwrResult : { ratio: 1, acute: 0, chronic: 0, loads: [], ratioHistory: [] };
    try {
        for (const r of ACWR_UTILS.getAthleteRiskReasoning(reasoningInput, flatWellness, [], athleteId)) {
            insights.push({ severity: r.severity, category: r.category, text: r.text });
        }
    } catch { /* non-fatal */ }
    if (acwrState === 'ok' && acwrValue != null && acwrValue >= 0.8 && acwrValue <= 1.3) {
        insights.push({ severity: 'positive', category: 'ACWR', text: `ACWR ${acwrValue.toFixed(2)} — within the optimal 0.8–1.3 range.` });
    }
    if (acwrState === 'gathering' || acwrState === 'stale') insights.push({ severity: 'info', category: 'ACWR', text: acwrText + '.' });
    if (readinessScore != null) {
        if (readinessScore < 4) insights.push({ severity: 'warning', category: 'Readiness', text: `Readiness ${readinessScore.toFixed(1)}/10 — well below this athlete's usual.` });
        else if (readinessScore >= 8) insights.push({ severity: 'positive', category: 'Readiness', text: `Readiness ${readinessScore.toFixed(1)}/10 — above this athlete's usual.` });
    }
    const hours = latestDaily && fresh ? latestDaily.responses?.sleep_hours : null;
    if (typeof hours === 'number' && hours > 0 && hours < 6) insights.push({ severity: 'warning', category: 'Sleep', text: `Slept ${hours}h before the last check-in — under 6 hours.` });
    if (!fresh && latestDaily) insights.push({ severity: 'info', category: 'Wellness', text: `No wellness check-in for ${checkinDays} days.` });
    const openFlags = concerns.filter(c => c.kind === 'flag');
    if (openFlags.length) insights.push({ severity: openFlags.some(f => f.severity === 'red') ? 'critical' : 'warning', category: 'Flags', text: `${openFlags.length} open wellness flag${openFlags.length > 1 ? 's' : ''} awaiting a deep check.` });
    const dc = concerns.filter(c => c.kind === 'injury' || c.kind === 'illness');
    if (dc.length) insights.push({ severity: 'warning', category: 'Deep check', text: `${dc[0].title} (${fmtDate(dc[0].date)}).` });
    if (gpsStatus.state === 'ok' && gpsOut.latest?.totalDistance != null && avgDistance && prev.length >= 3) {
        const pct = Math.round(((gpsOut.latest.totalDistance - avgDistance) / avgDistance) * 100);
        const km = (m: number) => `${(m / 1000).toFixed(1)} km`;
        if (pct >= 30) insights.push({ severity: 'warning', category: 'GPS', text: `Latest GPS distance ${km(gpsOut.latest.totalDistance)} — ${pct}% above the previous ${prev.length}-session average (${km(avgDistance)}).` });
        else if (pct <= -30) insights.push({ severity: 'info', category: 'GPS', text: `Latest GPS distance ${km(gpsOut.latest.totalDistance)} — ${Math.abs(pct)}% below the previous ${prev.length}-session average (${km(avgDistance)}).` });
    }
    const sevRank = { critical: 0, warning: 1, info: 2, positive: 3 } as const;
    insights.sort((x, y) => sevRank[x.severity] - sevRank[y.severity]);

    return {
        v: 2,
        generatedAt: now.toISOString(),
        athlete: {
            id: athleteId, name: a.name || 'Athlete', position: a.position || null, sport: a.sport || null,
            team_name: input.teamName || null, age: a.age ?? null, gender: a.gender || null,
            height_cm: a.height_cm ?? null, weight_kg: a.weight_kg ?? null, image_url: a.image_url || null,
            goals: a.goals || null, notes: input.includeNotes ? (a.notes || null) : null,
        },
        availability: { level, label: availLabel, detail: availDetail },
        checkin: { lastDate: latestDaily?.session_date || null, daysAgo: checkinDays, fresh, label: checkinLabel },
        readiness,
        insights: insights.slice(0, 5),
        wellness: { status: wellnessStatus, entries: last7.length, rows: wellnessRowsOut, postSession },
        concerns: concernsOut,
        load: {
            status: loadStatus, unit: meta.unit, methodLabel: meta.label,
            acwr: { state: acwrState, value: acwrValue, zone: zone.zone, tone: zone.tone, text: acwrText },
            series, last7: sumRange(0, 7), prev7: sumRange(7, 14),
        },
        gps: gpsOut,
        testing: { status: testingStatus, total: cards.length, groups, progression, defaultProgressionKey: progression[0]?.key || null },
        injuries: { status: injuriesStatus, active: activeInj, history: historyInj },
        tonnage: tonnageOut,
        program: { current: sess(upcoming), previous: sess(past) },
        phase: phaseOut,
    };
}
