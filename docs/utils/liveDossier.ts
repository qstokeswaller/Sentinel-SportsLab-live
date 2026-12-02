// Live athlete share — turns the get_live_athlete_dossier RPC payload into
// buildDossierModel input. Mirrors what AppStateContext does for the app page
// (ACWR options, legacy load merge, plan normalisation), so a live link renders
// exactly what the coach sees. Pure — no context, no auth.

import { buildDossierModel, type DossierModel } from './dossierModel';
import { normalisePlan } from './periodizationUtils';

export interface ShareConfig {
    includeNotes?: boolean;   // coach notes + injury notes (default off)
    hideInjuries?: boolean;   // drop injuries + injury classifications (default off)
}

/** Same rules as AppStateContext.getAthleteAcwrOptions, from raw settings blobs. */
export function acwrOptionsFrom(
    athleteId: string,
    teamId: string | null,
    settingsAll: Record<string, any> | null | undefined,
    exclusion: any,
    anchors: Record<string, any> | null | undefined,
) {
    const settingsKey = teamId ? teamId : `ind_${athleteId}`;
    const settings = (settingsAll || {})[settingsKey] || {};
    const a = anchors || {};
    const recalcAnchorDate = a[`rfi_${athleteId}`] || exclusion?.returnAnchorDate || a[settingsKey] || (teamId ? a[teamId] : undefined) || undefined;
    return {
        enabled: !!settings.enabled,
        options: {
            metricType: settings.method || 'srpe',
            acuteN: settings.acuteWindow || 7,
            chronicN: settings.chronicWindow || 28,
            freezeRestDays: settings.freezeRestDays !== false,
            recalcAnchorDate,
            additionalRestDays: Array.isArray(exclusion?.restDays) ? new Set<string>(exclusion.restDays) : undefined,
        },
    };
}

/** DB training_loads rows take precedence over legacy blob rows for the same athlete/day/metric. */
function mergeLoads(dbRows: any[], legacy: any[]): any[] {
    const mapped = (dbRows || []).map(r => ({
        ...r,
        value: Number(r.value),
        sRPE: r.metric_type === 'srpe' ? Number(r.value) : 0,
    }));
    const key = (r: any) => `${r.athleteId || r.athlete_id}_${String(r.date || '').split('T')[0]}_${r.metric_type || 'srpe'}`;
    const dbKeys = new Set(mapped.map(key));
    return [...(legacy || []).filter(r => !dbKeys.has(key(r))), ...mapped];
}

export function buildLiveDossierModel(payload: any, now: Date = new Date()): DossierModel {
    const athlete = payload.athlete || {};
    const teamId: string | null = athlete.team_id || null;
    const cfg: ShareConfig = payload.config || {};
    const acwr = acwrOptionsFrom(athlete.id, teamId, payload.acwrSettings, payload.acwrExclusions, payload.acwrAnchors);
    const mapping = Array.isArray(payload.gpsProfile?.columnMapping) ? payload.gpsProfile.columnMapping : null;

    const model = buildDossierModel({
        now,
        athlete,
        teamId,
        teamName: payload.team?.name ?? (teamId ? null : 'Private Clients'),
        wellnessRows: payload.wellness || [],
        flags: payload.flags || [],
        classifications: payload.classifications || [],
        injuryReports: payload.injuries || [],
        tests: payload.tests || [],
        loadRecords: mergeLoads(payload.loads || [], payload.legacyLoads || []),
        acwr,
        gpsRows: payload.gps || [],
        gpsMapping: mapping,
        tonnageRows: payload.tonnage || [],
        scheduledSessions: payload.sessions || [],
        periodizationPlans: (payload.plans || []).map(normalisePlan),
        // Server already stripped notes unless the share allows them.
        includeNotes: !!cfg.includeNotes,
        hideInjuries: !!cfg.hideInjuries,
    });
    return model;
}
