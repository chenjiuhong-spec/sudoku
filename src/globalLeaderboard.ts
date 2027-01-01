import { unwrapSyncCodeString } from './storage';
import {
  GlobalLeaderboardEntry,
  LeaderboardMode,
  VARIANTS,
  VariantId,
  getCurrentWeekKey,
} from './types';

export const WORKER_BASE_URL = 'https://sudoku-score.aishiping.workers.dev';

const SUBMIT_TIMEOUT_MS = 10000;
const FETCH_TIMEOUT_MS = 12000;

export type GlobalLeaderboardErrorReason = 'csp' | 'timeout' | 'http' | 'parse' | 'network';

export interface SubmitScorePayload {
  player_id: string;
  player_name: string;
  country?: string;
  mode: VariantId;
  score_delta: number;
  week_key?: string;
}

export interface SubmitScoreResult {
  ok: boolean;
  weeklyScore?: number;
  totalScore?: number;
  gamesCleared?: number;
  reason?: GlobalLeaderboardErrorReason;
  error?: string;
}

export interface FetchLeaderboardResult {
  ok: boolean;
  entries: GlobalLeaderboardEntry[];
  reason?: GlobalLeaderboardErrorReason;
  error?: string;
}

let lastCspViolationAt = 0;

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('securitypolicyviolation', (ev: SecurityPolicyViolationEvent) => {
    const uri = ev.blockedURI || '';
    const directive = ev.effectiveDirective || ev.violatedDirective || '';
    if (
      uri.includes('sudoku-score.aishiping.workers.dev') ||
      directive.startsWith('connect-src')
    ) {
      lastCspViolationAt = Date.now();
    }
  });
}

