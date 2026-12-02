/**
 * DossierView — renders a DossierModel (utils/dossierModel.ts).
 * Shared by the authenticated dossier page and the public share page
 * (snapshot v2 + live) so they always look the same.
 *
 * Layout rules:
 *  - Sections with current data render in the main flow.
 *  - Sections whose data is older than their cutoff render collapsed further down,
 *    with a one-line note (e.g. "Testing data is over a year ago — last test …").
 *  - Sections with no data render as a single quiet line in "No data to display".
 */
import React, { useMemo, useState } from 'react';
import {
    GaugeIcon, HeartIcon, AlertTriangleIcon, FlaskConicalIcon, DumbbellIcon, CalendarDaysIcon,
    ActivityIcon, ShieldIcon, ChevronDownIcon, ChevronRightIcon, LightbulbIcon, MapPinIcon,
    TrendingUpIcon, TrendingDownIcon, MinusIcon, CheckCircle2Icon, FlagIcon, InfoIcon,
} from 'lucide-react';
import {
    ComposedChart, BarChart, Bar, Line, LineChart, XAxis, YAxis, CartesianGrid, Tooltip,
    ResponsiveContainer, ReferenceArea, Cell,
} from 'recharts';
import { CustomSelect } from '../ui/CustomSelect';
import type { DossierModel, SectionState, Tone } from '../../utils/dossierModel';
import { fmtDate, relDays, daysSince } from '../../utils/dossierModel';

// ── Theme bits ──────────────────────────────────────────────────────────────

const TONE: Record<Tone, string> = {
    emerald: 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/40',
    amber:   'bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-900/40',
    rose:    'bg-rose-50 dark:bg-rose-900/20 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-900/40',
    sky:     'bg-sky-50 dark:bg-sky-900/20 text-sky-700 dark:text-sky-400 border-sky-200 dark:border-sky-900/40',
    slate:   'bg-slate-50 dark:bg-[#0F1C30] text-slate-600 dark:text-[#CBD5E1] border-slate-200 dark:border-[#243A58]',
};
const TONE_HEX: Record<Tone, string> = { emerald: '#10b981', amber: '#f59e0b', rose: '#ef4444', sky: '#0ea5e9', slate: '#94a3b8' };
const AVAIL = {
    available:   { dot: 'bg-emerald-500', cls: TONE.emerald },
    modified:    { dot: 'bg-amber-500',   cls: TONE.amber },
    unavailable: { dot: 'bg-rose-500',    cls: TONE.rose },
    unknown:     { dot: 'bg-slate-400',   cls: TONE.slate },
};

const chartTheme = (dark: boolean) => dark
    ? { grid: '#1A2D48', tick: '#94A3B8', tooltip: { background: '#0F1C30', border: '1px solid #243A58', fontSize: 11, color: '#E2E8F0', borderRadius: 8 } }
    : { grid: '#f1f5f9', tick: '#94a3b8', tooltip: { background: '#ffffff', border: '1px solid #e2e8f0', fontSize: 11, color: '#1e293b', borderRadius: 8 } };

const km = (m: number | null | undefined) => (m == null ? '—' : m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);
const num = (n: number) => Math.round(n).toLocaleString();

// ── Primitives ──────────────────────────────────────────────────────────────

