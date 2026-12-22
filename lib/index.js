/**
 * Host half of dsh-plugin-next-say.
 *
 * Thin Cordis plugin entry point that allocates isolated per-instance runtime
 * state (`lib/turn.js`) and mounts the same-origin API routes (`lib/routes.js`).
 *
 * Source is kept pure ASCII (workspace convention).
 */
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readSettings, settingsPath } from './config.js';
import { readJsonFileBoundedSync, writeJsonAtomicSync } from './json-store.js';
import { statePath, stateProvenance } from './state-dir.js';
import {
  createRuntimeState,
  disposeRuntime,
  forgetSession,
  generate as runGenerate,
  historyOf,
  lastCompletedTurn as scanLastCompletedTurn,
} from './turn.js';
import {
  BODY_TIMEOUT_MS,
  ROUTE,
  createHandler as buildHandler,
  listModelCatalog,
  readJsonBody,
} from './routes.js';

const PLUGIN_VERSION = (() => {
  try {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));
    const pkg = readJsonFileBoundedSync(pkgPath, { fallback: {} });
    return typeof pkg?.version === 'string' && pkg.version.trim() !== '' ? pkg.version.trim() : '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

function dshHome() {
  const fromEnv = process.env.DSH_HOME;
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv;
  const profile = process.env.DSH_PROFILE_DIR;
  if (typeof profile === 'string' && profile.trim() !== '') return dirname(profile);
  return join(homedir(), '.dsh');
}

function resolveStatusFile(config) {
  if (config && config.statusFile === false) return null;
  if (config && typeof config.statusFile === 'string' && config.statusFile.trim() !== '') {
    return config.statusFile.trim();
  }
  return statePath('next-say', 'next-say-status.json');
}

function readPersistedRuntime(file) {
  if (!file) return { usage: undefined, lastPrediction: null };
  const raw = readJsonFileBoundedSync(file, { fallback: {} });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { usage: undefined, lastPrediction: null };
  }
  let usage;
  if (raw.usage && typeof raw.usage === 'object' && typeof raw.usage.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.usage.day)) {
    const used = Number(raw.usage.used);
    if (Number.isFinite(used) && used >= 0) {
      usage = { day: raw.usage.day, used: Math.floor(used) };
    }
  }
  let lastPrediction = null;
  if (raw.lastPrediction && typeof raw.lastPrediction === 'object' && !Array.isArray(raw.lastPrediction)) {
    const lp = raw.lastPrediction;
    if (typeof lp.at === 'number' && Number.isFinite(lp.at) && typeof lp.reason === 'string') {
      lastPrediction = {
        at: lp.at,
        ok: lp.ok === true,
        reason: lp.reason.slice(0, 64),
        elapsedMs: typeof lp.elapsedMs === 'number' && Number.isFinite(lp.elapsedMs) ? Math.max(0, Math.floor(lp.elapsedMs)) : null,
        route: lp.route && typeof lp.route.provider === 'string' && typeof lp.route.model === 'string'
          ? { provider: lp.route.provider.slice(0, 120), model: lp.route.model.slice(0, 200) }
          : null,
        language: typeof lp.language === 'string' ? lp.language.slice(0, 64) : null,
        manual: lp.manual === true,
      };
    }
  }
  return { usage, lastPrediction };
}

export function apply(ctx, config = {}) {
  const file = settingsPath(dshHome());
  const statusFile = resolveStatusFile(config);
  const runtimeStateFile = statusFile === null
    ? null
    : (config && typeof config.runtimeStateFile === 'string' && config.runtimeStateFile.trim() !== ''
      ? config.runtimeStateFile.trim()
      : statePath('next-say', 'runtime-state.json'));
  const persisted = readPersistedRuntime(runtimeStateFile);
  const state = {
    file,
    settings: readSettings(file),
    usage: persisted.usage,
    lastPrediction: persisted.lastPrediction,
    runtimeStateFile,
  };
  const runtime = createRuntimeState();

  if (statusFile !== null) {
    try {
      writeJsonAtomicSync(statusFile, {
        loaded_at: new Date().toISOString(),
        pid: process.pid,
        plugin_version: PLUGIN_VERSION,
        state_root: stateProvenance(),
        settings_file: file,
        runtime_state_file: runtimeStateFile,
      }, { spaces: 2 });
    } catch {
      // Status file is advisory; never fail plugin load on a read-only FS.
    }
  }

  ctx.effect(() => () => {
    disposeRuntime(runtime);
  }, 'next-say prediction cleanup');

  ctx.inject(['webServer'], (scoped) => {
    const handler = buildHandler(scoped, state, runtime);
    scoped.effect(
      () => scoped.webServer.register({ kind: 'prefix', path: ROUTE, handler }),
      'next-say routes',
    );
  });

  ctx.effect(
    () =>
      ctx.on('session/disposed', (session) => {
        let sessionId;
        try {
          sessionId = String(session.id);
        } catch {
          return;
        }
        forgetSession(runtime, sessionId);
      }),
    'next-say session cleanup',
  );
}

/**
 * Default runtime used only by unit tests exercising `__internals` directly
 * without going through `apply(ctx)`. Live plugin instances each own their own
 * isolated runtime created inside `apply(ctx)`.
 */
const defaultRuntime = createRuntimeState();

export const __internals = {
  ROUTE,
  BODY_TIMEOUT_MS,
  readJsonBody,
  listModelCatalog,
  createRuntimeState,
  createHandler(ctx, state, runtime = defaultRuntime) {
    return buildHandler(ctx, state, runtime);
  },
  inflight: defaultRuntime.inflight,
  deliveredTurns: defaultRuntime.deliveredTurns,
  memory: defaultRuntime.memory,
  historyOf,
  generate(ctx, session, settings, options = {}, runtime = defaultRuntime) {
    return runGenerate(ctx, session, settings, options, runtime);
  },
  lastCompletedTurn(session, runtime = defaultRuntime) {
    return scanLastCompletedTurn(session, runtime);
  },
  resetState() {
    for (const controller of defaultRuntime.inflight.values()) controller.abort();
    defaultRuntime.inflight.clear();
    defaultRuntime.attempts.clear();
    defaultRuntime.deliveredTurns.clear();
    defaultRuntime.scanCache.clear();
  },
};
