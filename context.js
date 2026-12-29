function orbitParseWindow(text) {
  const trimmed = text.trim();
  if (/^\d{1,3}(?:,\d{3})+$/.test(trimmed)) return Number(trimmed.replaceAll(',', ''));
  const match = /^(\d+)(?:\.(\d+))?\s*([km])?$/i.exec(trimmed);
  if (!match) return null;
  // 按小数位换算，避免 1.001K 等输入被浮点误差误判为非整数。
  const places = match[3]?.toLowerCase() === 'm' ? 6 : match[3] ? 3 : 0;
  const fraction = (match[2] ?? '').replace(/0+$/, '');
  if (fraction.length > places) return null;
  return Number(match[1] + fraction.padEnd(places, '0'));
}

function orbitValidWindow(value) {
  return Number.isSafeInteger(value) && value >= 8_000 && value <= 2_000_000;
}

// null 是跟随默认值，不能和无效输入或无改动混为一谈。
function orbitWindowDraft(text, mode, selection) {
  const value = orbitParseWindow(text);
  const reset = value != null && value === selection.defaultWindow;
  const valid = reset || orbitValidWindow(value);
  const changed = valid && (reset && mode === 'default' ? selection.override != null
    : value !== selection.config.model_context_window);
  return {value, valid, changed, override:reset ? null : value};
}

// 只向界面和诊断传递已知原因，不透出宿主异常中的路径或会话内容。
const orbitContextReasons = {
  no_service: '上下文服务不可用',
  read_failed: '读取上下文设置失败',
  refresh_failed: '读取上下文设置失败，请稍后重试',
  no_sidebar_row: '请展开侧栏并选中当前会话',
  no_model_label: '未识别到当前模型',
  unresolved: '当前模型未提供窗口设置',
  empty_thread: '未识别到会话',
  thread_mismatch: '侧栏指向其他会话',
  composer_mismatch: '输入框或模型不匹配',
  owner_unknown: '无法确认是本机会话',
  invalid_window: '窗口设置格式不兼容',
  invalid_limit: '压缩点数据不可用',
  catalog_unavailable: '模型目录不可用',
  config_mismatch: '窗口配置与模型目录不一致',
  storage_unavailable: '无法访问本机设置',
  invalid_record: '本机窗口记录格式不兼容',
};

function orbitLocalContextOwner(root, threadId) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(threadId) ||
      !codexPlusUsageVisible(root) || root.getAttribute('data-composer-placement') !== 'thread' ||
      root.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const markers = [...root.querySelectorAll('[data-above-composer-conversation-id]')]
    .filter(node => node.closest('[data-codex-composer-root]') === root);
  if (markers.length !== 1) return false;
  const raw = markers[0].getAttribute('data-above-composer-conversation-id');
  if (codexPlusUsageValidThreadId(raw) !== threadId) return false;
  let local = raw === `local:${threadId}`;
  for (const node of [root, markers[0]]) {
    for (const attr of ['data-above-composer-host-id', 'data-composer-host-id', 'data-host-id']) {
      const host = node.getAttribute(attr);
      if (host && host !== 'local') return false;
      if (host) local = true;
    }
  }
  let found = false;
  const rows = document.querySelectorAll(`[data-app-action-sidebar-thread-id$="${threadId}"],[data-sidebar-archive-thread-id="${threadId}"]`);
  for (const row of rows) {
    const rowId = row.getAttribute('data-app-action-sidebar-thread-id');
    const archived = row.getAttribute('data-sidebar-archive-thread-id');
    if (rowId !== threadId && !rowId?.endsWith(`:${threadId}`) && archived !== threadId) continue;
    const host = row.getAttribute('data-app-action-sidebar-thread-host-id');
    const kind = row.getAttribute('data-app-action-sidebar-thread-kind');
    if (codexPlusUsageValidThreadId(rowId) !== threadId || (archived && codexPlusUsageValidThreadId(archived) !== threadId)
        || (kind && kind !== 'local') || (host && host !== 'local')) return false;
    found = true;
    if (host === 'local' || rowId === `local:${threadId}`) local = true;
  }
  return found && local;
}