const Card: React.FC<{ icon?: any; title: string; trailing?: React.ReactNode; children: React.ReactNode; className?: string; bodyClass?: string }> =
    ({ icon: Icon, title, trailing, children, className = '', bodyClass = 'p-4 sm:p-5' }) => (
    <section className={`bg-white dark:bg-[#132338] border border-slate-200 dark:border-[#243A58] rounded-xl shadow-sm ${className}`}>
        <header className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-slate-100 dark:border-[#1A2D48]">
            <div className="flex items-center gap-2 min-w-0">
                {Icon && <Icon size={14} className="text-indigo-500 dark:text-indigo-300 shrink-0" />}
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-[#E2E8F0] truncate">{title}</h3>
            </div>
            {trailing && <div className="shrink-0 flex items-center gap-2">{trailing}</div>}
        </header>
        <div className={bodyClass}>{children}</div>
    </section>
);

const Pill: React.FC<{ tone: Tone; children: React.ReactNode; className?: string }> = ({ tone, children, className = '' }) => (
    <span className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${TONE[tone]} ${className}`}>{children}</span>
);

const Muted: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className = '' }) => (
    <span className={`text-[10px] text-slate-400 dark:text-[#94A3B8] ${className}`}>{children}</span>
);

const Spark: React.FC<{ data: number[]; color: string; height?: number }> = ({ data, color, height = 22 }) => {
    if (data.length < 2) return <div style={{ height }} />;
    const min = Math.min(...data); const max = Math.max(...data); const range = Math.max(max - min, 0.001);
    const pts = data.map((v, i) => `${((i / (data.length - 1)) * 100).toFixed(1)},${(height - ((v - min) / range) * (height - 4) - 2).toFixed(1)}`).join(' ');
    const last = pts.split(' ').pop()!.split(',');
    return (
        <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }}>
            <polyline points={pts} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
            <circle cx={last[0]} cy={last[1]} r="2" fill={color} />
        </svg>
    );
};

const Collapsible: React.FC<{ icon?: any; title: string; note?: string; badge?: React.ReactNode; defaultOpen?: boolean; children: React.ReactNode }> =
    ({ icon: Icon, title, note, badge, defaultOpen = false, children }) => {
    const [open, setOpen] = useState(defaultOpen);
    return (
        <div className="space-y-2">
            <button onClick={() => setOpen(o => !o)}
                className="w-full flex items-center justify-between gap-3 px-4 sm:px-5 py-2.5 text-left bg-white dark:bg-[#132338] border border-slate-200 dark:border-[#243A58] rounded-xl hover:bg-slate-50 dark:hover:bg-[#1A2D48] transition-colors">
                <div className="flex items-center gap-2 min-w-0">
                    {Icon && <Icon size={14} className="text-slate-400 dark:text-[#94A3B8] shrink-0" />}
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-[#CBD5E1] shrink-0">{title}</span>
                    {badge}
                    {note && <span className="text-[11px] text-slate-400 dark:text-[#94A3B8] truncate">· {note}</span>}
                </div>
                <span className="inline-flex items-center gap-1 text-[10px] text-slate-400 dark:text-[#94A3B8] shrink-0">
                    {open ? 'Hide' : 'Show'} {open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                </span>
            </button>
            {open && children}
        </div>
    );
};

// ── Profile ─────────────────────────────────────────────────────────────────

const ProfileCard: React.FC<{ m: DossierModel; avatar: React.ReactNode; actions?: React.ReactNode }> = ({ m, avatar, actions }) => {
    const a = m.athlete;
    const av = AVAIL[m.availability.level];
    const facts = [
        a.age ? `${a.age} yrs` : null, a.gender, a.height_cm ? `${a.height_cm} cm` : null, a.weight_kg ? `${a.weight_kg} kg` : null,
    ].filter(Boolean);
    return (
        <section className="bg-white dark:bg-[#132338] border border-slate-200 dark:border-[#243A58] rounded-xl shadow-sm p-5 lg:sticky lg:top-4">
            <div className="flex lg:flex-col items-center lg:text-center gap-4">
                <div className="shrink-0">{avatar}</div>
                <div className="min-w-0 flex-1">
                    <h1 className="text-lg font-bold text-slate-900 dark:text-[#E2E8F0] leading-tight">{a.name}</h1>
                    <div className="text-xs font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-300 mt-1">
                        {[a.position, a.sport].filter(Boolean).join(' · ') || 'Athlete'}
                    </div>
                    {a.team_name && (
                        <div className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-[#CBD5E1] mt-1"><ShieldIcon size={11} /> {a.team_name}</div>
                    )}
                    {facts.length > 0 && <div className="text-[11px] text-slate-400 dark:text-[#94A3B8] mt-1">{facts.join(' · ')}</div>}
                </div>
            </div>

            <div className="mt-4 pt-4 border-t border-slate-100 dark:border-[#1A2D48] space-y-2">
                <div className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border ${av.cls}`}>
                    <span className="inline-flex items-center gap-2 text-xs font-semibold">
                        <span className={`w-2.5 h-2.5 rounded-full ${av.dot} ${m.availability.level !== 'unknown' ? 'shadow-[0_0_0_3px_rgba(0,0,0,0.04)]' : ''}`} />
                        {m.availability.label}
                    </span>
                    <span className="text-[9px] uppercase tracking-wide opacity-70">Availability</span>
                </div>
                <div className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border ${TONE.slate}`}>
                    <span className="inline-flex items-center gap-2 text-xs font-semibold">
                        <span className="w-2.5 h-2.5 rounded-full" style={{ background: m.readiness.score != null ? m.readiness.color : '#94a3b8' }} />
                        {m.readiness.score != null ? <span className="text-slate-800 dark:text-[#E2E8F0]">{m.readiness.label}</span> : <span>—</span>}
                    </span>
                    <span className="text-[9px] uppercase tracking-wide opacity-70">Readiness</span>
                </div>
                <p className="text-[10px] text-slate-400 dark:text-[#94A3B8] leading-snug">{m.availability.detail}</p>
            </div>

            {actions && <div className="mt-4 flex lg:justify-center gap-2 flex-wrap">{actions}</div>}
        </section>
    );
};

// ── Glance tiles ────────────────────────────────────────────────────────────

const GlanceTiles: React.FC<{ m: DossierModel }> = ({ m }) => {
    const tiles: { label: string; value: React.ReactNode; sub: React.ReactNode; tone: Tone }[] = [];
    if (m.load.status.state !== 'empty') {
        const ac = m.load.acwr;
        tiles.push({ label: 'ACWR', value: ac.value != null ? ac.value.toFixed(2) : '—', sub: ac.value != null ? ac.zone : ac.text, tone: ac.value != null ? ac.tone : 'slate' });
        const diff = m.load.prev7 > 0 ? Math.round(((m.load.last7 - m.load.prev7) / m.load.prev7) * 100) : null;
        tiles.push({ label: `Load · 7 days`, value: <>{num(m.load.last7)} <span className="text-xs font-medium opacity-60">{m.load.unit}</span></>, sub: diff != null ? `${diff >= 0 ? '+' : ''}${diff}% vs previous 7 days` : 'Previous 7 days: no load', tone: 'slate' });
    }
    if (m.gps.status.state !== 'empty' && m.gps.latest) {
        tiles.push({ label: 'Last GPS distance', value: km(m.gps.latest.totalDistance), sub: `${relDays(daysSince(m.gps.latest.date, new Date()))} · ${fmtDate(m.gps.latest.date)}`, tone: 'slate' });
    }
    if (m.testing.status.state !== 'empty') {
        const d = daysSince(m.testing.status.lastDate, new Date());
        tiles.push({ label: 'Last test', value: d != null ? `${d} days` : '—', sub: `ago · ${fmtDate(m.testing.status.lastDate)}`, tone: d != null && d > 90 ? 'amber' : 'slate' });
    }
    if (!tiles.length) return null;
    return (
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
            {tiles.map(t => (
                <div key={t.label} className={`rounded-xl border px-4 py-3 ${TONE[t.tone]}`}>
                    <div className="text-[10px] font-semibold uppercase tracking-wide opacity-70">{t.label}</div>
                    <div className="text-xl font-bold leading-tight mt-1">{t.value}</div>
                    <div className="text-[10px] mt-1 opacity-70 truncate">{t.sub}</div>
                </div>
            ))}
        </div>
    );
};

// ── Insights ────────────────────────────────────────────────────────────────

const INSIGHT_STYLE = {
    critical: { icon: AlertTriangleIcon, cls: 'text-rose-500' },
    warning:  { icon: AlertTriangleIcon, cls: 'text-amber-500' },
    info:     { icon: InfoIcon,          cls: 'text-sky-500' },
    positive: { icon: CheckCircle2Icon,  cls: 'text-emerald-500' },
};
const InsightsCard: React.FC<{ m: DossierModel }> = ({ m }) => (
    <Card icon={LightbulbIcon} title="Key Insights" trailing={<Muted>From ACWR, wellness & GPS</Muted>}>
        <ul className="space-y-2">
            {m.insights.map((ins, i) => {
                const S = INSIGHT_STYLE[ins.severity];
                return (
                    <li key={i} className="flex items-start gap-2.5">
                        <S.icon size={15} className={`${S.cls} shrink-0 mt-0.5`} />
                        <span className="text-[13px] text-slate-700 dark:text-[#E2E8F0] leading-snug">{ins.text}</span>
                    </li>
                );
            })}
        </ul>
    </Card>
);

// ── Wellness ────────────────────────────────────────────────────────────────

const WellnessCard: React.FC<{ m: DossierModel; hubLink?: React.ReactNode }> = ({ m, hubLink }) => {
    const w = m.wellness; const c = m.concerns;
    return (
        <Card icon={HeartIcon} title="Wellness — Daily Check" trailing={
            <>
                {m.checkin.lastDate && <Muted>{m.checkin.fresh ? m.checkin.label : `Last ${fmtDate(m.checkin.lastDate)}`}</Muted>}
                {w.entries > 0 && <Pill tone="slate">Last {w.entries} check-in{w.entries > 1 ? 's' : ''}</Pill>}
            </>
        }>
            {w.rows.length > 0 ? (
                <div className="divide-y divide-slate-100 dark:divide-[#1A2D48]">
                    {w.rows.map(r => (
                        <div key={r.key} className="grid grid-cols-[minmax(90px,1fr)_64px_minmax(60px,1.2fr)_70px] sm:grid-cols-[150px_70px_1fr_80px] items-center gap-3 py-2">
                            <span className="text-[13px] text-slate-700 dark:text-[#E2E8F0]">{r.label}</span>
                            <span className="text-sm font-bold text-slate-900 dark:text-[#E2E8F0] tabular-nums">
                                {r.value != null ? (r.unit === 'h' ? r.value.toFixed(1) : r.value) : '—'}
                                <span className="text-[10px] font-medium text-slate-400 dark:text-[#94A3B8] ml-0.5">{r.value != null ? r.unit : ''}</span>
                            </span>
                            <Spark data={r.series} color={TONE_HEX[r.tone === 'slate' ? 'sky' : r.tone]} />
                            <span className="justify-self-end">{r.tag ? <Pill tone={r.tone}>{r.tag}</Pill> : null}</span>
                        </div>
                    ))}
                    {w.postSession && (
                        <div className="grid grid-cols-[minmax(90px,1fr)_auto] sm:grid-cols-[150px_1fr] items-center gap-3 py-2">
                            <span className="text-[13px] text-slate-700 dark:text-[#E2E8F0]">Post-session</span>
                            <span className="justify-self-end sm:justify-self-start"><Pill tone={w.postSession.tone}>{w.postSession.label}</Pill></span>
                        </div>
                    )}
                </div>
            ) : (
                <p className="text-xs text-slate-400 dark:text-[#94A3B8] italic">No recent daily check-ins.</p>
            )}
            {w.rows.some(r => r.tag === 'Usual' || r.tag === 'Watch' || r.tag === 'Concern' || (r.tag === 'Good' && r.tone === 'emerald')) && (
                <p className="text-[10px] text-slate-400 dark:text-[#94A3B8] mt-2">Status compares each answer to this athlete's own last 28 days.</p>
            )}

            {c.count > 0 && (
                <ConcernsList m={m} />
            )}
            {hubLink && <div className="mt-3 text-right">{hubLink}</div>}
        </Card>
    );
};

const ConcernsList: React.FC<{ m: DossierModel }> = ({ m }) => {
    const [open, setOpen] = useState(false);
    const c = m.concerns;
    const tone: Tone = c.highest === 'red' ? 'rose' : 'amber';
    return (
        <div className={`mt-4 rounded-lg border ${TONE[tone]}`}>
            <button onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left">
                <span className="inline-flex items-center gap-2 text-xs font-semibold">
                    <FlagIcon size={13} /> Flags &amp; concerns
                    <span className={`inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold text-white ${c.highest === 'red' ? 'bg-rose-500' : 'bg-amber-500'}`}>{c.count}</span>
                </span>
                {open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
            </button>
            {open && (
                <ul className="border-t border-current/10 divide-y divide-slate-200/60 dark:divide-[#243A58] bg-white/60 dark:bg-[#0F1C30]/60 rounded-b-lg">
                    {c.items.map((it, i) => (
                        <li key={i} className="flex items-start gap-2.5 px-3 py-2">
                            <span className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${it.severity === 'red' ? 'bg-rose-500' : 'bg-amber-500'}`} />
                            <div className="min-w-0 flex-1">
                                <div className="flex items-baseline justify-between gap-2">
                                    <span className="text-[12px] font-semibold text-slate-800 dark:text-[#E2E8F0]">{it.title}</span>
                                    <Muted className="shrink-0">{fmtDate(it.date)}</Muted>
                                </div>
                                {it.detail && <div className="text-[11px] text-slate-500 dark:text-[#CBD5E1]">{it.detail}</div>}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
};

// ── Load & ACWR ─────────────────────────────────────────────────────────────

const LoadCard: React.FC<{ m: DossierModel; dark: boolean }> = ({ m, dark }) => {
    const L = m.load; const ac = L.acwr; const th = chartTheme(dark);
    const hasAcwrLine = L.series.some(p => p.acwr != null);
    return (
        <Card icon={GaugeIcon} title="Training Load & ACWR" trailing={<Pill tone={ac.value != null ? ac.tone : 'slate'}>{ac.value != null ? `${ac.value.toFixed(2)} · ${ac.zone}` : ac.text}</Pill>}>
            {ac.value != null && (
                <div className="mb-4">
                    <div className="relative h-2.5 rounded-full overflow-hidden flex">
                        <div className="bg-sky-200 dark:bg-sky-900/60" style={{ width: '40%' }} />
                        <div className="bg-emerald-200 dark:bg-emerald-900/60" style={{ width: '25%' }} />
                        <div className="bg-amber-200 dark:bg-amber-900/60" style={{ width: '10%' }} />
                        <div className="bg-rose-200 dark:bg-rose-900/60" style={{ width: '25%' }} />
                        <div className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white dark:bg-[#132338] border-2 border-slate-700 dark:border-white shadow"
                             style={{ left: `calc(${Math.min(Math.max(ac.value, 0), 2) / 2 * 100}% - 7px)` }} />
                    </div>
                    <div className="flex justify-between text-[9px] text-slate-400 dark:text-[#94A3B8] mt-1.5"><span>0.0</span><span>0.8</span><span>1.3</span><span>1.5</span><span>2.0+</span></div>
                </div>
            )}
            <div className="flex items-baseline justify-between mb-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-[#CBD5E1]">Daily load · last 28 days</span>
                <Muted>{L.methodLabel} ({L.unit})</Muted>
            </div>
            <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={L.series} margin={{ top: 6, right: hasAcwrLine ? 0 : 8, left: -12, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke={th.grid} vertical={false} />
                        <XAxis dataKey="label" tick={{ fontSize: 9, fill: th.tick }} interval="preserveStartEnd" minTickGap={24} />
                        <YAxis yAxisId="load" tick={{ fontSize: 9, fill: th.tick }} width={40} />
                        {hasAcwrLine && <YAxis yAxisId="acwr" orientation="right" domain={[0, 2]} tick={{ fontSize: 9, fill: th.tick }} width={28} />}
                        {hasAcwrLine && <ReferenceArea yAxisId="acwr" y1={0.8} y2={1.3} fill="#10b981" fillOpacity={0.08} />}
                        <Bar yAxisId="load" dataKey="load" name={`Load (${L.unit})`} fill={dark ? '#4f46e5' : '#a5b4fc'} radius={[3, 3, 0, 0]} maxBarSize={14} />
                        {hasAcwrLine && <Line yAxisId="acwr" dataKey="acwr" name="ACWR" stroke="#f59e0b" strokeWidth={2} dot={false} connectNulls />}
                        <Tooltip contentStyle={th.tooltip} labelFormatter={(_l: any, p: any) => fmtDate(p?.[0]?.payload?.date)}
                                 formatter={(v: any, n: any) => [n === 'ACWR' ? Number(v).toFixed(2) : num(Number(v)), n]} />
                    </ComposedChart>
                </ResponsiveContainer>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[10px] text-slate-500 dark:text-[#CBD5E1]">
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-indigo-400" /> Daily load</span>
                {hasAcwrLine && <span className="inline-flex items-center gap-1"><span className="w-3 h-0.5 bg-amber-500" /> ACWR (right axis)</span>}
                {hasAcwrLine && <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-emerald-500/30" /> Optimal 0.8–1.3</span>}
                <span className="ml-auto">7 days: <b className="text-slate-700 dark:text-[#E2E8F0]">{num(L.last7)}</b> · previous 7: {num(L.prev7)}</span>
            </div>
        </Card>
    );
};

// ── GPS ─────────────────────────────────────────────────────────────────────

const GpsCard: React.FC<{ m: DossierModel; dark: boolean }> = ({ m, dark }) => {
    const g = m.gps; const th = chartTheme(dark);
    if (!g.latest) return null;
    const pct = g.avgDistance && g.latest.totalDistance != null ? Math.round(((g.latest.totalDistance - g.avgDistance) / g.avgDistance) * 100) : null;
    const extras = [
        g.latest.hsr != null ? { label: 'HSR', value: km(g.latest.hsr) } : null,
        g.latest.sprintDistance != null ? { label: 'Sprint dist.', value: km(g.latest.sprintDistance) } : null,
        g.latest.maxSpeed != null ? { label: 'Max speed', value: `${g.latest.maxSpeed.toFixed(1)} km/h` } : null,
    ].filter(Boolean) as { label: string; value: string }[];
    return (
        <Card icon={MapPinIcon} title="GPS — Latest Session" trailing={<Muted>{fmtDate(g.latest.date)}</Muted>}>
            <div className="flex items-end justify-between gap-3">
                <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-[#CBD5E1]">Total distance</div>
                    <div className="text-3xl font-bold text-slate-900 dark:text-[#E2E8F0] leading-tight">{km(g.latest.totalDistance)}</div>
                    <Muted>{relDays(daysSince(g.latest.date, new Date()))}{g.latest.session ? ` · ${g.latest.session}` : ''}</Muted>
                </div>
                {pct != null && (
                    <Pill tone={Math.abs(pct) >= 30 ? 'amber' : 'slate'}>
                        {pct >= 0 ? <TrendingUpIcon size={11} /> : <TrendingDownIcon size={11} />}
                        {pct >= 0 ? '+' : ''}{pct}% vs last {g.avgCount} avg
                    </Pill>
                )}
            </div>
            {extras.length > 0 && (
                <div className="grid grid-cols-3 gap-2 mt-3">
                    {extras.map(x => (
                        <div key={x.label} className="rounded-lg border border-slate-100 dark:border-[#243A58] bg-slate-50 dark:bg-[#0F1C30] px-2.5 py-2">
                            <div className="text-[9px] uppercase tracking-wide text-slate-400 dark:text-[#94A3B8]">{x.label}</div>
                            <div className="text-sm font-semibold text-slate-800 dark:text-[#E2E8F0]">{x.value}</div>
                        </div>
                    ))}
                </div>
            )}
            {g.history.length > 1 && (
                <div className="h-24 mt-3">
                    <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={g.history} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                            <XAxis dataKey="label" tick={{ fontSize: 9, fill: th.tick }} interval="preserveStartEnd" minTickGap={16} />
                            <YAxis hide />
                            <Tooltip contentStyle={th.tooltip} labelFormatter={(_l: any, p: any) => fmtDate(p?.[0]?.payload?.date)} formatter={(v: any) => [km(Number(v)), 'Distance']} />
                            <Bar dataKey="distance" radius={[3, 3, 0, 0]} maxBarSize={18}>
                                {g.history.map((_, i) => <Cell key={i} fill={i === g.history.length - 1 ? '#6366f1' : (dark ? '#312e81' : '#c7d2fe')} />)}
                            </Bar>
                        </BarChart>
                    </ResponsiveContainer>
                </div>
            )}
        </Card>
    );
};

// ── Testing ─────────────────────────────────────────────────────────────────

const DeltaChip: React.FC<{ text: string | null; isBetter: boolean | null; delta: number | null }> = ({ text, isBetter, delta }) => {
    if (text == null || delta == null) return null;
    const cls = delta === 0 || isBetter == null ? 'text-slate-500 dark:text-[#CBD5E1]' : isBetter ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400';
    const Icon = delta === 0 ? MinusIcon : delta > 0 ? TrendingUpIcon : TrendingDownIcon;
    return <span className={`inline-flex items-center gap-0.5 text-[11px] font-semibold ${cls}`}><Icon size={11} />{text}</span>;
};

const TestingCard: React.FC<{ m: DossierModel; dark: boolean }> = ({ m, dark }) => {
    const T = m.testing; const th = chartTheme(dark);
    const [progKey, setProgKey] = useState<string>(T.defaultProgressionKey || '');
    const prog = T.progression.find(p => p.key === progKey) || T.progression[0];
    const rows = T.groups.flatMap(g => g.tests);
    return (
        <Card icon={FlaskConicalIcon} title="Testing" trailing={<Muted>{T.total} test{T.total !== 1 ? 's' : ''} · latest result each</Muted>}>
            <div className="space-y-4">
                {T.groups.map(g => (
                    <div key={g.category}>
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-[#CBD5E1] mb-2">{g.label}</div>
                        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2.5">
                            {g.tests.map(t => (
                                <div key={t.key} className="rounded-lg border border-slate-100 dark:border-[#243A58] bg-slate-50 dark:bg-[#0F1C30] px-3 py-2.5">
                                    <div className="text-[11px] font-medium text-slate-600 dark:text-[#CBD5E1] truncate" title={t.metricLabel ? `${t.label} — ${t.metricLabel}` : t.label}>{t.label}</div>
                                    <div className="text-xl font-bold text-slate-900 dark:text-[#E2E8F0] leading-tight mt-0.5">
                                        {t.valueText}<span className="text-[11px] font-medium text-slate-400 dark:text-[#94A3B8] ml-1">{t.value != null ? t.unit : ''}</span>
                                    </div>
                                    <div className="flex items-center justify-between gap-2 mt-0.5">
                                        <DeltaChip text={t.deltaText} isBetter={t.isBetter} delta={t.delta} />
                                        <Muted className="truncate">{t.dateLabel}</Muted>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                ))}

                {prog ? (
                    <div className="pt-2">
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-[#CBD5E1]">Progression</span>
                            {T.progression.length > 1 && (
                                <CustomSelect variant="filter" size="xs" value={prog.key} onChange={e => setProgKey(e.target.value)}>
                                    {T.progression.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
                                </CustomSelect>
                            )}
                        </div>
                        <div className="h-44">
                            <ResponsiveContainer width="100%" height="100%">
                                <LineChart data={prog.points.map(p => ({ ...p, label: fmtDate(p.date) }))} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke={th.grid} vertical={false} />
                                    <XAxis dataKey="label" tick={{ fontSize: 9, fill: th.tick }} interval="preserveStartEnd" minTickGap={24} />
                                    <YAxis tick={{ fontSize: 9, fill: th.tick }} domain={['auto', 'auto']} width={44} />
                                    <Tooltip contentStyle={th.tooltip} formatter={(v: any) => [`${v} ${prog.unit}`, prog.label]} />
                                    <Line dataKey="value" stroke="#6366f1" strokeWidth={2} dot={{ r: 3, fill: '#6366f1' }} activeDot={{ r: 5 }} />
                                </LineChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                ) : (
                    <p className="text-[11px] text-slate-400 dark:text-[#94A3B8] italic">Progression appears once a test has been repeated.</p>
                )}

                <div className="pt-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-[#CBD5E1] mb-2">Detailed data</div>
                    <div className="overflow-x-auto rounded-lg border border-slate-100 dark:border-[#243A58]">
                        <table className="w-full text-[12px]">
                            <thead className="bg-slate-50 dark:bg-[#0F1C30] text-[10px] uppercase tracking-wide text-slate-500 dark:text-[#94A3B8]">
                                <tr>
                                    <th className="text-left font-semibold px-3 py-2">Test</th>
                                    <th className="text-right font-semibold px-3 py-2">Current</th>
                                    <th className="text-right font-semibold px-3 py-2">Previous</th>
                                    <th className="text-right font-semibold px-3 py-2">Change</th>
                                    <th className="text-right font-semibold px-3 py-2 whitespace-nowrap">Tested</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-[#1A2D48]">
                                {rows.map(t => (
                                    <tr key={t.key} className="text-slate-700 dark:text-[#E2E8F0]">
                                        <td className="px-3 py-1.5">
                                            {t.label}
                                            {t.metricLabel && t.metricLabel !== t.label && <span className="text-[10px] text-slate-400 dark:text-[#94A3B8]"> · {t.metricLabel}</span>}
                                        </td>
                                        <td className="px-3 py-1.5 text-right font-semibold tabular-nums whitespace-nowrap">{t.valueText} {t.value != null ? t.unit : ''}</td>
                                        <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap text-slate-500 dark:text-[#CBD5E1]">{t.previousText != null ? `${t.previousText} ${t.unit}` : '—'}</td>
                                        <td className="px-3 py-1.5 text-right whitespace-nowrap">{t.deltaText != null ? <DeltaChip text={t.deltaText} isBetter={t.isBetter} delta={t.delta} /> : <Muted>—</Muted>}</td>
                                        <td className="px-3 py-1.5 text-right whitespace-nowrap text-slate-500 dark:text-[#CBD5E1]">{fmtDate(t.date)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        </Card>
    );
};

// ── Injuries ────────────────────────────────────────────────────────────────

const InjuriesCard: React.FC<{ m: DossierModel }> = ({ m }) => {
    const I = m.injuries;
    return (
        <Card icon={AlertTriangleIcon} title="Injuries (Physio Reports)" trailing={<Muted>{I.active.length} active · {I.history.length} closed</Muted>}>
            <div className="space-y-4">
                {I.active.length > 0 ? (
                    <div className="grid sm:grid-cols-2 gap-2">
                        {I.active.map((inj, i) => (
                            <div key={i} className="bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-900/40 rounded-lg p-3">
                                <div className="flex items-start justify-between gap-3">
                                    <div className="text-sm font-semibold text-rose-700 dark:text-rose-300">{inj.area}</div>
                                    {inj.severity && <span className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 bg-rose-200 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300 rounded shrink-0">{inj.severity}</span>}
                                </div>
                                {inj.type && <div className="text-[11px] text-rose-600 dark:text-rose-400">{inj.type}</div>}
                                {(inj.status || inj.rtp) && <div className="text-[11px] text-rose-600 dark:text-rose-400">{[inj.status, inj.rtp].filter(Boolean).join(' · ')}</div>}
                                {inj.date && <div className="text-[10px] text-rose-500/70 dark:text-rose-400/70 mt-1">Injured {fmtDate(inj.date)}{inj.daysSince != null ? ` · day ${inj.daysSince}` : ''}</div>}
                                {inj.notes && <div className="text-[11px] text-rose-600 dark:text-rose-400/80 mt-2 italic">"{inj.notes}"</div>}
                            </div>
                        ))}
                    </div>
                ) : (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1.5"><CheckCircle2Icon size={13} /> No active injuries.</p>
                )}
                {I.history.length > 0 && (
                    <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-[#CBD5E1] mb-2">History</div>
                        <div className="space-y-1.5">
                            {I.history.map((inj, i) => (
                                <div key={i} className="flex items-center gap-3 px-3 py-2 bg-slate-50 dark:bg-[#0F1C30] border border-slate-100 dark:border-[#243A58] rounded-lg">
                                    <CheckCircle2Icon size={14} className="text-emerald-500 shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <div className="text-xs font-medium text-slate-700 dark:text-[#E2E8F0] truncate">{inj.area}{inj.type ? ` — ${inj.type}` : ''}</div>
                                        <Muted>{fmtDate(inj.date)}</Muted>
                                    </div>
                                    {inj.severity && <span className="text-[9px] font-medium uppercase tracking-wide text-slate-500 dark:text-[#CBD5E1]">{inj.severity}</span>}
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </Card>
    );
};

// ── Tonnage ─────────────────────────────────────────────────────────────────

const TonnageCard: React.FC<{ m: DossierModel; dark: boolean }> = ({ m, dark }) => {
    const T = m.tonnage; const th = chartTheme(dark);
    const pct = T.avg4 > 0 ? Math.round(((T.thisWeek - T.avg4) / T.avg4) * 100) : null;
    return (
        <Card icon={DumbbellIcon} title="Planned Tonnage" trailing={pct != null ? <Pill tone="slate">This week {pct >= 0 ? '+' : ''}{pct}% vs 4-wk avg</Pill> : <Muted>Last {T.weeks.length} weeks</Muted>}>
            <div className="h-36">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={T.weeks} margin={{ top: 4, right: 8, left: -8, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke={th.grid} vertical={false} />
                        <XAxis dataKey="week" tick={{ fontSize: 9, fill: th.tick }} interval="preserveStartEnd" minTickGap={18} />
                        <YAxis tick={{ fontSize: 9, fill: th.tick }} tickFormatter={(v) => v >= 1000 ? `${(v / 1000).toFixed(1)}t` : v} width={40} />
                        <Tooltip contentStyle={th.tooltip} labelFormatter={(_l: any, p: any) => `Week of ${fmtDate(p?.[0]?.payload?.date)}`} formatter={(v: any) => [`${num(Number(v))} kg`, 'Planned tonnage']} />
                        <Bar dataKey="tonnage" radius={[3, 3, 0, 0]} maxBarSize={28}>
                            {T.weeks.map((_, i) => <Cell key={i} fill={i === T.weeks.length - 1 ? '#6366f1' : (dark ? '#312e81' : '#c7d2fe')} />)}
                        </Bar>
                    </BarChart>
                </ResponsiveContainer>
            </div>
        </Card>
    );
};

// ── Program & phase ─────────────────────────────────────────────────────────

const ProgramCard: React.FC<{ m: DossierModel; plannerLink?: React.ReactNode }> = ({ m, plannerLink }) => {
    const p = m.program; const ph = m.phase;
    return (
        <Card icon={CalendarDaysIcon} title="Programme & Phase" trailing={plannerLink}>
            <div className="grid sm:grid-cols-2 gap-3">
                <div className="bg-indigo-50 dark:bg-indigo-600/10 border border-indigo-200 dark:border-indigo-500/30 rounded-lg p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-300 mb-1">Next session</div>
                    {p.current ? <><div className="text-sm font-semibold text-slate-800 dark:text-[#E2E8F0]">{p.current.title}</div><Muted>{fmtDate(p.current.date)}</Muted></> : <Muted>None scheduled</Muted>}
                </div>
                <div className="bg-slate-50 dark:bg-[#0F1C30] border border-slate-200 dark:border-[#243A58] rounded-lg p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-[#CBD5E1] mb-1">Last session</div>
                    {p.previous ? <><div className="text-sm font-semibold text-slate-800 dark:text-[#E2E8F0]">{p.previous.title}</div><Muted>{fmtDate(p.previous.date)}</Muted></> : <Muted>None</Muted>}
                </div>
            </div>
            {ph && (
                <div className="mt-3">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <span className="text-sm font-semibold text-slate-800 dark:text-[#E2E8F0]">{ph.name}</span>
                        {ph.trainingPhase && <Pill tone="sky">{ph.trainingPhase}</Pill>}
                        {ph.block?.name && <Muted>Block: {ph.block.name}{ph.block.intensityLevel ? ` · ${ph.block.intensityLevel} intensity` : ''}{ph.block.volumeLevel ? ` · ${ph.block.volumeLevel} volume` : ''}</Muted>}
                    </div>
                    <div className="relative h-2 bg-slate-100 dark:bg-[#0F1C30] rounded-full overflow-hidden mt-2">
                        <div className="absolute inset-y-0 left-0 bg-indigo-500" style={{ width: `${Math.round(ph.progress * 100)}%` }} />
                    </div>
                    <div className="flex justify-between mt-1"><Muted>{fmtDate(ph.startDate)}</Muted><Muted>{Math.round(ph.progress * 100)}% through</Muted><Muted>{fmtDate(ph.endDate)}</Muted></div>
                </div>
            )}
        </Card>
    );
};

// ── View ────────────────────────────────────────────────────────────────────

export interface DossierViewProps {
    model: DossierModel;
    dark: boolean;
    avatar: React.ReactNode;
    profileActions?: React.ReactNode;
    wellnessHubLink?: React.ReactNode;
    plannerLink?: React.ReactNode;
    /** Notes & goals card — app renders an editable one; share passes a read-only one or nothing */
    notesCard?: React.ReactNode;
}

export const DossierView: React.FC<DossierViewProps> = ({ model: m, dark, avatar, profileActions, wellnessHubLink, plannerLink, notesCard }) => {
    const sections = useMemo(() => {
        const hasProgram = !!(m.program.current || m.program.previous || m.phase);
        const wellnessState: SectionState = m.wellness.status.state === 'empty' && m.concerns.count > 0 ? 'ok' : m.wellness.status.state;
        return [
            { id: 'wellness', title: 'Wellness', icon: HeartIcon, state: wellnessState, note: m.wellness.status.note, render: () => <WellnessCard m={m} hubLink={wellnessHubLink} /> },
            { id: 'load', title: 'Training Load & ACWR', icon: GaugeIcon, state: m.load.status.state, note: m.load.status.note, render: () => <LoadCard m={m} dark={dark} />, half: true },
            { id: 'gps', title: 'GPS', icon: MapPinIcon, state: m.gps.status.state, note: m.gps.status.note, render: () => <GpsCard m={m} dark={dark} />, half: true },
            { id: 'testing', title: 'Testing', icon: FlaskConicalIcon, state: m.testing.status.state, note: m.testing.status.note, render: () => <TestingCard m={m} dark={dark} /> },
            ...(m.injuries.status.hidden ? [] : [{ id: 'injuries', title: 'Injuries', icon: AlertTriangleIcon, state: m.injuries.status.state, note: m.injuries.status.note, render: () => <InjuriesCard m={m} /> }]),
            { id: 'tonnage', title: 'Planned Tonnage', icon: DumbbellIcon, state: m.tonnage.status.state, note: m.tonnage.status.note, render: () => <TonnageCard m={m} dark={dark} /> },
            { id: 'program', title: 'Programme & Phase', icon: CalendarDaysIcon, state: (hasProgram ? 'ok' : 'empty') as SectionState, note: 'No sessions or periodisation phase to display', render: () => <ProgramCard m={m} plannerLink={plannerLink} /> },
        ];
    }, [m, dark, wellnessHubLink, plannerLink]);

    const ok = sections.filter(s => s.state === 'ok');
    const stale = sections.filter(s => s.state === 'stale');
    const empty = sections.filter(s => s.state === 'empty');

    // Pair load + GPS side by side only when both are present
    const okRendered: React.ReactNode[] = [];
    for (let i = 0; i < ok.length; i++) {
        const s = ok[i]; const next = ok[i + 1];
        if (s.half && next?.half) {
            okRendered.push(<div key={s.id + next.id} className="grid xl:grid-cols-2 gap-4">{s.render()}{next.render()}</div>);
            i++;
        } else {
            okRendered.push(<React.Fragment key={s.id}>{s.render()}</React.Fragment>);
        }
    }

    return (
        <div className="grid grid-cols-1 lg:grid-cols-[280px_minmax(0,1fr)] gap-4 items-start">
            <ProfileCard m={m} avatar={avatar} actions={profileActions} />
            <div className="space-y-4 min-w-0">
                <GlanceTiles m={m} />
                {m.insights.length > 0 && <InsightsCard m={m} />}
                {okRendered}
                {notesCard}
                {stale.map(s => (
                    <Collapsible key={s.id} icon={s.icon} title={s.title} note={s.note}>
                        {s.render()}
                    </Collapsible>
                ))}
                {empty.length > 0 && (
                    <div className="rounded-xl border border-dashed border-slate-200 dark:border-[#243A58] px-4 py-3">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 dark:text-[#94A3B8] mb-1.5">No data to display</div>
                        <div className="flex flex-wrap gap-x-5 gap-y-1">
                            {empty.map(s => (
                                <span key={s.id} className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-[#94A3B8]">
                                    <s.icon size={12} /> {s.note || s.title}
                                </span>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default DossierView;
