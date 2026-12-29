  const remixMinCompactPercent = 50;

  function orbitThresholdStatus(selection, reason) {
    if (!selection?.threadId || selection.threadId !== codexPlusUsageState.threadId) {
      return {message:orbitContextReasons[reason] || "会话设置不可用"};
    }
    if (typeof codexPlusUsageHost.compact !== "function") return {message:"压缩服务不可用"};
    const size = selection.config?.model_context_window;
    const configured = selection.config?.model_auto_compact_token_limit;
    if (!selection.model || ![size,configured].every(n => Number.isSafeInteger(n) && n > 0)) {
      return {message:"压缩点数据不可用"};
    }
    // 滑杆只能提前压缩。最右端跟随宿主设置，最多取配置窗口的 90%。
    const limit = Math.min(configured, Math.floor(size * 9 / 10));
    const key = `compact:${selection.threadId}:${selection.model}`;
    // 旧版本允许低至 1%。显示与实际触发都使用新下限，不改写旧设置。
    const storage = codexPlusUsageHost.storage;
    if (typeof storage?.set !== "function" || typeof storage?.remove !== "function") return {message:"无法保存压缩设置"};
    let saved;
    try { saved = storage.get(key); }
    catch { return {message:"无法读取压缩设置"}; }
    const percent = Number.isInteger(saved) && saved > 0 ? Math.max(remixMinCompactPercent, saved) : null;
    const custom = percent != null && Math.round(size * percent / 100) < limit;
    return {setting:{ key, size, limit, custom, percent: custom ? percent : limit * 100 / size,
      tokens: custom ? Math.round(size * percent / 100) : limit }};
  }

  function remixThreshold(selection) {
    return orbitThresholdStatus(selection).setting ?? null;
  }

  function buildRemixThreshold(part) {
    const panel = document.createElement("div");
    panel.className = "codex-plus-usage-auto";
    const help = "调低可提前压缩，最右为默认值";
    panel.innerHTML = `<div class="orbit-limit"><label for="orbit-threshold">自动压缩</label>
      <span class="orbit-other" title="原用量栏仍在运行，可能按其阈值提前压缩。" role="img" aria-label="原用量栏也可能提前压缩"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4m0 4h.01"/></svg></span>
      <output for="orbit-threshold"></output>
      <button type="button" class="codex-plus-usage-item" title="恢复 Codex++ 默认阈值" aria-label="恢复 Codex++ 默认阈值"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 1 2.6 6.4M3 6v6h6"/></svg></button></div>
      <input id="orbit-threshold" type="range" step="1" disabled>
      <span id="orbit-threshold-note" role="status" hidden></span>`;
    part.popover.append(panel);
    const input = panel.querySelector("input");
    const note = panel.querySelector("#orbit-threshold-note");
    const output = panel.querySelector("output");
    const reset = panel.querySelector("button");
    const description = `${help}。仅本会话的当前模型生效，达到阈值后在本轮正常结束时压缩。`;
    const label = panel.querySelector("label");
    let setting, draftKey, pending, measured;
    function paint(percent, tokens, custom) {
      // 默认标线按 Codex 实测窗口定位。滑杆取值、保存和提前压缩仍按原配置计算。
      const useMeasured = !custom && !pending && Number.isSafeInteger(measured?.compactLimit)
        && Number.isSafeInteger(measured.modelContextWindow)
        && measured.compactLimit > 0 && measured.compactLimit <= measured.modelContextWindow;
      const size = useMeasured ? measured.modelContextWindow : setting?.size;
      label.textContent = pending ? "自动压缩（下次生效）" : "自动压缩";
      if (useMeasured) tokens = measured.compactLimit;
      // 只读时按实际窗口展示压缩点。没有可靠读数就清空滑块，不能沿用上个会话的位置。
      if (input.disabled) {
        const known = !!setting || useMeasured;
        const fraction = known ? tokens / size : 0;
        input.min = "0";
        input.max = "100";
        input.step = "any";
        input.value = String(fraction * 100);
        input.style.setProperty("--usage-context-fill", `${fraction * 100}%`);
        input.setAttribute("data-unknown",String(!known));
        input.setAttribute("aria-valuetext",known ? `${codexPlusUsageFormatNumber(tokens)} tokens` : "压缩点未知");
      }
      if (!setting && !useMeasured) {
        part.gauge?.mark(null);
        output.textContent = "--";
        output.title = label.title;
        return;
      }
      part.gauge?.mark(pending ? null : tokens);
      // 比例是滑杆的设置值，不是已用空间的占比。平时只显示标线对应的容量。
      const ratio = setting ? `${Number(percent.toFixed(2))}%` : "";
      output.textContent = draftKey ? ratio : codexPlusUsageFormatCompact(tokens);
      const source = custom ? "提前压缩" : useMeasured ? "Codex 自动压缩" : "Codex++ 默认";
      output.title = `${pending ? "下次生效 · " : ""}${source} · ${codexPlusUsageFormatNumber(tokens)} / ${codexPlusUsageFormatNumber(size)} tok`;
      if (input.disabled) return;
      input.setAttribute("aria-valuetext",`${custom ? `设置窗口的 ${ratio}` : "默认"} · ${codexPlusUsageFormatNumber(tokens)} tokens`);
      const span = Number(input.max) - remixMinCompactPercent;
      const fill = span > 0 ? (input.valueAsNumber - remixMinCompactPercent) / span : 0;
      input.style.setProperty("--usage-context-fill", `${fill * 100}%`);
    }
    input.oninput = () => {
      if (input.disabled || !setting) return;
      draftKey = setting.key;
      const tokens = Math.round(setting.size * input.valueAsNumber / 100);
      if (tokens >= setting.limit) paint(setting.limit * 100 / setting.size, setting.limit, false);
      else paint(input.valueAsNumber, tokens, true);
    };
    // 拖回起点松手时浏览器不会触发 change，仍需退出比例预览。
    input.onpointerup = input.onpointercancel = event => {
      if (!draftKey) return;
      const original = setting.custom ? String(setting.percent) : input.max;
      if (event.type === "pointerup" && input.value !== original) return;
      draftKey = null;
      input.value = original;
      paint(setting.percent, setting.tokens, setting.custom);
    };
    function save(percent) {
      if (input.disabled || !setting) return;
      const latest = remixThreshold(codexPlusUsageHost.selection());
      draftKey = null;
      if (latest && latest.key === setting.key && latest.size === setting.size && latest.limit === setting.limit) {
        try {
          if (percent >= remixMinCompactPercent && Math.round(latest.size * percent / 100) < latest.limit) codexPlusUsageHost.storage.set(latest.key,percent);
          else codexPlusUsageHost.storage.remove(latest.key);
        } catch {
          codexPlusUsageHost.toast("无法保存压缩设置", "warn");
        }
      }
      codexPlusUsageState.lastFingerprint = "";
      codexPlusUsageRender(codexPlusUsageSnapshot(codexPlusUsageState.cache.get(codexPlusUsageState.threadId)));
    }
    input.onchange = () => { if (draftKey === setting?.key) save(input.valueAsNumber); };
    reset.onclick = () => save(null);
    return (next, waiting = false, reading, message) => {
      measured = reading;
      if (draftKey && draftKey === next?.key && setting.size === next.size && setting.limit === next.limit) {
        if (pending !== waiting) {
          pending = waiting;
          input.oninput();
        }
        return;
      }
      pending = waiting;
      draftKey = null;
      setting = next;
      const reason = !next ? message || "会话设置不可用"
        : next.limit <= Math.round(next.size * remixMinCompactPercent / 100) ? `默认压缩点不高于 ${remixMinCompactPercent}%` : "";
      reset.disabled = !next?.custom || !!reason;
      input.disabled = !!reason;
      input.hidden = false;
      note.hidden = !reason;
      note.textContent = reason ? `只读 · ${reason}` : "";
      label.title = reason || help;
      if (reason) {
        input.removeAttribute("aria-description");
        input.setAttribute("aria-describedby","orbit-threshold-note");
        paint(next?.percent,next?.tokens,false);
        return;
      }
      input.removeAttribute("aria-describedby");
      input.removeAttribute("data-unknown");
      input.setAttribute("aria-description",description);
      input.step = "1";
      input.min = String(remixMinCompactPercent);
      input.max = String(Math.max(remixMinCompactPercent, Math.ceil(next.limit * 100 / next.size)));
      input.value = next.custom ? String(next.percent) : input.max;
      paint(next.percent,next.tokens,next.custom);
    };
  }

  async function codexPlusUsageCompact(threadId) {
    const state = codexPlusUsageState;
    if (!codexPlusUsageHost.compact || state.compacting.has(threadId)) return;
    const button = state.parts?.context?.compact;
    state.compacting.add(threadId);
    if (button && state.threadId === threadId) {
      state.parts.context.cancelCompact();
      button.disabled = true;
    }
    try {
      await codexPlusUsageHost.compact(threadId);
      codexPlusUsageSchedule(0);
    } catch (error) {
      if (state.node?.isConnected) codexPlusUsageHost.toast(`上下文压缩失败：${error?.message || error}`, "error");
    } finally {
      state.compacting.delete(threadId);
      if (button) button.disabled = state.compacting.has(state.threadId);
    }
  }

  function codexPlusUsageTrackCompactTurn(threadId, turnId, time) {
    const state = codexPlusUsageState;
    const id = codexPlusUsageValidThreadId(threadId);
    if (!id || id !== state.threadId || typeof turnId !== "string" || !turnId || state.compacting.has(id)) return;
    if (!Number.isFinite(time)) remixRecordTurnTime(id, turnId, "turn/start", Date.now());
    const selection = codexPlusUsageHost.selection();
    if (selection?.threadId !== id) return;
    if (state.compactTurns.get(id)?.turnId !== turnId) state.compactTurns.set(id, {
      turnId, started: Number.isFinite(time) ? time : Date.now(), model: selection.model, window: selection.effectiveWindow,
    });
  }

  async function codexPlusUsageAutoCompact(threadId, turnId, wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms))) {
    const state = codexPlusUsageState;
    const id = codexPlusUsageValidThreadId(threadId);
    const turn = state.compactTurns.get(id);
    const eligible = () => state.running && state.threadId === id
      && state.compactTurns.get(id) === turn && !state.compacting.has(id);
    if (!turn || turn.turnId !== turnId || turn.completed) return;
    turn.completed = true;
    if (!eligible() || !remixThreshold(codexPlusUsageHost.selection())?.custom) return;
    // The completed turn and the final token_count can become visible on different ticks.
    for (const delay of [400, 900, 1700]) {
      await wait(delay);
      if (!eligible()) return;
      const result = await codexPlusUsageHost.call("/thread-usage-live", { session_id: id }).catch((error) => {
        codexPlusUsageDiagnoseOnce("usage_auto_compact_read_failed",error.name,{errorName:error.name});
        return null;
      });
      if (!eligible()) return;
      const latest = result?.status === "ok" && Array.isArray(result.events) ? result.events.at(-1) : null;
      if (latest?.turn_id !== turnId || !(Date.parse(latest.t) >= turn.started - 2000)) continue;
      const selection = codexPlusUsageHost.selection();
      const limit = remixThreshold(selection);
      if (!limit?.custom || selection.model !== turn.model || selection.effectiveWindow !== turn.window
        || latest.context_window !== turn.window) return;
      if (latest.total_tokens >= limit.tokens) await codexPlusUsageCompact(id);
      else continue;
      return;
    }
  }

  const compactRetryDelays = [1500, 5000, 15000];

  function remixCompactKey(at, native, window) {
    return `${at}:${native}:${window}`;
  }

  // 原始用量只作为匹配键，不能用修正后的计数回查日志或参与提前压缩。
  function remixContextReading(ledger, snapshot) {
    const at = snapshot?.contextAt;
    const size = snapshot?.modelContextWindow;
    const native = snapshot?.contextTokens;
    let row = ledger?.compactReadings?.get(remixCompactKey(at,native,size));
    const last = ledger?.compactRow;
    // 新一拍的日志正在读取时，短暂保留同一窗口的上次读数，压缩回落后不能沿用。
    if (!row && ledger?.compactPending && last?.window === size && last?.at < at && last.native <= native) {
      row = last;
    }
    return {
      contextAt: row?.at ?? at, modelContextWindow: size, streaming: snapshot?.streaming,
      contextTokens: row?.total, context: codexPlusUsagePercent(row?.total,size),
      estimated: row?.actual === false, compactLimit: row?.limit,
    };
  }

  function remixContextPoints(ledger, snapshot) {
    const current = remixContextReading(ledger,snapshot);
    const history = ledger?.contextHistory ?? [];
    const points = [];
    for (const {at,contextWindow,contextTokens} of history) {
      if (at >= current.contextAt) break;
      const row = ledger.compactReadings?.get(remixCompactKey(at,contextTokens,contextWindow));
      points.push({at,contextWindow,contextTokens:row?.total,estimated:row?.actual === false});
    }
    if (Number.isFinite(current.contextAt)) {
      points.push({at:current.contextAt,contextWindow:current.modelContextWindow,
        contextTokens:current.contextTokens,estimated:current.estimated});
    }
    return points.slice(-remixContextHistoryLimit);
  }

  function remixEnsureCompact(state, ledger, snapshot) {
    if (!state.running || !ledger || ledger.compactPending || !Number.isFinite(snapshot?.contextAt)
        || !codexPlusUsageHost.compactUsage) return;
    const { contextAt: at, contextTokens: native, modelContextWindow: window } = snapshot;
    const check = ledger.compactCheck;
    if (!check || check.at !== at || check.native !== native || check.window !== window) {
      ledger.compactCheck = { at, native, window, failures: 0, retryAt: 0 };
    }
    // 复用状态栏已有的刷新周期，不给每个会话额外挂定时器。
    if (Date.now() >= ledger.compactCheck.retryAt) return remixReadCompact(state, ledger, ledger.compactCheck);
  }

  async function remixReadCompact(state, ledger, check) {
    const id = state.threadId;
    ledger.compactPending = true;
    let confirmed = false;
    try {
      const rows = await codexPlusUsageHost.compactUsage(id);
      if (!state.running || state.tokenUsage.get(id) !== ledger) return;
      // 只保留当前图表和本次读数，短暂的空结果或估算不能覆盖已核对的日志。
      const current = remixCompactKey(check.at, check.native, check.window);
      const keys = new Set(ledger.contextHistory.map(c => remixCompactKey(c.at,c.contextTokens,c.contextWindow)));
      keys.add(current);
      const readings = new Map();
      for (const key of keys) {
        const old = ledger.compactReadings?.get(key);
        if (old) readings.set(key,old);
      }
      for (const row of rows) {
        const key = remixCompactKey(row.at,row.native,row.window);
        if (!keys.has(key) || !Number.isSafeInteger(row.total) || row.total < 0) continue;
        // 同一批读数供面板和曲线一起使用，避免宿主复用对象时只刷新其中一个。
        if (!readings.get(key)?.actual || row.actual) readings.set(key,{...row});
      }
      ledger.compactReadings = readings;
      ledger.compactRow = readings.get(current);
      confirmed = !!ledger.compactRow && ledger.compactRow.actual !== false;
    } catch (error) {
      if (!state.running || state.tokenUsage.get(id) !== ledger) return;
      codexPlusUsageDiagnoseOnce("compact_usage_read_failed",error?.name,{errorName:error?.name});
    } finally {
      ledger.compactPending = false;
    }
    const delay = confirmed ? undefined : compactRetryDelays[check.failures++];
    check.retryAt = delay == null ? Infinity : Date.now() + delay;
    ledger.version++;
    if (state.running && state.threadId === id) codexPlusUsageRender(codexPlusUsageSnapshot(state.cache.get(id)));
  }
