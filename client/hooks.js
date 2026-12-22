/**
 * Custom React hooks for next-say's composer overlay.
 *
 * Isolates:
 *   - `useHistoryPool`: throttled retry when the initial session pool is empty,
 *     keyed on `blankDraft` (never raw `draft`) so typing never aborts `/history`.
 *   - `useTurnPoller`: one-shot mount attempt + single-flight `/turn` polling
 *     that stops cleanly on `enabled === false`, `paused === true`,
 *     `mode !== 'auto'`, or daily budget exhaustion.
 *   - `useComposerKeys`: ONE stable document `keydown` listener reading live
 *     state from a ref, handling both ghost acceptance/dismissal and history
 *     recall without tearing down listeners on every keystroke.
 *
 * Inlined into `lib/client.js` by `tools/build-client.mjs`. Pure ASCII only.
 */

function useHistoryPool({
  enabled,
  paused,
  settings,
  blankDraft,
  historyEpoch,
  sessionId,
  historyRef,
  lastPoolFetch,
  alive,
  scope,
  currentScope,
  setHistoryEpoch,
}) {
  // Retry while the user is typing and the pool is still empty, throttled so it
  // cannot become a poll loop. Depends on `blankDraft` (boolean), NOT `draft`,
  // so typing characters does not abort an in-flight `/history` request.
  React.useEffect(() => {
    if (!enabled || paused || settings === null || settings.historyEnabled !== true) return undefined;
    if (blankDraft || historyRef.current.length > 0) return undefined;
    const now = Date.now();
    if (now - lastPoolFetch.current < 4000) return undefined;
    lastPoolFetch.current = now;
    const controller = new AbortController();
    void historyCache.refresh(sessionId, controller.signal).then((items) => {
      if (controller.signal.aborted || !alive.current || scope.current !== currentScope) return;
      historyRef.current = items;
      setHistoryEpoch((value) => value + 1);
    });
    return () => {
      controller.abort();
    };
  }, [enabled, paused, settings, blankDraft, historyEpoch, sessionId]);
}

function useComposerComposing(sessionId) {
  const [composing, setComposing] = React.useState(false);
  React.useEffect(() => {
    setComposing(false);
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
    const onStart = () => {
      if (inComposer(sessionId)) setComposing(true);
    };
    const onEnd = () => {
      setComposing(false);
    };
    document.addEventListener('compositionstart', onStart, true);
    document.addEventListener('compositionend', onEnd, true);
    return () => {
      document.removeEventListener('compositionstart', onStart, true);
      document.removeEventListener('compositionend', onEnd, true);
    };
  }, [sessionId]);
  return composing;
}

const MAX_TURN_RETRIES = 4;