function orbitLocalWindow(threadId, current) {
  const {model, label, defaultWindow} = current;
  const catalog = window.__codexPlusModelCatalogRuntime;
  const runtime = catalog?.catalog?.runtimeContext;
  if (catalog?.failure || runtime?.status !== 'ok' || !Object.hasOwn(runtime.models ?? {}, model)) {
    return {reason:'catalog_unavailable'};
  }
  const defaults = runtime.models[model];
  const limit = defaults?.model_auto_compact_token_limit;
  if (defaults?.model_context_window !== defaultWindow || !Number.isSafeInteger(limit) || limit <= 0) {
    return {reason:'config_mismatch'};
  }
  const percent = runtime.effectiveWindowPercents?.[model];
  if (percent !== undefined && !(Number.isFinite(percent) && percent > 0 && percent <= 100)) {
    return {reason:'config_mismatch'};
  }
  const resolveWindow = override => {
    const config = override === null ? {...defaults} : {
      model_context_window: override,
      model_auto_compact_token_limit: Math.min(override, Math.max(1, Math.floor(override * (limit / defaultWindow)))),
    };
    const effectiveWindow = override === null ? runtime.effectiveWindows?.[model] ?? defaultWindow
      : percent === undefined ? override : Math.floor(override * percent / 100);
    return {config, effectiveWindow};
  };
  // 侧栏的结果只用来验证计算规则，不读取或沿用该会话的本机记录。
  const expected = resolveWindow(current.override);
  if (current.config?.model_context_window !== expected.config.model_context_window ||
      current.config?.model_auto_compact_token_limit !== expected.config.model_auto_compact_token_limit ||
      current.effectiveWindow !== expected.effectiveWindow) return {reason:'config_mismatch'};
  const localKey = `codex-plus:thread-context:${JSON.stringify([threadId, model])}`;
  let raw;
  try { raw = window.localStorage.getItem(localKey); }
  catch { return {reason:'storage_unavailable'}; }
  let override = null;
  if (raw !== null) {
    const record = typeof raw === 'string' && /^(\d+):(\d+)$/.exec(raw);
    if (!record || !orbitValidWindow(Number(record[1])) || !Number.isSafeInteger(Number(record[2])) || Number(record[2]) < 1) {
      return {reason:'invalid_record'};
    }
    if (Date.now() - Number(record[2]) < 90 * 86400000) override = Number(record[1]);
  }
  const {config, effectiveWindow} = resolveWindow(override);
  if (!Number.isSafeInteger(effectiveWindow) || effectiveWindow <= 0) return {reason:'invalid_window'};
  return {selection:{threadId, model, label, defaultWindow, config, effectiveWindow, override, localKey, raw}};
}

function orbitApplyLocalWindow(selection, value) {
  const {localKey, raw} = selection;
  const storage = window.localStorage;
  if (!localKey || (value !== null && !orbitValidWindow(value)) || storage.getItem(localKey) !== raw) {
    throw new Error('窗口设置已变更，请重新打开');
  }
  const record = value === null ? null : `${value}:${Date.now()}`;
  if (record === null) storage.removeItem(localKey);
  else storage.setItem(localKey, record);
  if (storage.getItem(localKey) !== record) throw new Error('窗口设置未保存');
  return {status:'deferred'};
}