function buildWorkerUrl(path: string): string {
  const base = WORKER_BASE_URL.replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${cleanPath}`;
}

function normalizeCountryCode(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const upper = val.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(upper) ? upper : undefined;
}

function classifyFetchError(
  err: unknown,
  startedAt: number
): { reason: GlobalLeaderboardErrorReason; error: string } {
  if (lastCspViolationAt >= startedAt - 50 && Date.now() - lastCspViolationAt < 2000) {
    return {
      reason: 'csp',
      error: 'Blocked by Content Security Policy (connect-src)',
    };
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return { reason: 'timeout', error: 'Request timed out' };
  }
  return {
    reason: 'network',
    error: err instanceof Error ? err.message : 'Network error',
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : 0;
  try {
    return await fetch(url, {
      mode: 'cors',
      credentials: 'omit',
      ...init,
      signal: controller ? controller.signal : undefined,
    });
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

export async function submitGlobalScore(
  payload: SubmitScorePayload
): Promise<SubmitScoreResult> {
  const startedAt = Date.now();
  try {
    const country = normalizeCountryCode(payload.country);
    const weekKey = payload.week_key || getCurrentWeekKey();
    const res = await fetchWithTimeout(
      buildWorkerUrl('/api/score'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          player_id: payload.player_id,
          player_name: payload.player_name,
          ...(country ? { country } : {}),
          mode: payload.mode,
          score_delta: Math.max(0, Math.round(payload.score_delta)),
          week_key: weekKey,
        }),
      },
      SUBMIT_TIMEOUT_MS
    );

    if (!res.ok) {
      return { ok: false, reason: 'http', error: `HTTP ${res.status}` };
    }

    try {
      const data = (await res.json()) as Record<string, unknown>;
      const totalScore =
        typeof data.total_score === 'number'
          ? data.total_score
          : typeof data.totalScore === 'number'
            ? data.totalScore
            : undefined;
      const weeklyScore =
        typeof data.weekly_score === 'number'
          ? data.weekly_score
          : typeof data.weeklyScore === 'number'
            ? data.weeklyScore
            : undefined;
      const gamesCleared =
        typeof data.games_cleared === 'number'
          ? data.games_cleared
          : typeof data.gamesCleared === 'number'
            ? data.gamesCleared
            : undefined;
      return { ok: true, weeklyScore, totalScore, gamesCleared };
    } catch {
      return { ok: true };
    }
  } catch (err) {
    const classified = classifyFetchError(err, startedAt);
    return {
      ok: false,
      reason: classified.reason,
      error: classified.error,
    };
  }
}

function extractRawRows(json: unknown): unknown[] | null {
  if (Array.isArray(json)) return json;
  if (!json || typeof json !== 'object') return null;
  const obj = json as Record<string, unknown>;
  for (const key of ['leaderboard', 'results', 'data', 'rows', 'items', 'entries']) {
    if (Array.isArray(obj[key])) {
      return obj[key] as unknown[];
    }
  }
  return null;
}

function parseNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

async function fetchSingleModeLeaderboard(
  mode: LeaderboardMode,
  clampedLimit: number,
  weekKey: string
): Promise<FetchLeaderboardResult> {
  const startedAt = Date.now();
  try {
    const url = buildWorkerUrl(
      `/api/leaderboard?mode=${encodeURIComponent(mode)}&limit=${clampedLimit}&week_key=${encodeURIComponent(weekKey)}`
    );
    const res = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        cache: 'no-store',
      },
      FETCH_TIMEOUT_MS
    );

    if (!res.ok) {
      return { ok: false, entries: [], reason: 'http', error: `HTTP ${res.status}` };
    }

    const json = (await res.json()) as unknown;
    const rawRows = extractRawRows(json);
    if (!rawRows) {
      return {
        ok: false,
        entries: [],
        reason: 'parse',
        error: 'Unexpected response format',
      };
    }

    const entries: GlobalLeaderboardEntry[] = [];
    for (let i = 0; i < rawRows.length; i++) {
      const item = rawRows[i];
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const playerId = String(rec.player_id ?? rec.playerId ?? '');
      const playerName =
        String(rec.player_name ?? rec.playerName ?? rec.nickname ?? 'Player').trim() || 'Player';
      const country = normalizeCountryCode(rec.country ?? rec.country_code ?? rec.countryCode);
      const totalScore = Math.max(
        0,
        Math.round(
          parseNumber(
            rec.total_score ?? rec.totalScore ?? rec.all_time_score ?? rec.allTimeScore ?? rec.score,
            0
          )
        )
      );
      const rawWeekly =
        rec.weekly_score ?? rec.weeklyScore ?? rec.week_score ?? rec.weekScore;
      // Gracefully fall back to total_score if backend hasn't been updated to return weekly_score yet
      const weeklyScore =
        rawWeekly !== undefined && rawWeekly !== null && String(rawWeekly).trim() !== ''
          ? Math.max(0, Math.round(parseNumber(rawWeekly, 0)))
          : totalScore;
      const gamesCleared = Math.max(
        0,
        Math.floor(
          parseNumber(
            rec.games_cleared ?? rec.gamesCleared ?? rec.games_played ?? rec.gamesPlayed,
            0
          )
        )
      );
      const rank = Math.max(1, Math.floor(parseNumber(rec.rank, i + 1)));
      const rowWeekKey =
        typeof rec.week_key === 'string' && rec.week_key.trim()
          ? rec.week_key.trim()
          : typeof rec.weekKey === 'string' && rec.weekKey.trim()
            ? rec.weekKey.trim()
            : weekKey;

      entries.push({
        rank,
        player_id: playerId,
        player_name: playerName,
        ...(country ? { country } : {}),
        mode,
        weekly_score: weeklyScore,
        total_score: totalScore,
        games_cleared: gamesCleared,
        week_key: rowWeekKey,
      });
    }

    return { ok: true, entries };
  } catch (err) {
    const classified = classifyFetchError(err, startedAt);
    return {
      ok: false,
      entries: [],
      reason: classified.reason,
      error: classified.error,
    };
  }
}

function compareGlobalEntries(a: GlobalLeaderboardEntry, b: GlobalLeaderboardEntry): number {
  return (
    b.weekly_score - a.weekly_score ||
    b.total_score - a.total_score ||
    b.games_cleared - a.games_cleared ||
    a.player_name.localeCompare(b.player_name)
  );
}

function aggregateGlobalEntries(
  perModeEntries: GlobalLeaderboardEntry[][],
  limit: number,
  weekKey: string
): GlobalLeaderboardEntry[] {
  const byPlayer = new Map<string, GlobalLeaderboardEntry>();
  for (const list of perModeEntries) {
    for (const entry of list) {
      const key =
        entry.player_id !== ''
          ? `id:${entry.player_id}`
          : `name:${entry.player_name.trim().toLowerCase()}`;
      const existing = byPlayer.get(key);
      if (!existing) {
        byPlayer.set(key, {
          rank: 0,
          player_id: entry.player_id,
          player_name: entry.player_name,
          ...(entry.country ? { country: entry.country } : {}),
          mode: 'all',
          weekly_score: entry.weekly_score,
          total_score: entry.total_score,
          games_cleared: entry.games_cleared,
          week_key: entry.week_key ?? weekKey,
        });
      } else {
        existing.weekly_score += entry.weekly_score;
        existing.total_score += entry.total_score;
        existing.games_cleared += entry.games_cleared;
        if (!existing.country && entry.country) {
          existing.country = entry.country;
        }
        if (
          (!existing.player_name || existing.player_name === 'Player') &&
          entry.player_name &&
          entry.player_name !== 'Player'
        ) {
          existing.player_name = entry.player_name;
        }
      }
    }
  }

  const sorted = Array.from(byPlayer.values())
    .sort(compareGlobalEntries)
    .slice(0, limit);

  for (let i = 0; i < sorted.length; i++) {
    sorted[i].rank = i + 1;
  }
  return sorted;
}

export async function fetchGlobalLeaderboard(
  mode: LeaderboardMode,
  limit = 50,
  weekKey: string = getCurrentWeekKey()
): Promise<FetchLeaderboardResult> {
  const clampedLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  if (mode !== 'all') {
    const res = await fetchSingleModeLeaderboard(mode, clampedLimit, weekKey);
    if (!res.ok) return res;
    const sorted = res.entries
      .slice()
      .sort(compareGlobalEntries)
      .slice(0, clampedLimit)
      .map((entry, idx) => ({ ...entry, rank: idx + 1 }));
    return { ok: true, entries: sorted };
  }

  // First try the Worker's native ?mode=all endpoint
  const direct = await fetchSingleModeLeaderboard('all', clampedLimit, weekKey);
  if (direct.ok && direct.entries.length > 0) {
    const sorted = direct.entries
      .slice()
      .sort(compareGlobalEntries)
      .slice(0, clampedLimit)
      .map((entry, idx) => ({
        ...entry,
        mode: 'all' as const,
        rank: idx + 1,
      }));
    return { ok: true, entries: sorted };
  }

  // Fail fast on connectivity / CSP / timeout errors without firing 12 parallel requests
  if (!direct.ok && direct.reason !== 'http') {
    return direct;
  }

  // Fallback: fetch all individual variant leaderboards in parallel and aggregate per player
  const perVariantLimit = Math.max(clampedLimit, 50);
  const settled = await Promise.allSettled(
    VARIANTS.map((v) => fetchSingleModeLeaderboard(v.id, perVariantLimit, weekKey))
  );

  const succeededLists: GlobalLeaderboardEntry[][] = [];
  let firstError: FetchLeaderboardResult | null = null;
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') {
      if (outcome.value.ok) {
        succeededLists.push(outcome.value.entries);
      } else if (!firstError) {
        firstError = outcome.value;
      }
    }
  }

  if (succeededLists.length === 0) {
    return firstError ?? direct;
  }

  return {
    ok: true,
    entries: aggregateGlobalEntries(succeededLists, clampedLimit, weekKey),
  };
}

export interface CloudPlayerProfile {
  player_id: string;
  player_name: string;
  country?: string;
  weekly_score: number;
  total_score: number;
  games_cleared: number;
  week_key: string;
}

export interface FetchCloudProfileResult {
  ok: boolean;
  found: boolean;
  profile?: CloudPlayerProfile;
  reason?: GlobalLeaderboardErrorReason;
  error?: string;
}

export async function fetchCloudPlayerProfile(
  playerId: string,
  weekKey: string = getCurrentWeekKey()
): Promise<FetchCloudProfileResult> {
  const target = playerId.trim();
  if (!target) {
    return { ok: true, found: false };
  }
  const res = await fetchGlobalLeaderboard('all', 100, weekKey);
  if (!res.ok) {
    return {
      ok: false,
      found: false,
      reason: res.reason,
      error: res.error,
    };
  }
  const lowerTarget = target.toLowerCase();
  const unwrappedLower = unwrapSyncCodeString(target).toLowerCase();
  const match =
    res.entries.find((e) => e.player_id === target) ??
    res.entries.find((e) => e.player_id.trim().toLowerCase() === lowerTarget) ??
    (unwrappedLower
      ? res.entries.find((e) => unwrapSyncCodeString(e.player_id).toLowerCase() === unwrappedLower)
      : undefined);
  if (!match) {
    return { ok: true, found: false };
  }
  return {
    ok: true,
    found: true,
    profile: {
      player_id: match.player_id,
      player_name: match.player_name,
      ...(match.country ? { country: match.country } : {}),
      weekly_score: match.weekly_score,
      total_score: match.total_score,
      games_cleared: match.games_cleared,
      week_key: match.week_key ?? weekKey,
    },
  };
}

