/**
 * Hardening for reasoning models: the auxiliary prediction call must ask for the
 * lowest reasoning effort a model offers, and when it cannot, it must guarantee
 * the visible text a token floor so hidden thinking cannot eat the small budget.
 *
 * These cover the two pure helpers that `generate()` feeds to `llm.prepareCall`
 * as its `configure` callback; a wrong guess here would either send an unsupported
 * effort id (rejected before provider I/O) or silently truncate every prediction.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  REASONING_TOKEN_FLOOR,
  configurePredictionCall,
  lowestReasoningEffort,
  preferredReasoningEffort,
} from '../lib/turn.js';

test('picks the lowest advertised reasoning effort', () => {
  const model = { reasoning: { efforts: [{ id: 'high' }, { id: 'low' }, { id: 'max' }] } };
  assert.equal(lowestReasoningEffort(model), 'low');
});

test('recognises none and off as the lowest', () => {
  assert.equal(lowestReasoningEffort({ reasoning: { efforts: [{ id: 'high' }, { id: 'none' }] } }), 'none');
  assert.equal(lowestReasoningEffort({ reasoning: { efforts: [{ id: 'off' }, { id: 'low' }] } }), 'off');
});

test('returns undefined when there is no reasoning scale', () => {
  assert.equal(lowestReasoningEffort({}), undefined);
  assert.equal(lowestReasoningEffort({ reasoning: { efforts: [] } }), undefined);
});

test('does not guess on an unfamiliar effort scale', () => {
  assert.equal(lowestReasoningEffort({ reasoning: { efforts: [{ id: 'medium-ish' }, { id: 'maximum' }] } }), undefined);
});

test('requests the lowest effort and leaves the token budget alone', () => {
  const next = configurePredictionCall(
    { maxTokens: 700 },
    { reasoning: { efforts: [{ id: 'high' }, { id: 'low' }] } },
  );
  assert.equal(next.reasoningEffort, 'low');
  assert.equal(next.maxTokens, 700);
});

test('when only higher efforts exist, raises tokens to the floor bounded by the default budget', () => {
  const raised = configurePredictionCall(
    { maxTokens: 700 },
    { reasoning: { efforts: [{ id: 'high' }] }, defaultMaxTokens: 4096 },
  );
  assert.equal(raised.reasoningEffort, undefined);
  assert.equal(raised.maxTokens, REASONING_TOKEN_FLOOR);

  const bounded = configurePredictionCall(
    { maxTokens: 700 },
    { reasoning: { efforts: [{ id: 'high' }] }, defaultMaxTokens: 1024 },
  );
  assert.equal(bounded.maxTokens, 1024);
});

test('models without reasoning are left untouched', () => {
  const config = { maxTokens: 700 };
  assert.deepEqual(configurePredictionCall(config, {}), config);
});

test('never lowers an already larger token budget', () => {
  const out = configurePredictionCall(
    { maxTokens: 8192 },
    { reasoning: { efforts: [{ id: 'high' }] }, defaultMaxTokens: 4096 },
  );
  assert.equal(out.maxTokens, 8192);
});

test('preferredReasoningEffort picks low over off when preference is low, and off when preference is off', () => {
  const model = { reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'max' }] } };
  assert.equal(preferredReasoningEffort(model, 'low'), 'low');
  assert.equal(preferredReasoningEffort(model, 'off'), 'off');

  const lowCfg = configurePredictionCall({ maxTokens: 840 }, model, 'low');
  assert.equal(lowCfg.reasoningEffort, 'low');
  const offCfg = configurePredictionCall({ maxTokens: 840 }, model, 'off');
  assert.equal(offCfg.reasoningEffort, 'off');

  // Graceful fallback when model only has none + high.
  const noLowModel = { reasoning: { efforts: [{ id: 'none' }, { id: 'high' }] } };
  assert.equal(preferredReasoningEffort(noLowModel, 'low'), 'none');
});
