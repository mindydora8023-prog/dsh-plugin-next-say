/**
 * Runtime state persistence (state-dir), lastPrediction diagnostics, and
 * bounded model catalog discovery for dsh-plugin-next-say.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { __internals, apply } from '../lib/index.js';

function fakeRes() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers || {}; },
    end(chunk) { this.body += chunk || ''; },
  };
}

function makeHost(services) {
  const routes = new Map();
  const effects = [];
  const ctx = {
    get: (name) => services[name],
    inject(deps, cb) {
      const scoped = {
        get: (name) => services[name],
        effect(fn) { const d = fn(); effects.push(d); return d; },
      };
      for (const dep of deps) scoped[dep] = services[dep];
      cb(scoped);
    },
    effect(fn) { const d = fn(); effects.push(d); return d; },
    on() { return () => {}; },
  };
  services.webServer = {
    register(route) { routes.set(route.path, route); return () => routes.delete(route.path); },
  };
  return { ctx, routes, dispose() { for (const d of effects) if (typeof d === 'function') d(); } };
}

test('usage and lastPrediction persist in DSH_PLUGIN_STATE_DIR across reloads', async () => {
  const prevHome = process.env.DSH_HOME;
  const prevState = process.env.DSH_PLUGIN_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'next-say-state-'));
  process.env.DSH_HOME = join(dir, 'home');
  process.env.DSH_PLUGIN_STATE_DIR = join(dir, 'state');
  try {
    const session = {
      id: 's1',
      requestHeader: () => ({ config: { provider: 'magpie', model: 'flash' } }),
      deriveMessages: () => [{ role: 'user', content: [{ type: 'text', text: 'Run tests' }] }],
    };
    const llm = {
      listProviders: () => [{ id: 'magpie', name: 'Magpie' }],
      listModels: async () => [{ id: 'flash', name: 'Flash' }],
      prepareCall: async () => ({
        config: {},
        async *stream() {
          yield { type: 'text-delta', text: 'Check coverage' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      }),
    };

    const host1 = makeHost({ sessions: { get: () => session }, llm });
    apply(host1.ctx);
    const route1 = host1.routes.get('/next-say');
    const res1 = fakeRes();
    await route1.handler({ method: 'POST', url: '/next-say/predict', body: { sessionId: 's1', manual: true } }, res1);
    assert.equal(JSON.parse(res1.body).ok, true);
    host1.dispose();

    const statusFile = join(dir, 'state', 'next-say', 'next-say-status.json');
    const runtimeFile = join(dir, 'state', 'next-say', 'runtime-state.json');
    assert.equal(existsSync(statusFile), true);
    assert.equal(existsSync(runtimeFile), true);
    const savedStatus = JSON.parse(readFileSync(statusFile, 'utf8'));
    assert.equal(savedStatus.pid, process.pid);

    // Reload a brand new plugin instance and confirm usage + lastPrediction + catalog load cleanly.
    const host2 = makeHost({ sessions: { get: () => session }, llm });
    apply(host2.ctx);
    const route2 = host2.routes.get('/next-say');
    const res2 = fakeRes();
    await route2.handler({ method: 'GET', url: '/next-say/settings' }, res2);
    const payload = JSON.parse(res2.body);
    assert.equal(payload.ok, true);
    assert.equal(payload.usage.used, 1);
    assert.equal(payload.lastPrediction.ok, true);
    assert.equal(payload.lastPrediction.reason, 'ok');
    assert.deepEqual(payload.lastPrediction.route, { provider: 'magpie', model: 'flash' });
    assert.deepEqual(payload.catalog, [{ id: 'magpie', name: 'Magpie', models: [{ id: 'flash', name: 'Flash' }] }]);
    host2.dispose();
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
    if (prevState === undefined) delete process.env.DSH_PLUGIN_STATE_DIR;
    else process.env.DSH_PLUGIN_STATE_DIR = prevState;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('statusFile: false writes no status or runtime files to disk', () => {
  const prevHome = process.env.DSH_HOME;
  const prevState = process.env.DSH_PLUGIN_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'next-say-nostate-'));
  process.env.DSH_HOME = join(dir, 'home');
  process.env.DSH_PLUGIN_STATE_DIR = join(dir, 'state');
  try {
    const host = makeHost({});
    apply(host.ctx, { statusFile: false });
    assert.equal(existsSync(join(dir, 'state', 'next-say')), false);
    host.dispose();
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
    if (prevState === undefined) delete process.env.DSH_PLUGIN_STATE_DIR;
    else process.env.DSH_PLUGIN_STATE_DIR = prevState;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('listModelCatalog tolerates throwing providers and missing listModels', async () => {
  const catalog = await __internals.listModelCatalog({
    get: (name) => (name === 'llm' ? {
      listProviders: () => [{ id: 'good', name: 'Good' }, { id: 'bad', name: 'Bad' }],
      listModels: async (id) => {
        if (id === 'bad') throw new Error('provider offline');
        return [{ id: 'm1', name: 'Model 1' }];
      },
    } : undefined),
  });
  assert.deepEqual(catalog, [
    { id: 'good', name: 'Good', models: [{ id: 'm1', name: 'Model 1' }] },
    { id: 'bad', name: 'Bad', models: [] },
  ]);
});

test('generate returns reason "abstained" when the model outputs NONE', async () => {
  const runtime = __internals.createRuntimeState();
  let capturedControls = null;
  const session = {
    id: 's-abstain',
    requestHeader: () => ({ config: { provider: 'magpie', model: 'flash' } }),
    deriveMessages: () => [
      { role: 'user', content: [{ type: 'text', text: 'Done, thanks' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'All finished and verified.' }] },
    ],
  };
  const llm = {
    prepareCall: async (controls, _signal, configure) => {
      capturedControls = configure(controls, { reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }] } });
      return {
        config: capturedControls,
        async *stream() {
          yield { type: 'text-delta', text: 'NONE' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
  const result = await __internals.generate(
    { get: (name) => (name === 'llm' ? llm : undefined) },
    session,
    { enabled: true, mode: 'auto', reasoningEffort: 'low', maxSuggestionChars: 120, contextMessages: 8, contextChars: 6000, timeoutMs: 12000 },
    {},
    runtime,
  );
  assert.equal(capturedControls.reasoningEffort, 'low');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'abstained');
});

test('GET /settings?catalog=0 skips provider model discovery while default includes it', async () => {
  const prevHome = process.env.DSH_HOME;
  const prevState = process.env.DSH_PLUGIN_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'next-say-cat0-'));
  process.env.DSH_HOME = join(dir, 'home');
  process.env.DSH_PLUGIN_STATE_DIR = join(dir, 'state');
  let listCalls = 0;
  try {
    const llm = {
      listProviders: () => { listCalls += 1; return [{ id: 'magpie', name: 'Magpie' }]; },
      listModels: async () => [{ id: 'flash', name: 'Flash' }],
    };
    const host = makeHost({ llm });
    apply(host.ctx, { statusFile: false });
    const route = host.routes.get('/next-say');

    const fast = fakeRes();
    await route.handler({ method: 'GET', url: '/next-say/settings?catalog=0' }, fast);
    assert.equal(listCalls, 0);
    assert.equal('catalog' in JSON.parse(fast.body), false);

    const full = fakeRes();
    await route.handler({ method: 'GET', url: '/next-say/settings' }, full);
    assert.equal(listCalls, 1);
    assert.equal(JSON.parse(full.body).catalog.length, 1);
    host.dispose();
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
    if (prevState === undefined) delete process.env.DSH_PLUGIN_STATE_DIR;
    else process.env.DSH_PLUGIN_STATE_DIR = prevState;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generate preserves route and language on adapter failure for diagnostics', async () => {
  const runtime = __internals.createRuntimeState();
  const session = {
    id: 's-fail-diag',
    requestHeader: () => ({ config: { provider: 'magpie', model: 'flash' } }),
    deriveMessages: () => [{ role: 'user', content: [{ type: 'text', text: 'Run checks' }] }],
  };
  const llm = {
    prepareCall: async () => { throw new Error('gateway 502'); },
  };
  const result = await __internals.generate(
    { get: (name) => (name === 'llm' ? llm : undefined) },
    session,
    { enabled: true, mode: 'auto', reasoningEffort: 'low', maxSuggestionChars: 120, contextMessages: 8, contextChars: 6000, timeoutMs: 5000 },
    {},
    runtime,
  );
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'failed');
  assert.deepEqual(result.route, { provider: 'magpie', model: 'flash' });
  assert.equal(result.language, 'English');
});