function useTurnPoller({
  enabled,
  paused,
  sessionId,
  settings,
  running,
  blankDraft,
  suggestion,
  busy,
  inputReady,
  budgetExhausted,
  triedOnMount,
  settledTurn,
  awaitingTurn,
  turnCycle,
  alive,
  scope,
  currentScope,
  predictRef,
}) {
  // One attempt per composer mount, before any turn bookkeeping is involved.
  React.useEffect(() => {
    if (!enabled || paused || budgetExhausted) return undefined;
    if (sessionId === undefined || sessionId === null || sessionId === '') return undefined;
    if (settings === null || settings.mode !== 'auto' || !inputReady) return undefined;
    if (running || !blankDraft) return undefined;
    if (suggestion !== '' || busy) return undefined;
    if (triedOnMount.current) return undefined;
    const timer = setTimeout(() => {
      if (triedOnMount.current || !alive.current || scope.current !== currentScope) return;
      triedOnMount.current = true;
      void predictRef.current({ manual: false });
    }, 1200);
    return () => clearTimeout(timer);
  }, [enabled, paused, budgetExhausted, sessionId, settings, running, blankDraft, suggestion, busy, inputReady]);

  // Event-driven turn check with bounded settle retries (no endless idle polling).
  React.useEffect(() => {
    if (!enabled || paused || budgetExhausted) return undefined;
    if (sessionId === undefined || sessionId === null || sessionId === '') return undefined;
    if (settings === null || settings.mode !== 'auto' || !inputReady) return undefined;
    if (running || !blankDraft) return undefined;
    if (suggestion !== '' || busy) return undefined;

    let cancelled = false;
    let settled = false;
    let retries = 0;
    let timer;
    let checking = false;
    const controller = new AbortController();
    const hidden = () => {
      try { return document.visibilityState === 'hidden'; } catch { return false; }
    };

    const tick = async () => {
      if (cancelled || settled || !alive.current || hidden() || checking) return;
      checking = true;
      let turn = null;
      let predicted = null;
      let stopPolling = false;
      let failed = false;
      try {
        const body = await getJsonBounded('/turn?sessionId=' + encodeURIComponent(sessionId), controller.signal);
        if (body && body.ok !== false) {
          if (body.enabled === false || body.paused === true || (body.mode !== undefined && body.mode !== 'auto')) {
            stopPolling = true;
          } else {
            turn = body.turn;
            predicted = body.predicted === undefined ? null : body.predicted;
          }
        } else {
          failed = true;
        }
      } catch {
        // A Host that is briefly unreachable is retried within the bounded window.
        failed = true;
      } finally {
        checking = false;
      }
      if (stopPolling) {
        if (triedOnMount) triedOnMount.current = true;
        settled = true;
        return;
      }
      if (cancelled || !alive.current || hidden() || scope.current !== currentScope) return;
      if (!failed && triedOnMount) triedOnMount.current = true;
      const localSettled = settledTurn.current;
      const alreadyDone = (predicted !== null && turn !== null && turn <= predicted)
        || (localSettled !== null && turn !== null && turn <= localSettled);
      if (!failed && turn !== null && turn !== undefined && !alreadyDone) {
        settled = true;
        if (awaitingTurn) awaitingTurn.current = false;
        void predictRef.current({ manual: false, turn });
        return;
      }
      const waitingAfterRun = Boolean(awaitingTurn && awaitingTurn.current);
      if ((failed || waitingAfterRun) && retries < MAX_TURN_RETRIES) {
        retries += 1;
        timer = setTimeout(tick, 2000);
        return;
      }
      // Idle and settled: stop polling until the next running -> idle transition.
      settled = true;
      if (awaitingTurn) awaitingTurn.current = false;
    };

    const onVisibility = () => {
      if (cancelled || settled) return;
      clearTimeout(timer);
      if (!hidden()) timer = setTimeout(tick, 0);
    };
    try { document.addEventListener('visibilitychange', onVisibility); } catch { /* non-DOM host */ }

    const initialDelay = awaitingTurn && awaitingTurn.current ? 350 : 900;
    if (!hidden()) timer = setTimeout(tick, initialDelay);
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
      try { document.removeEventListener('visibilitychange', onVisibility); } catch { /* ignore */ }
    };
  }, [enabled, paused, budgetExhausted, sessionId, settings, running, blankDraft, suggestion, busy, inputReady, turnCycle]);
}

function useComposerKeys(state) {
  const keyState = React.useRef(state);
  keyState.current = state;

  React.useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.isComposing) return;
      const s = keyState.current;
      if (!s.enabled || s.paused || s.composing || !s.inputReady || !s.live.current.inputReady) return;
      if (s.scope.current !== s.currentScope) return;
      if (!inComposer(s.sessionId)) return;

      // 0. Alt+] triggers reroll (or fresh prediction) on an empty idle composer.
      if (event.altKey === true && event.ctrlKey !== true && event.metaKey !== true && event.shiftKey !== true
        && (event.key === ']' || event.code === 'BracketRight')) {
        if (typeof s.reroll === 'function' && s.reroll()) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }

      // 1. Suggestion keys: Tab (full), Ctrl/Cmd+Right (next word), Escape (dismiss).
      if (s.modelText !== '' || s.local !== null) {
        if (event.key === 'Tab' && event.shiftKey !== true && event.ctrlKey !== true && event.metaKey !== true && event.altKey !== true) {
          if (s.acceptSuggested(false)) {
            event.preventDefault();
            event.stopPropagation();
          }
          return;
        }
        if (event.key === 'ArrowRight' && event.altKey !== true && event.shiftKey !== true && (event.ctrlKey === true || event.metaKey === true)) {
          if (s.acceptSuggested(true)) {
            event.preventDefault();
            event.stopPropagation();
          }
          return;
        }
        if (event.key === 'Escape') {
          s.dismiss();
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }

      // 2. History recall: ArrowUp / ArrowDown when no suggestion is visible.
      const inputs = s.inputActions;
      if (!inputs || typeof inputs.setDraft !== 'function') return;
      if (event.altKey === true || event.ctrlKey === true || event.metaKey === true || event.shiftKey === true) return;
      const step = historyRecallStep(s.historyRef.current, s.recallRef.current, s.draft, event.key);
      if (step === null) return;
      if (step.action === 'clear') {
        s.recallRef.current = null;
        inputs.setDraft('');
      } else {
        s.recallRef.current = { index: step.index, text: step.text };
        inputs.setDraft(step.text);
      }
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);
}
