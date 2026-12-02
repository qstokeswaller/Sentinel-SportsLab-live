import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
    ArrowLeftIcon, EditIcon, Share2Icon, AlertTriangleIcon,
    BadgeCheckIcon, ChevronRightIcon, SaveIcon, XIcon,
} from 'lucide-react';
import { useAppState } from '../context/AppStateContext';
import { DatabaseService } from '../services/databaseService';
import { supabase } from '../lib/supabase';
import { AthleteAvatar } from '../components/roster/AthleteAvatar';
import { ShareAthleteModal } from '../components/athlete/ShareAthleteModal';
import { EditAthleteProfileModal } from '../components/athlete/EditAthleteProfileModal';
import { DossierView } from '../components/dossier/DossierView';
import { buildDossierModel } from '../utils/dossierModel';

// ────────────────────────────────────────────────────────────────────────
// Athlete Dossier — this page only GATHERS data (app state + per-athlete
// all-time fetches) and hands it to buildDossierModel; DossierView renders.
// The public share page renders the same model, so both always match.
// ────────────────────────────────────────────────────────────────────────

const mapInjuryRow = (r: any) => ({
    id: r.id, athleteId: r.athlete_id, athleteName: r.athlete_name,
    teamId: r.team_id, dateOfInjury: r.date_of_injury,
    ...(r.report_data || {}), createdAt: r.created_at, updatedAt: r.updated_at,
});

