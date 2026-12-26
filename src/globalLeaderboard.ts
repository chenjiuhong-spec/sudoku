import { GlobalLeaderboardEntry, VariantId } from './types';

export const WORKER_BASE_URL = 'https://sudoku-score.aishiping.workers.dev';

const SUBMIT_TIMEOUT_MS = 10000;
const FETCH_TIMEOUT_MS = 12000;

export type GlobalLeaderboardErrorReason = 'csp' | 'timeout' | 'http' | 'parse' | 'network';

export interface SubmitScorePayload {
  player_id: string;
  player_name: string;
  mode: VariantId;
  score_delta: number;
}

export interface SubmitScoreResult {
  ok: boolean;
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
          mode: payload.mode,
          score_delta: Math.max(0, Math.round(payload.score_delta)),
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
      const gamesCleared =
        typeof data.games_cleared === 'number'
          ? data.games_cleared
          : typeof data.gamesCleared === 'number'
            ? data.gamesCleared
            : undefined;
      return { ok: true, totalScore, gamesCleared };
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

export async function fetchGlobalLeaderboard(
  mode: VariantId,
  limit = 50
): Promise<FetchLeaderboardResult> {
  const startedAt = Date.now();
  try {
    const clampedLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const url = buildWorkerUrl(
      `/api/leaderboard?mode=${encodeURIComponent(mode)}&limit=${clampedLimit}`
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
      const totalScore = Math.max(
        0,
        Math.round(parseNumber(rec.total_score ?? rec.totalScore ?? rec.score, 0))
      );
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

      entries.push({
        rank,
        player_id: playerId,
        player_name: playerName,
        mode,
        total_score: totalScore,
        games_cleared: gamesCleared,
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