function installRemixContext(ctx) {
  const api = orbitOptionalService(ctx, 'sessionContext');
  // 可选服务变化时同一个拓展可能重新挂载，不让旧服务的闭包继续读写。
  codexPlusUsageHost.edit = null;
  codexPlusUsageHost.refreshContext = null;
  codexPlusUsageHost.selection = () => null;
  codexPlusUsageHost.contextStatus = () => ({reason:'no_service'});
  if (typeof api?.read !== 'function') return;
  let disposed = false;
  let refreshing;
  let failedThread;
  const refreshCatalog = () => refreshing ??= Promise.resolve().then(() => api.refresh?.())
    .then(() => { failedThread = null; })
    .finally(() => { refreshing = null; });
  const windowKey = ({threadId, model}) => `window:${JSON.stringify([threadId, model])}`;
  const zh = () => (ctx.locale.current || document.documentElement.lang || 'en').startsWith('zh');
  const t = (cn, en) => zh() ? cn : en;
  const format = (value) => new Intl.NumberFormat(zh() ? 'zh-CN' : 'en-US').format(value);
  const compact = (value) => {
    if (value < 1000) return String(value);
    if (value >= 1_000_000 && value % 1000 === 0) return `${value / 1_000_000}M`;
    const fraction = String(value % 1000).padStart(3, '0').replace(/0+$/, '');
    return `${Math.trunc(value / 1000)}${fraction ? `.${fraction}` : ''}K`;
  };
  const nativeAction = '[data-orbit-context-target="native"]';
  const detailsTrigger = `#${codexPlusUsageStatusLineId} button[data-usage="context"]`;
  const native = `[data-codex-composer-root] span:is([role="img"],${nativeAction}):is([aria-label^="上下文用量"],[aria-label^="Context usage"],[aria-label^="Context window"],[aria-label^="Context used"])`;
  const modelTrigger = '[data-composer-navigation-target="reasoning"]';
  const composerFor = node => node?.closest?.('[data-codex-composer-root]');
  const hostComposer = () => [...document.querySelectorAll('[data-codex-composer-root]')]
    .find(node => node.getBoundingClientRect().width > 0);
  const triggerFor = root => [...(root?.querySelectorAll(modelTrigger) ?? [])]
    .find(node => node.getBoundingClientRect().width > 0);
  const triggerLabel = trigger => trigger?.querySelector('[data-tooltip-overflow-target] span.truncate.whitespace-nowrap')?.textContent?.trim()
    || trigger?.querySelector('[data-model-selection-label]')?.textContent?.trim();
  // 宿主从第一个有宽度的输入框取模型，从侧栏取会话。分栏时两者可能不属于同一输入框。
  const matchesComposer = (button, current) => {
    if (button?.isConnected === false) return false;
    const root = composerFor(button);
    if (!root) return true;
    if (root.closest(codexPlusUsageBackground)) return false;
    if (current.threadId && root.getAttribute('data-composer-placement') === 'home') return false;
    const marker = codexPlusUsageComposerMarker(root);
    if (marker && codexPlusUsageValidThreadId(marker) !== current.threadId) return false;
    const label = triggerLabel(triggerFor(root));
    return label ? label === current.label : !observedModelTrigger || composerFor(observedModelTrigger) === root;
  };
  const readContext = () => {
    const {node, threadId} = codexPlusUsageState;
    const current = api.read();
    if (typeof current?.then === 'function') {
      Promise.resolve(current).catch(() => {});
      return {reason:'read_failed'};
    }
    if (!current) {
      if (threadId && failedThread === threadId) return {reason:'refresh_failed'};
      const hasRow = [...document.querySelectorAll('[data-app-action-sidebar-thread-id]')].some(row =>
        codexPlusUsageValidThreadId(row.getAttribute('data-app-action-sidebar-thread-id')) === threadId);
      return {reason:!hasRow ? 'no_sidebar_row' : !triggerLabel(observedModelTrigger) ? 'no_model_label' : 'unresolved'};
    }
    if (typeof current.threadId !== 'string' || (threadId && !current.threadId)) return {reason:'empty_thread'};
    if (typeof current.model !== 'string' || !current.model.trim()) return {reason:'no_model_label'};
    const size = current.config?.model_context_window;
    const limit = current.config?.model_auto_compact_token_limit;
    if (![size, current.effectiveWindow, current.defaultWindow].every(n => Number.isSafeInteger(n) && n > 0) ||
        (current.override !== null && !orbitValidWindow(current.override))) return {reason:'invalid_window'};
    if (!Number.isSafeInteger(limit) || limit <= 0) return {reason:'invalid_limit'};
    if (!threadId || current.threadId === threadId) {
      return matchesComposer(node, current) ? {selection:current} : {reason:'composer_mismatch'};
    }
    // 宿主可能从侧栏取 ID、从输入框取模型。只在两者错位时核对本机记录，绝不套用侧栏的配置。
    const root = composerFor(node);
    if (!node?.isConnected || !root) return {reason:'thread_mismatch'};
    if (hostComposer() !== root || !current.label || triggerLabel(triggerFor(root)) !== current.label) {
      return {reason:'composer_mismatch'};
    }
    if (!orbitLocalContextOwner(root, threadId)) return {reason:'owner_unknown'};
    const local = orbitLocalWindow(threadId, current);
    if (local.selection) codexPlusUsageDiagnoseOnce('usage_context_bound', 'composer', {source:'composer'});
    return local;
  };
  const contextStatus = () => {
    try {
      const result = readContext();
      if (result.selection || failedThread !== codexPlusUsageState.threadId) failedThread = null;
      return result;
    } catch {
      return {reason:'read_failed'};
    }
  };
  let panel = null;
  let anchor = null;
  let updatePanel = null;
  let observedModelTrigger = null;
  const make = (tag, name = '', text) => {
    const node = document.createElement(tag);
    node.dataset.codexPlusExt = codexPlusUsageOwner;
    node.className = name;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const close = () => {
    if (!panel) return;
    panel.remove(); panel = null; updatePanel = null;
    if (anchor?.isConnected) anchor.focus({ preventScroll: true });
    anchor = null;
  };
  const open = (button) => {
    let {selection:selected} = contextStatus();
    const fromPill = button.matches(detailsTrigger);
    if (!selected || (fromPill && selected.threadId !== codexPlusUsageState.threadId) ||
        !matchesComposer(button, selected)) return;
    const {threadId, model} = selected;
    const key = windowKey(selected);
    const backup = threadId ? orbitTryCache(storage => storage.get(key)) : null;
    close(); anchor = button;
    const dialog = panel = make('dialog', 'orbit-context-panel');
    dialog.id = 'orbit-context-panel'; dialog.setAttribute('aria-labelledby', 'orbit-context-heading');
    const form = make('form', 'orbit-context-form');
    const header = make('div', 'orbit-context-head');
    const heading = make('h2', '', t('调节上下文', 'Adjust context')); heading.id = 'orbit-context-heading';
    const capacity = make('div', 'orbit-context-capacity');
    capacity.id = 'orbit-context-capacity';
    const windowLabel = make('span');
    const windowValue = make('strong');
    capacity.append(windowLabel, windowValue);
    header.append(heading, capacity);

    const labels = make('div', 'orbit-context-labels');
    const label = make('label', '', t('设置窗口大小', 'Set window size'));
    label.htmlFor = 'orbit-context-window';
    const defaults = make('div', 'orbit-context-default');
    const defaultValue = make('span');
    defaultValue.id = 'orbit-context-default';
    const reset = make('button', 'orbit-context-reset'); reset.type = 'button';
    reset.title = t('恢复默认', 'Reset to default');
    reset.setAttribute('aria-label', reset.title);
    reset.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 1 2.6 6.4M3 6v6h6"/></svg>';
    defaults.append(defaultValue, reset);
    labels.append(label, defaults);
    const field = make('div', 'orbit-context-field');
    const input = make('input', 'orbit-context-input');
    input.id = label.htmlFor; input.type = 'text'; input.spellcheck = false; input.autocomplete = 'off';
    input.setAttribute('aria-label', `${label.textContent} (tokens)`);
    const descriptions = 'orbit-context-default orbit-context-message orbit-context-scope';
    field.append(input, make('span', '', 'tokens'));
    const feedback = make('div', 'orbit-context-feedback');
    const message = make('span', 'orbit-context-message');
    message.id = 'orbit-context-message';
    message.setAttribute('role', 'status');
    const retry = make('button', 'orbit-context-retry', t('重试', 'Retry'));
    retry.type = 'button';
    feedback.append(message, retry);
    const restore = make('button', 'orbit-context-restore');
    restore.type = 'button';
    if (orbitValidWindow(backup)) restore.textContent = t(`填入上次值 ${compact(backup)}`, `Use previous ${compact(backup)}`);
    const footer = make('div', 'orbit-context-footer');
    const scope = make('div', 'orbit-context-scope');
    scope.id = 'orbit-context-scope';
    if (threadId) {
      scope.append(t('仅限本会话的当前模型', 'This chat and model'), make('br'),
        t('下次发送时生效', 'Applies next turn'));
    } else {
      scope.textContent = t('发送首条消息后可设置', 'Send a message to edit');
    }
    const actions = make('div', 'orbit-context-actions');
    const dismiss = make('button', 'orbit-context-cancel', t('取消', 'Cancel'));
    dismiss.type = 'button'; dismiss.onclick = close;
    const save = make('button', 'orbit-context-save');
    save.type = 'submit';
    actions.append(dismiss, save);
    footer.append(scope, actions);
    let phase = 'reading';
    let draft = 'initial';
    let failure = '';
    let used = 0;
    let actual = 0;
    const readError = t('无法读取窗口设置', 'Could not load window settings');
    const expectedLabel = t('预计生效窗口', 'Est. window');
    const rangeHint = t('可设置 8K 至 2M', 'Range: 8K to 2M');
    const showMessage = (tone, text) => {
      message.dataset.tone = tone;
      if (message.textContent !== text) message.textContent = text;
      if (!failure) message.title = '';
    };
    const sync = (finished = false) => {
      const {value, valid, changed} = orbitWindowDraft(input.value, draft, selected);
      const ready = !!threadId && phase === 'ready';
      // 预计窗口来自已保存的设置，不能当作输入草稿的预览。
      const showEstimate = valid && !changed && selected.effectiveWindow > 0;
      capacity.hidden = !actual && !showEstimate;
      input.setAttribute('aria-describedby', capacity.hidden ? descriptions : `orbit-context-capacity ${descriptions}`);
      input.disabled = !threadId || phase === 'saving';
      save.disabled = !ready || !changed;
      save.textContent = phase === 'saving' ? t('应用中…', 'Applying…') : t('应用', 'Apply');
      const pinnedDefault = selected.override === selected.defaultWindow && draft !== 'default';
      reset.disabled = !ready || (value === selected.defaultWindow && !pinnedDefault);
      retry.hidden = phase !== 'failed';
      restore.hidden = !orbitValidWindow(backup) || selected.override != null || backup === selected.defaultWindow;
      restore.disabled = !ready || value === backup;
      // 输入 400K 时，先键入的 4、40、400 还不是最终值。
      const partial = !finished && /^\d{0,3}(?:\.\d{0,6})?$/.test(input.value.trim());
      const invalid = !valid && draft === 'custom' && !partial;
      if (invalid) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
      if (failure) return showMessage('error', failure);
      if (phase === 'reading' && threadId) return showMessage('hint', t('正在读取设置…', 'Loading settings…'));
      if (invalid) return showMessage('error', value == null
        ? t('格式示例：400K 或 1.2M', 'Try 400K or 1.2M.')
        : t('请输入 8K 至 2M 之间的值', 'Enter a value from 8K to 2M.'));
      if (changed && used > value) {
        const amount = codexPlusUsageFormatCompact(used);
        return showMessage('warning', t(`已用 ${amount}，缩小后可能需要压缩`, `Using ${amount}. May need compaction.`));
      }
      if (showEstimate && actual && actual !== selected.effectiveWindow) {
        const next = codexPlusUsageFormatCompact(selected.effectiveWindow);
        return showMessage('hint', `${expectedLabel} ${next}`);
      }
      showMessage('hint', changed && actual && value > actual
        ? t(`${rangeHint}，实际窗口可能更小`, '8K to 2M. Actual size may be smaller.')
        : rangeHint);
    };
    let lastSelection;
    const updateSelection = ({selection:latest, reason}) => {
      if (panel !== dialog) return;
      const state = codexPlusUsageState;
      if ((fromPill && threadId !== state.threadId) ||
          ['composer_mismatch','thread_mismatch','owner_unknown','empty_thread'].includes(reason) ||
          (latest && (latest.threadId !== threadId || latest.model !== model || !matchesComposer(button, latest)))) { close(); return; }
      // 刷新失败时宿主可能暂时没有目录，保留草稿，但不能沿用上一次的校验。
      if (!latest) {
        if (phase === 'ready') {
          phase = 'failed';
          failure = readError;
          sync();
        }
        return;
      }
      const reading = threadId && threadId === state.threadId
        ? remixContextReading(state.tokenUsage.get(threadId), codexPlusUsageSnapshot(state.cache.get(threadId))) : null;
      actual = reading?.modelContextWindow || 0;
      used = reading?.contextTokens || 0;
      const signature = [latest.label, latest.config.model_context_window, latest.defaultWindow,
        latest.override, latest.effectiveWindow, !!latest.localKey, actual, used, phase].join('|');
      if (lastSelection === signature) return;
      lastSelection = signature;
      selected = latest;
      const size = actual || latest.effectiveWindow;
      windowLabel.textContent = actual ? t('当前实际窗口', 'Current window') : expectedLabel;
      windowValue.textContent = size ? codexPlusUsageFormatCompact(size) : '--';
      windowValue.title = size ? `${format(size)} tokens` : '';
      if (draft !== 'custom') {
        const value = compact(draft === 'default' ? latest.defaultWindow : latest.config.model_context_window);
        if (input.value !== value) {
          input.value = value;
          if (document.activeElement === input) input.select();
        }
      }
      const defaultWindow = compact(latest.defaultWindow);
      if (input.placeholder !== defaultWindow) input.placeholder = defaultWindow;
      const text = t(`默认 ${defaultWindow}`, `Default ${defaultWindow}`);
      if (defaultValue.textContent !== text) {
        defaultValue.textContent = text;
        defaultValue.title = `${format(latest.defaultWindow)} tokens`;
      }
      sync();
    };
    const refresh = async () => {
      phase = 'reading';
      failure = '';
      sync();
      try {
        await refreshCatalog();
        if (panel !== dialog) return;
        lastSelection = null;
        phase = 'ready';
        updateSelection(contextStatus());
      } catch (reason) {
        if (panel !== dialog) return;
        phase = 'failed';
        failure = readError;
        message.title = String(reason?.message || reason);
        sync();
      }
    };
    retry.onclick = () => {
      if (phase !== 'failed') return;
      input.focus({preventScroll:true});
      void refresh();
    };
    input.oninput = () => {
      draft = 'custom';
      if (phase === 'ready') failure = '';
      sync();
    };
    input.onblur = () => { if (phase === 'ready') sync(true); };
    const fill = (mode, value) => {
      draft = mode;
      failure = '';
      input.value = compact(value);
      sync();
      input.focus({preventScroll:true});
      input.select();
    };
    reset.onclick = () => fill('default', selected.defaultWindow);
    restore.onclick = () => fill('custom', backup);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (panel !== dialog || phase !== 'ready' || !threadId) return;
      const status = contextStatus();
      updateSelection(status);
      if (panel !== dialog || phase !== 'ready') return;
      const latest = status.selection;
      const {override, changed} = orbitWindowDraft(input.value, draft, selected);
      if (!changed) { sync(true); return; }
      phase = 'saving';
      failure = '';
      sync();
      let result;
      try {
        result = latest.localKey ? orbitApplyLocalWindow(latest, override) : await api.set(threadId, model, override);
      } catch (reason) {
        if (panel !== dialog) return;
        phase = 'ready';
        const detail = String(reason?.message || reason);
        failure = detail && detail.length <= (zh() ? 20 : 32)
          ? detail : t('应用失败，请重试', 'Could not apply. Try again.');
        message.title = detail === failure ? '' : detail;
        sync();
        input.focus({preventScroll:true});
        return;
      }
      if (disposed) return;
      orbitTryCache(storage => override === null ? storage.remove(key) : storage.set(key, override));
      if (panel !== dialog) return;
      close();
      if (latest.localKey) paint();
      if (result?.status === 'deferred') ctx.toast(t('已保存，下次发送时生效', 'Saved. Applies on next send.'));
    };
    updatePanel = updateSelection;
    updateSelection({selection:selected});
    form.append(header, labels, field, feedback, restore, footer);
    dialog.append(form); document.body.append(dialog); dialog.showModal();
    if (input.disabled) dismiss.focus(); else { input.focus(); input.select(); }
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
    dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });
    if (threadId) void refresh();
  };
  const restoreNative = (ring) => {
    ring.removeAttribute('data-orbit-context-target');
    ring.setAttribute('role', 'img');
    ring.removeAttribute('tabindex');
    ring.removeAttribute('aria-haspopup');
  };
  const canEdit = typeof api.set === 'function';
  codexPlusUsageHost.edit = canEdit ? open : null;
  codexPlusUsageHost.contextStatus = contextStatus;
  codexPlusUsageHost.selection = () => contextStatus().selection ?? null;
  // 仅在打开胶囊或主动重试时补读。不能把日志中的模型或侧栏选中项当成可写凭据。
  codexPlusUsageHost.refreshContext = async () => {
    const {threadId} = codexPlusUsageState;
    if (disposed || !threadId || codexPlusUsageHost.selection()?.threadId === threadId) return;
    try { await refreshCatalog(); }
    catch { if (!disposed && codexPlusUsageState.threadId === threadId) failedThread = threadId; }
    if (disposed || codexPlusUsageState.threadId !== threadId) return;
    paint();
    const {reason} = contextStatus();
    if (!reason) return;
    codexPlusUsageDiagnoseOnce('usage_context_unavailable', reason, {reason});
    return orbitContextReasons[reason];
  };
  const paint = () => {
    // 窗口重新聚焦时发起的刷新可能晚于拓展停用，不能重新接管原生圆环。
    if (disposed) return;
    const composer = hostComposer();
    const trigger = triggerFor(composer);
    if (trigger !== observedModelTrigger) {
      modelObserver.disconnect();
      observedModelTrigger = trigger;
      // React can update the committed model by changing only the existing text node.
      if (trigger) modelObserver.observe(trigger, { subtree: true, childList: true, characterData: true });
    }
    // 宿主清除覆盖与记录过期无法区分。备份只能由用户填入，切换会话不写回。
    const status = contextStatus();
    const current = status.selection;
    const standalone = document.getElementById('codex-plus-ext-session-context-window-style');
    const enableNative = canEdit && current && !standalone && composer && matchesComposer(composer, current);
    for (const ring of document.querySelectorAll(nativeAction)) {
      if (!enableNative || !ring.matches(native) || composerFor(ring) !== composer) restoreNative(ring);
    }
    if (enableNative) for (const ring of document.querySelectorAll(native)) {
      if (composerFor(ring) !== composer || !ring.getClientRects().length) continue;
      // Keep Codex's own trigger, SVG and tooltip handlers on the same node.
      if (!ring.matches(nativeAction)) {
        ring.dataset.orbitContextTarget = 'native';
        ring.tabIndex = 0;
        ring.setAttribute('aria-haspopup', 'dialog');
      }
      if (ring.getAttribute('role') !== 'button') ring.setAttribute('role', 'button');
    }
    codexPlusUsageRender(codexPlusUsageSnapshot(codexPlusUsageState.cache.get(codexPlusUsageState.threadId)));
    if (panel) {
      if (!anchor.isConnected || !anchor.matches(`${nativeAction},${native},${detailsTrigger}`)) close();
      else updatePanel?.(status);
    }
  };
  const modelObserver = new MutationObserver(paint);
  ctx.effect(() => {
    const style = make('style'); style.id = `codex-plus-ext-${codexPlusUsageOwner}-style`;
    // 宿主只按宽度找输入框。仅让宿主已标记为后台的输入框退出布局，切回时自动恢复。
    style.textContent = `
      :is(${codexPlusUsageBackground}) [data-codex-composer-root]{display:none!important}
      ${nativeAction}{cursor:pointer;border-radius:4px;min-inline-size:20px;min-block-size:20px}
      ${nativeAction}:hover{background:var(--color-token-bg-tertiary,var(--codex-plus-bg-hover,rgba(127,127,127,.14)))}
      ${nativeAction}:focus-visible{outline:2px solid var(--color-ring,currentColor);outline-offset:1px}
      #orbit-context-panel{
        position:fixed;inset:0;margin:auto;box-sizing:border-box;width:min(400px,calc(100vw - 24px));height:fit-content;
        max-height:calc(100dvh - 24px);padding:0;overflow:auto;overscroll-behavior:contain;container:orbit-window / inline-size;
        border:1px solid var(--orbit-edge);border-top-color:light-dark(#b9c9e0,#677280);border-radius:10px;
        color:var(--orbit-text);background:var(--orbit-panel);box-shadow:var(--orbit-shadow);
        font:inherit;font-size:13px;line-height:18px;letter-spacing:0;font-variant-numeric:tabular-nums;
        --orbit-danger:light-dark(#ab2533,#ff9c9c);
      }
      .orbit-context-panel::backdrop{background:rgba(0,0,0,.28)}
      .orbit-context-panel *{box-sizing:border-box;min-width:0;letter-spacing:0}
      .orbit-context-panel [hidden]{display:none!important}
      .orbit-context-panel button{font:inherit;cursor:pointer;border:0;border-radius:6px;padding:0;color:inherit;background:none}
      .orbit-context-panel button:focus-visible{outline:2px solid var(--orbit-accent);outline-offset:2px}
      .orbit-context-panel button:disabled{cursor:default;opacity:.5}
      .orbit-context-panel button:enabled:hover{background:var(--orbit-hover)}
      .orbit-context-panel button:enabled:active{filter:brightness(.92)}
      .orbit-context-form{display:grid;grid-template-columns:minmax(0,1fr);margin:0;padding:17px 19px 16px;overflow-wrap:anywhere}
      .orbit-context-head,.orbit-context-labels,.orbit-context-feedback,.orbit-context-footer{
        display:flex;align-items:center;justify-content:space-between;gap:6px 12px;
      }
      .orbit-context-head{align-items:baseline;flex-wrap:wrap}
      .orbit-context-head h2{margin:0;font-size:16px;line-height:22px;font-weight:600}
      .orbit-context-capacity{display:flex;align-items:baseline;gap:6px}
      .orbit-context-capacity strong{font:550 14px/18px ui-monospace,Menlo,monospace;color:var(--orbit-teal)}
      .orbit-context-capacity,.orbit-context-default,.orbit-context-feedback,.orbit-context-scope{
        color:var(--orbit-muted);font-size:12px;line-height:18px;
      }
      .orbit-context-labels{margin:16px 0 6px;flex-wrap:wrap}
      .orbit-context-labels label{font-weight:550}
      .orbit-context-default{display:flex;gap:4px;align-items:center}
      .orbit-context-reset{width:26px;height:26px;display:grid;place-items:center}
      .orbit-context-reset svg{width:15px;height:15px}
      .orbit-context-field{position:relative}
      .orbit-context-field span{position:absolute;right:12px;top:50%;transform:translateY(-50%);pointer-events:none;color:var(--orbit-muted);font-size:12px}
      .orbit-context-input{
        width:100%;height:40px;padding:0 68px 0 11px;border:1px solid var(--orbit-edge);border-radius:7px;
        background:var(--orbit-surface);color:var(--orbit-text);font:550 17px/22px ui-monospace,Menlo,monospace;
        box-shadow:inset 0 1px 3px #0001;outline:none;--field-color:var(--orbit-accent);
      }
      .orbit-context-input[aria-invalid=true]{--field-color:var(--orbit-danger);border-color:var(--field-color)}
      .orbit-context-input:focus{border-color:var(--field-color);box-shadow:0 0 0 3px color-mix(in srgb,var(--field-color) 15%,transparent)}
      .orbit-context-feedback{min-height:26px;margin:4px 0 12px}
      .orbit-context-message[data-tone=error]{color:var(--orbit-danger)}
      .orbit-context-message[data-tone=warning]{color:light-dark(#845106,#ffd084)}
      .orbit-context-panel :is(.orbit-context-retry,.orbit-context-restore){
        justify-self:start;flex:none;color:var(--orbit-accent);font-weight:550;padding:3px 6px;min-height:26px;
      }
      .orbit-context-restore{margin:0 0 10px}
      .orbit-context-footer{flex-wrap:wrap}
      .orbit-context-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-left:auto;width:154px;max-width:100%}
      .orbit-context-actions button{
        min-height:32px;padding:5px 2px;font-weight:550;background:var(--orbit-surface);
        box-shadow:inset 0 0 0 1px var(--orbit-edge),var(--orbit-highlight);
      }
      .orbit-context-actions .orbit-context-save{background:var(--orbit-accent);color:light-dark(white,#101c2c)}
      .orbit-context-actions .orbit-context-save:enabled:hover{background:light-dark(#08539c,#86c5ff)}
      @container orbit-window (max-width:340px){
        .orbit-context-form{padding:14px}
        .orbit-context-footer{column-gap:8px}
        .orbit-context-actions{width:128px}
      }
    `;
    document.head.append(style);
    return () => {
      disposed = true;
      modelObserver.disconnect();
      close();
      document.querySelectorAll(nativeAction).forEach(restoreNative);
      style.remove();
    };
  });
  ctx.listen(document, 'click', (event) => {
    const button = event.target.closest?.(nativeAction);
    if (button) { event.preventDefault(); open(button); }
  }, true);
  ctx.listen(window, 'keydown', (event) => {
    if (!panel?.contains(event.target)) {
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.(nativeAction)) {
        event.preventDefault();
        if (event.key === 'Enter' && !event.repeat) open(event.target);
      }
      return;
    }
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); close(); }
  }, true);
  ctx.listen(window, 'keyup', (event) => {
    if (event.key === ' ' && event.target.matches?.(nativeAction)) {
      event.preventDefault();
      open(event.target);
    }
  }, true);
  ctx.listen(window, 'focus', () => { void refreshCatalog().then(paint, paint); });
  ctx.on('sessionContext/changed', paint);
  ctx.onScan(paint, { phase: 'light' });
  paint();
}