export const AthleteProfilePage: React.FC = () => {
    const { athleteId } = useParams<{ athleteId: string }>();
    const navigate = useNavigate();

    const {
        teams,
        wellnessResponses,
        injuryReports,
        loadRecords,
        acwrSettings,
        getAthleteAcwrOptions,
        scheduledSessions,
        handleUpdateAthlete,
        periodizationPlans,
        gpsData,
        gpsProfiles,
        isDarkMode,
    } = useAppState() as any;

    const { athlete, team } = useMemo(() => {
        for (const t of teams || []) {
            const found = (t.players || []).find((p: any) => p.id === athleteId);
            if (found) return { athlete: found, team: t };
        }
        return { athlete: null as any, team: null as any };
    }, [teams, athleteId]);

    const [editingNotes, setEditingNotes] = useState(false);
    const [notesDraft, setNotesDraft] = useState({ goals: '', notes: '' });
    const [savingNotes, setSavingNotes] = useState(false);
    const [shareOpen, setShareOpen] = useState(false);
    const [editProfileOpen, setEditProfileOpen] = useState(false);

    useEffect(() => {
        if (athlete) setNotesDraft({ goals: athlete.goals || '', notes: athlete.notes || '' });
    }, [athlete?.id]);

    // ── Per-athlete fetches ───────────────────────────────────────────
    // App state is org-wide and windowed (wellness 30d, tests/injuries 12mo),
    // so the dossier loads this athlete's history directly. Until each lands
    // (null), app state is used as the fallback.
    const [wellnessRows, setWellnessRows] = useState<any[] | null>(null);
    const [flags, setFlags] = useState<any[]>([]);
    const [classifications, setClassifications] = useState<any[]>([]);
    const [tests, setTests] = useState<any[] | null>(null);
    const [injuryRows, setInjuryRows] = useState<any[] | null>(null);
    const [tonnageRows, setTonnageRows] = useState<any[]>([]);

    useEffect(() => {
        if (!athlete?.id) return;
        const id = athlete.id;
        let cancelled = false;
        setWellnessRows(null); setTests(null); setInjuryRows(null);
        setFlags([]); setClassifications([]); setTonnageRows([]);
        const since = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
        const db = supabase as any;

        const run = async (label: string, fn: () => Promise<void>) => {
            try { await fn(); } catch (e) { console.error(`Dossier: failed to load ${label}:`, e); }
        };

        run('wellness', async () => {
            const { data, error } = await db.from('wellness_responses').select('*')
                .eq('athlete_id', id).gte('session_date', since(90))
                .order('session_date', { ascending: false });
            if (!cancelled && !error) setWellnessRows(data || []);
        });
        run('wellness flags', async () => {
            const { data, error } = await db.from('wellness_flags').select('*')
                .eq('athlete_id', id).gte('flag_date', since(60))
                .order('flag_date', { ascending: false });
            if (!cancelled && !error) setFlags(data || []);
        });
        run('injury classifications', async () => {
            const { data, error } = await db.from('injury_classifications').select('*')
                .eq('athlete_id', id).order('classification_date', { ascending: false }).limit(50);
            if (!cancelled && !error) setClassifications(data || []);
        });
        run('test history', async () => {
            const rows = await DatabaseService.fetchAssessmentsByAthlete(id);
            if (!cancelled && Array.isArray(rows)) {
                setTests(rows
                    .filter((a: any) => a.test_type !== 'kpi')
                    .map((a: any) => ({ ...(a.metrics || {}), id: a.id, date: a.date, type: a.test_type })));
            }
        });
        run('injury history', async () => {
            const { data, error } = await db.from('injury_reports').select('*')
                .eq('athlete_id', id).order('created_at', { ascending: false });
            if (!cancelled && !error) setInjuryRows((data || []).map(mapInjuryRow));
        });
        run('tonnage', async () => {
            const { data, error } = await db.from('planned_tonnage_log').select('date, total_tonnage')
                .eq('athlete_id', id).gte('date', since(70))
                .order('date', { ascending: true });
            if (!cancelled && !error) setTonnageRows(data || []);
        });

        return () => { cancelled = true; };
    }, [athlete?.id]);

    // ── Model ─────────────────────────────────────────────────────────
    const teamId: string | null = team?.id ?? null;
    const acwrEnabled = !!(athlete && teamId && (teamId === 't_private'
        ? acwrSettings?.[`ind_${athlete.id}`]?.enabled
        : acwrSettings?.[teamId]?.enabled));

    const gpsMapping = useMemo(() => {
        const profile = (gpsProfiles || []).find((p: any) => p.teamId === teamId);
        return Array.isArray(profile?.columnMapping) ? profile.columnMapping : null;
    }, [gpsProfiles, teamId]);

    const buildModel = (includeNotes: boolean, hideInjuries = false) => buildDossierModel({
        athlete,
        teamId,
        teamName: team?.name ?? null,
        wellnessRows: wellnessRows ?? (wellnessResponses || []).filter((w: any) => w.athlete_id === athlete.id),
        flags,
        classifications: hideInjuries ? [] : classifications,
        injuryReports: hideInjuries ? [] : (injuryRows ?? (injuryReports || []).filter((r: any) => (r.athleteId || r.athlete_id) === athlete.id)),
        tests: tests ?? (athlete.performanceMetrics || []),
        loadRecords: loadRecords || [],
        acwr: { enabled: acwrEnabled, options: acwrEnabled ? getAthleteAcwrOptions(athlete.id) : null },
        gpsRows: gpsData || [],
        gpsMapping,
        tonnageRows,
        scheduledSessions: scheduledSessions || [],
        periodizationPlans: periodizationPlans || [],
        includeNotes,
        hideInjuries,
    });

    const model = useMemo(() => (athlete ? buildModel(true) : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [athlete, team, wellnessRows, wellnessResponses, flags, classifications, injuryRows, injuryReports,
         tests, loadRecords, acwrEnabled, getAthleteAcwrOptions, gpsData, gpsMapping, tonnageRows,
         scheduledSessions, periodizationPlans]);

    const saveNotes = async () => {
        if (!athlete?.id) return;
        setSavingNotes(true);
        try {
            await handleUpdateAthlete(athlete.id, { goals: notesDraft.goals, notes: notesDraft.notes });
            setEditingNotes(false);
        } finally {
            setSavingNotes(false);
        }
    };

    if (!athlete || !model) {
        return (
            <div className="max-w-3xl mx-auto py-16 text-center">
                <div className="inline-flex items-center justify-center w-12 h-12 bg-slate-100 dark:bg-[#1A2D48] rounded-full mb-3">
                    <AlertTriangleIcon size={20} className="text-slate-400 dark:text-[#CBD5E1]" />
                </div>
                <h2 className="text-base font-semibold text-slate-800 dark:text-[#E2E8F0]">Athlete not found</h2>
                <p className="text-sm text-slate-500 dark:text-[#CBD5E1] mt-1 mb-4">This profile may have been removed or you don't have access.</p>
                <button
                    onClick={() => navigate('/clients')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium rounded-full transition-colors"
                >
                    <ArrowLeftIcon size={14} /> Back to Roster
                </button>
            </div>
        );
    }

    const linkCls = 'text-[11px] font-medium text-indigo-600 dark:text-indigo-300 hover:underline inline-flex items-center gap-1';
    const textareaCls = 'w-full h-24 bg-slate-50 dark:bg-[#0F1C30] border border-slate-200 dark:border-[#243A58] rounded-lg px-3 py-2 text-sm text-slate-900 dark:text-[#E2E8F0] resize-none outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400';

    const notesCard = (
        <section className="bg-white dark:bg-[#132338] border border-slate-200 dark:border-[#243A58] rounded-xl shadow-sm">
            <header className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-slate-100 dark:border-[#1A2D48]">
                <div className="flex items-center gap-2">
                    <BadgeCheckIcon size={14} className="text-indigo-500 dark:text-indigo-300" />
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-[#E2E8F0]">Notes & Goals</h3>
                </div>
                {!editingNotes ? (
                    <button onClick={() => setEditingNotes(true)} className={linkCls}><EditIcon size={11} /> Edit</button>
                ) : (
                    <div className="flex gap-3">
                        <button
                            onClick={() => { setEditingNotes(false); setNotesDraft({ goals: athlete.goals || '', notes: athlete.notes || '' }); }}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-[#CBD5E1] hover:text-slate-700 dark:hover:text-[#E2E8F0]"
                        >
                            <XIcon size={11} /> Cancel
                        </button>
                        <button onClick={saveNotes} disabled={savingNotes}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:underline disabled:opacity-50">
                            <SaveIcon size={11} /> {savingNotes ? 'Saving…' : 'Save'}
                        </button>
                    </div>
                )}
            </header>
            <div className="p-4 sm:p-5 grid sm:grid-cols-2 gap-4">
                {(['goals', 'notes'] as const).map(k => (
                    <div key={k}>
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-[#CBD5E1] mb-1.5">{k === 'goals' ? 'Goals' : 'Notes'}</div>
                        {editingNotes ? (
                            <textarea
                                value={notesDraft[k]}
                                onChange={e => setNotesDraft(d => ({ ...d, [k]: e.target.value }))}
                                placeholder={k === 'goals' ? 'Training goals, performance targets...' : 'Background, flags, observations...'}
                                className={textareaCls}
                            />
                        ) : athlete[k] ? (
                            <p className="text-sm text-slate-700 dark:text-[#E2E8F0] whitespace-pre-wrap">{athlete[k]}</p>
                        ) : (
                            <p className="text-xs text-slate-400 dark:text-[#94A3B8] italic">No {k} recorded.</p>
                        )}
                    </div>
                ))}
            </div>
        </section>
    );

    const profileActions = (
        <div className="flex items-center gap-2">
            <button
                onClick={() => setEditProfileOpen(true)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-200 dark:border-[#243A58] rounded-full text-slate-600 dark:text-[#CBD5E1] hover:bg-slate-50 dark:hover:bg-[#1A2D48] transition-colors"
            >
                <EditIcon size={13} /> Edit
            </button>
            <button
                onClick={() => setShareOpen(true)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium border border-indigo-300 dark:border-indigo-500/40 bg-indigo-50 dark:bg-indigo-600/15 rounded-full text-indigo-600 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-600/25 transition-colors"
            >
                <Share2Icon size={13} /> Share
            </button>
        </div>
    );

    return (
        <div className="space-y-4">
            <button
                onClick={() => navigate('/clients')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-[#CBD5E1] hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors"
            >
                <ArrowLeftIcon size={14} /> Back to Roster
            </button>

            <DossierView
                model={model}
                dark={!!isDarkMode}
                avatar={<AthleteAvatar player={athlete} size="xl" editable />}
                profileActions={profileActions}
                wellnessHubLink={<button onClick={() => navigate('/wellness')} className={linkCls}>Wellness Hub <ChevronRightIcon size={12} /></button>}
                plannerLink={<button onClick={() => navigate('/periodization')} className={linkCls}>Open Planner <ChevronRightIcon size={12} /></button>}
                notesCard={notesCard}
            />

            <ShareAthleteModal
                isOpen={shareOpen}
                onClose={() => setShareOpen(false)}
                athlete={{ id: athlete.id, name: athlete.name }}
                buildSnapshot={(opts) => buildModel(opts.includeNotes, opts.hideInjuries)}
            />

            <EditAthleteProfileModal
                isOpen={editProfileOpen}
                onClose={() => setEditProfileOpen(false)}
                athlete={athlete}
            />
        </div>
    );
};

export default AthleteProfilePage;
