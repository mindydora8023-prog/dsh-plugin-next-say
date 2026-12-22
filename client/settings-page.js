/**
 * Settings page for dsh-plugin-next-say.
 *
 * Inlined into `lib/client.js` by `tools/build-client.mjs`. Pure ASCII only.
 */

const rowStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '8px 16px',
  padding: '10px 0',
  borderBottom: '1px solid var(--dsw-alias-border-secondary, #8882)',
};
const rowBodyStyle = { flex: '1 1 200px', minWidth: 0 };
const labelStyle = { fontSize: 13, color: 'var(--dsw-alias-label-primary, inherit)' };
const hintStyle = { fontSize: 12, marginTop: 2, color: 'var(--dsw-alias-label-secondary, #6b7280)' };
const inputStyle = {
  flexShrink: 0,
  boxSizing: 'border-box',
  minWidth: 110,
  maxWidth: '100%',
  padding: '4px 8px',
  borderRadius: 6,
  border: '1px solid var(--dsw-alias-border-primary, #8884)',
  background: 'var(--dsw-alias-bg-primary, transparent)',
  color: 'inherit',
  font: 'inherit',
};
const checkStyle = { flexShrink: 0, marginTop: 2 };

function SettingsPage(props) {
  const t = typeof props.t === 'function'
    ? props.t
    : (key) => (Object.prototype.hasOwnProperty.call(zh, key) ? zh[key] : key);
  const [value, setValue] = React.useState(settingsStore.value);
  const [status, setStatus] = React.useState('');
  const [now, setNow] = React.useState(() => Date.now());
  const [edits, setEdits] = React.useState({});
  const editsRef = React.useRef({});
  const editVersions = React.useRef({});
  const saveRevision = React.useRef(0);
  const catalogUpgraded = React.useRef(false);
  const alive = React.useRef(true);

  React.useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  React.useEffect(() => settingsStore.subscribe(() => setValue(settingsStore.value)), []);
  React.useEffect(() => {
    if (settingsStore.value === null) {
      catalogUpgraded.current = true;
      void loadSettings();
    } else if (settingsStore.needsCatalog === true && !catalogUpgraded.current) {
      catalogUpgraded.current = true;
      void loadSettings();
    }
  }, [value]);

  const save = React.useCallback(async (patch) => {
    const revision = ++saveRevision.current;
    setStatus('saving');
    try {
      await saveSettings(patch);
      if (alive.current && revision === saveRevision.current) setStatus('saved');
      return true;
    } catch (error) {
      if (alive.current && revision === saveRevision.current) setStatus(error && error.code === 'settings-uncertain' ? 'uncertain' : 'failed');
      return false;
    }
  }, []);

  const reloadSettings = async () => {
    if (status === 'saving' || status === 'loading') return;
    const revision = ++saveRevision.current;
    setStatus('loading');
    const loaded = await loadSettings();
    if (!alive.current || revision !== saveRevision.current) return;
    setStatus(settingsStore.writeUncertain ? 'uncertain' : loaded ? 'saved' : 'failed');
  };

  const current = value || DEFAULT_SETTINGS;
  const usage = settingsStore.usage;
  const lastPrediction = settingsStore.lastPrediction;
  const catalog = Array.isArray(settingsStore.catalog) ? settingsStore.catalog : [];
  const locked = settingsStore.writeUncertain === true;
  const editField = (key, text) => {
    editVersions.current = { ...editVersions.current, [key]: {} };
    editsRef.current = { ...editsRef.current, [key]: text };
    setEdits(editsRef.current);
  };
  const clearSavedEdits = (snapshot, versions = editVersions.current) => {
    if (!alive.current) return;
    const next = { ...editsRef.current };
    for (const [key, text] of Object.entries(snapshot)) {
      if (next[key] === text && editVersions.current[key] === versions[key]) delete next[key];
    }
    editsRef.current = next;
    setEdits(next);
  };
  const fieldText = (key) => Object.hasOwn(edits, key) ? edits[key] : String(current[key] ?? '');
  const commitNumber = async (key) => {
    if (!Object.hasOwn(editsRef.current, key)) return;
    const text = editsRef.current[key];
    const versions = editVersions.current;
    if (await save({ [key]: clampTo(key, text) })) clearSavedEdits({ [key]: text }, versions);
  };
  const providerText = fieldText('provider');
  const modelText = fieldText('model');
  const routeComplete = (providerText.trim() === '') === (modelText.trim() === '');
  const routeChanged = providerText.trim() !== current.provider || modelText.trim() !== current.model;
  const commitRoute = async () => {
    const snapshot = {
      provider: Object.hasOwn(editsRef.current, 'provider') ? editsRef.current.provider : current.provider,
      model: Object.hasOwn(editsRef.current, 'model') ? editsRef.current.model : current.model,
    };
    const versions = editVersions.current;
    if ((snapshot.provider.trim() === '') !== (snapshot.model.trim() === '')) return;
    if (await save({ provider: snapshot.provider.trim(), model: snapshot.model.trim() })) clearSavedEdits(snapshot, versions);
  };
  const catalogOptions = [];
  for (const prov of catalog) {
    if (!prov || typeof prov.id !== 'string' || !Array.isArray(prov.models)) continue;
    for (const mdl of prov.models) {
      if (!mdl || typeof mdl.id !== 'string') continue;
      catalogOptions.push({
        value: `${prov.id}\u0000${mdl.id}`,
        provider: prov.id,
        model: mdl.id,
        label: `${prov.name || prov.id} / ${mdl.name || mdl.id}`,
      });
    }
  }
  const currentRouteKey = current.provider !== '' && current.model !== '' ? `${current.provider}\u0000${current.model}` : '';
  const presetValue = currentRouteKey === ''
    ? ''
    : (catalogOptions.some((opt) => opt.value === currentRouteKey) ? currentRouteKey : '__custom__');
  const onSelectPreset = (event) => {
    const picked = event.target.value;
    if (picked === '__custom__') return;
    let nextProvider = '';
    let nextModel = '';
    if (picked !== '') {
      const sep = picked.indexOf('\u0000');
      if (sep <= 0) return;
      nextProvider = picked.slice(0, sep);
      nextModel = picked.slice(sep + 1);
    }
    const nextEdits = { ...editsRef.current };
    delete nextEdits.provider;
    delete nextEdits.model;
    editsRef.current = nextEdits;
    setEdits(nextEdits);
    void save({ provider: nextProvider, model: nextModel });
  };

  const formatLastPrediction = (lp) => {
    if (!lp || typeof lp !== 'object') return t('settingsLastNone');
    const parts = [];
    parts.push(lp.ok === true ? t('settingsLastOk') : String(lp.reason || 'failed'));
    parts.push(lp.manual === true ? t('settingsLastManual') : t('settingsLastAuto'));
    if (lp.route && lp.route.provider && lp.route.model) {
      parts.push(`${lp.route.provider}/${lp.route.model}`);
    }
    if (typeof lp.elapsedMs === 'number' && Number.isFinite(lp.elapsedMs)) {
      parts.push(`${lp.elapsedMs}ms`);
    }
    if (typeof lp.language === 'string' && lp.language !== '') {
      parts.push(lp.language);
    }
    return parts.join(' \u00b7 ');
  };

  const usageLine = usage && typeof usage.used === 'number'
    ? `${t('settingsDailyUsage')}: ${usage.used} / ${current.dailyCallBudget > 0 ? current.dailyCallBudget : t('settingsUnlimited')}${usage.day ? ` (${usage.day})` : ''}`
    : '';

  const paused = isPaused(current, now);
  React.useEffect(() => {
    if (!paused) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [paused]);
  const remaining = paused ? Math.max(0, Math.ceil((Number(current.pausedUntil) - now) / 1000)) : 0;
  const countdown = remaining >= 60
    ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
    : String(remaining);

  const toggle = (key) => (event) => { void save({ [key]: event.target.checked }); };
  const number = (key, min, max, label) => h('input', {
    type: 'number',
    min,
    max,
    disabled: locked,
    'aria-label': t(label),
    style: inputStyle,
    value: fieldText(key),
    onChange: (event) => editField(key, event.target.value),
    onBlur: () => { void commitNumber(key); },
    onKeyDown: (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        event.currentTarget.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        clearSavedEdits({ [key]: editsRef.current[key] });
      }
    },
  });
  const select = (key, options, labelKey = 'settingsMode') => h('select', {
    'aria-label': t(labelKey),
    disabled: locked,
    style: inputStyle,
    value: current[key],
    onChange: (event) => { void save({ [key]: event.target.value }); },
  }, options.map((option) => h('option', { key: option.value, value: option.value }, t(option.label))));

  return h('div', { style: { padding: '4px 0 24px' } },
    h('h2', { style: { fontSize: 16, margin: '0 0 6px' } }, t('settingsTitle')),
    h('p', { style: { fontSize: 12, margin: '0 0 4px', ...hintStyle } }, t('settingsIntro')),
    h('p', { style: { fontSize: 12, margin: '0 0 8px', ...hintStyle } }, t('costWarning')),
    h('p', { style: { ...hintStyle, margin: '0 0 16px' } }, t('settingsEditHint')),

    settingsStore.error === undefined ? null : h('p', {
      style: { fontSize: 12, margin: '0 0 16px', color: 'var(--dsw-alias-state-warning-primary, #b45309)' },
    }, t('settingsLoadFailed')),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsEnabled')), h('div', { style: hintStyle }, t('settingsEnabledHint'))),
      h('input', { type: 'checkbox', style: checkStyle, disabled: locked, 'aria-label': t('settingsEnabled'), checked: current.enabled === true, onChange: toggle('enabled') })),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsMode')), h('div', { style: hintStyle }, t('settingsModeHint'))),
      select('mode', [
        { value: 'auto', label: 'settingsModeAuto' },
        { value: 'manual', label: 'settingsModeManual' },
      ], 'settingsMode')),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsReasoningEffort')), h('div', { style: hintStyle }, t('settingsReasoningEffortHint'))),
      select('reasoningEffort', [
        { value: 'low', label: 'settingsReasoningLow' },
        { value: 'off', label: 'settingsReasoningOff' },
      ], 'settingsReasoningEffort')),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsMaxChars')), h('div', { style: hintStyle }, t('settingsMaxCharsHint'))),
      number('maxSuggestionChars', 20, 400, 'settingsMaxChars')),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsContextMessages')), h('div', { style: hintStyle }, t('settingsContextMessagesHint'))),
      number('contextMessages', 2, 20, 'settingsContextMessages')),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsContextChars')), h('div', { style: hintStyle }, t('settingsContextCharsHint'))),
      number('contextChars', 1000, 20000, 'settingsContextChars')),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsTimeout')), h('div', { style: hintStyle }, t('settingsTimeoutHint'))),
      number('timeoutMs', 2000, 60000, 'settingsTimeout')),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle },
        h('div', { style: labelStyle }, t('settingsDailyBudget')),
        h('div', { style: hintStyle }, t('settingsDailyBudgetHint')),
        usageLine !== '' ? h('div', { style: hintStyle }, usageLine) : null),
      number('dailyCallBudget', 0, 100000, 'settingsDailyBudget')),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsHistory')), h('div', { style: hintStyle }, t('settingsHistoryHint'))),
      h('input', { type: 'checkbox', style: checkStyle, disabled: locked, 'aria-label': t('settingsHistory'), checked: current.historyEnabled === true, onChange: toggle('historyEnabled') })),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsHistoryMinChars')), h('div', { style: hintStyle }, t('settingsHistoryMinCharsHint'))),
      number('historyMinChars', 1, 8, 'settingsHistoryMinChars')),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle },
        h('div', { style: labelStyle }, t(paused ? 'settingsResume' : 'settingsPause')),
        h('div', { style: hintStyle }, t(paused ? 'settingsResumeHint' : 'settingsPauseHint'))),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        paused ? h('span', { style: hintStyle }, countdown) : null,
        h('button', {
          type: 'button',
          disabled: locked,
          style: { ...inputStyle, cursor: locked ? 'default' : 'pointer' },
          onClick: () => {
            const freshNow = Date.now();
            setNow(freshNow);
            void save({ pausedUntil: paused ? 0 : pauseUntil(freshNow, 10) });
          },
        }, t(paused ? 'settingsResume' : 'settingsPause')))),

    catalogOptions.length > 0 ? h('div', { style: { ...rowStyle, borderBottom: 'none' } },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsQuickRoute')), h('div', { style: hintStyle }, t('settingsQuickRouteHint'))),
      h('select', {
        'aria-label': t('settingsQuickRoute'),
        disabled: locked,
        style: { ...inputStyle, minWidth: 180, maxWidth: '100%' },
        value: presetValue,
        onChange: onSelectPreset,
      },
      h('option', { key: '__inherit__', value: '' }, t('settingsInherit')),
      presetValue === '__custom__' ? h('option', { key: '__custom__', value: '__custom__' }, t('settingsCustomRoute')) : null,
      catalogOptions.map((opt) => h('option', { key: opt.value, value: opt.value }, opt.label)))) : null,

    h('div', { style: { ...rowStyle, borderBottom: 'none' } },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsProvider')), h('div', { style: hintStyle }, t('settingsProviderHint'))),
      h('input', {
        type: 'text',
        disabled: locked,
        style: { ...inputStyle, minWidth: 180 },
        placeholder: current.provider === '' ? t('settingsInherit') : '',
        'aria-label': t('settingsProvider'),
        'aria-describedby': 'next-say-route-hint',
        'aria-invalid': !routeComplete,
        value: providerText,
        onChange: (event) => editField('provider', event.target.value),
      })),

    h('div', { style: { ...rowStyle, borderBottom: 'none' } },
      h('div', { style: rowBodyStyle }, h('div', { style: labelStyle }, t('settingsModel')), h('div', { style: hintStyle }, t('settingsModelHint'))),
      h('input', {
        type: 'text',
        disabled: locked,
        style: { ...inputStyle, minWidth: 180 },
        placeholder: current.model === '' ? t('settingsInherit') : '',
        'aria-label': t('settingsModel'),
        'aria-describedby': 'next-say-route-hint',
        'aria-invalid': !routeComplete,
        value: modelText,
        onChange: (event) => editField('model', event.target.value),
      })),

    h('div', { style: rowStyle },
      h('p', { id: 'next-say-route-hint', style: { ...hintStyle, ...rowBodyStyle, margin: 0 } }, t(routeComplete ? 'settingsRouteHint' : 'settingsRouteIncomplete')),
      h('button', {
        type: 'button',
        style: { ...inputStyle, cursor: routeChanged && routeComplete && !locked ? 'pointer' : 'default' },
        disabled: !routeChanged || !routeComplete || locked,
        'aria-describedby': 'next-say-route-hint',
        onClick: () => { void commitRoute(); },
      }, t('settingsSaveRoute'))),

    h('div', { style: rowStyle },
      h('div', { style: rowBodyStyle },
        h('div', { style: labelStyle }, t('settingsLastPrediction')),
        h('div', { style: { ...hintStyle, overflowWrap: 'anywhere' } }, formatLastPrediction(lastPrediction))),
      h('button', {
        type: 'button',
        disabled: status === 'loading' || status === 'saving',
        style: { ...inputStyle, cursor: status === 'loading' || status === 'saving' ? 'default' : 'pointer' },
        onClick: () => { void reloadSettings(); },
      }, t('settingsRefreshDiag'))),

    h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingTop: 14 } },
      h('button', {
        type: 'button',
        style: { ...inputStyle, cursor: locked ? 'default' : 'pointer' },
        disabled: locked,
        onClick: () => {
          editsRef.current = {};
          editVersions.current = {};
          setEdits({});
          void save({ reset: true });
        },
      }, t('settingsReset')),
      h('span', { style: hintStyle }, t('settingsResetHint')),
      h('span', { role: 'status', 'aria-live': 'polite', style: hintStyle }, locked ? t('settingsUncertain') : status === 'loading' ? t('settingsReloading') : status === 'saving' ? t('settingsSaving') : status === 'failed' ? t('settingsFailed') : Object.keys(edits).length > 0 ? t('settingsUnsaved') : status === 'saved' ? t('settingsSaved') : ''),
      locked || settingsStore.error !== undefined ? h('button', {
        type: 'button', style: { ...inputStyle, cursor: 'pointer' },
        disabled: status === 'loading' || status === 'saving',
        onClick: () => { void reloadSettings(); },
      }, t('settingsReload')) : null),
  );
}
