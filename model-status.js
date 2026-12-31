function remixModelMatches(model, candidate) {
  return model && candidate && (model === candidate || ((!model.includes("/") || !candidate.includes("/"))
    && candidate.split("/").at(-1) === model.split("/").at(-1)));
}

const orbitRequestLimit = 10;
const orbitRequestHoldMs = 3000;

function orbitRequestStep(ms) {
  return Math.round(ms / 100) < 100 ? 100 : 1000;
}

function orbitRequestTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "--";
  if (orbitRequestStep(ms) === 100) return (Math.round(ms / 100) / 10).toFixed(1) + "s";
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2,"0")}s`;
}

function orbitLatencyBand(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  return ms < 10000 ? "fast" : ms < 20000 ? "slow" : "late";
}

// 活动只属于当前轮次。换轮、结束或切换会话时随 turnClock 一起丢弃。
function orbitRecordActivity(threadId, turnId, phase, id, started, at) {
  const state = codexPlusUsageState;
  const clock = state.turnClock;
  if (!state.running || (!state.showRequest && phase !== "compacting") || !clock || clock.ended ||
      codexPlusUsageValidThreadId(threadId) !== state.threadId ||
      (turnId && turnId !== clock.id) || (at != null && (!Number.isFinite(at) || at < clock.started)) ||
      (!turnId && at == null)) return;

  if (phase === "compacting" && !started && !id) {
    // session/compacted 只表示完成，不能倒推出压缩何时开始。
    if (!clock.compaction || at < clock.compaction.at) return;
    id = clock.compaction.id;
  }
  if (typeof id !== "string" || !id.trim()) return;
  const finished = clock.finishedItems ??= new Set();
  if (finished.has(id)) return;
  if (!started) finished.add(id);
  if (phase === "compacting") {
    if (started) clock.compaction ??= {id, at};
    else if (clock.compaction?.id === id) {
      const start = clock.compaction.at;
      clock.compaction = null;
      orbitRememberCompactions(state.threadId,[{start,end:at}]);
    }
  } else {
    const tools = clock.tools ??= new Set();
    // 并行工具从第一个开始连续计时，直到最后一个返回。
    if (started) {
      if (!tools.size || (tools.has(id) && clock.toolStart == null)) clock.toolStart = at;
      tools.add(id);
    } else {
      tools.delete(id);
    }
  }
  codexPlusUsageRenderRelay();
}

function orbitRecordItem(params, started) {
  const item = params?.item;
  const compact = item?.type === "contextCompaction";
  if (!compact && !["commandExecution", "mcpToolCall", "dynamicToolCall", "fileChange", "webSearch"].includes(item?.type)) return;
  // 进入会话时压缩可能已开始；完整的完成通知本身就能提供两个边界。
  const state = codexPlusUsageState;
  if (compact && !started && state.running && state.threadId && codexPlusUsageValidThreadId(params.threadId) === state.threadId) {
    orbitRememberCompactions(state.threadId,[{start:item.startedAtMs,end:item.completedAtMs}]);
  }
  // 原生通知不一定有阶段时间戳，不能把收到通知的时间当成开始时间。
  const at = started ? item.startedAtMs : item.completedAtMs;
  orbitRecordActivity(params.threadId, params.turnId, compact ? "compacting" : "tool",
    item.id, started, Number.isFinite(at) ? at : null);
}

// 错误原文可能包含模型、账号和 URL。只展示可识别的原因，不回显上游文本。
function orbitRequestReason(request) {
  const attempt = request.attemptDetails?.at(-1);
  const reason = [attempt?.code, attempt?.message, request.retryReasons?.at(-1), request.error].join(" ");
  const code = request.statusCode;
  if (code === 429 || /429|rate.limit|限流/i.test(reason)) return "请求限流";
  if (code === 408 || code === 504 || /time.?out|timed out|超时/i.test(reason)) return "请求超时";
  if (code === 401 || code === 403 || /unauthorized|forbidden|鉴权/i.test(reason)) return "鉴权失败";
  if (code === 499 || /cancelled|canceled|取消/i.test(reason)) return "已取消";
  if (code >= 500 || /overloaded|unavailable|服务不可用/i.test(reason)) return "服务不可用";
  if (/connect|network|网络/i.test(reason)) return "网络异常";
  return code >= 400 && code < 600 ? `HTTP ${code}` : "";
}

function orbitRequestRow(timing, output, request) {
  const ms = Number.isFinite(timing.ms) && timing.ms >= 0 ? timing.ms : null;
  const first = ms != null && Number.isFinite(timing.first) && timing.first >= 0 && timing.first <= ms ? timing.first : null;
  const failed = request?.success === false || request?.state === "failed";
  const retries = Number(request?.autoRetries) || 0;
  const reason = failed || retries ? orbitRequestReason(request) : "";
  return {
    id:timing.id, at:timing.end, ms, first, failed, retries, compaction:!!timing.compaction,
    reason:reason || (failed ? "请求失败" : ""),
    tps:failed || retries || first == null ? null : remixRequestSpeed(output, timing),
  };
}

function orbitRequestHistory(requests, ledger) {
  // 日志可能同时含进行中记录，或早于实时接口报告完成。同一 ID 只认一次完成记录。
  const rows = new Map();
  for (const request of requests) {
    if (!request.id || rows.has(request.id) || request.state === "running" ||
        !Number.isFinite(request.timestampMs) || request.timestampMs <= 0) continue;
    rows.set(request.id, orbitRequestRow(remixRequestTiming(request), request.usage?.outputTokens, request));
    if (rows.size === orbitRequestLimit) break;
  }
  // 全局日志只返回最近 100 条。其他会话挤掉的记录，可从本会话已核对的计时补齐。
  for (const call of ledger?.recent || []) {
    const timing = call.timing;
    if (timing?.id && Number.isFinite(timing.end) && timing.end > 0 && !rows.has(timing.id)) {
      rows.set(timing.id, orbitRequestRow(timing, call.output));
    }
  }
  const history = [...rows.values()].sort((a,b) => b.at - a.at).slice(0, orbitRequestLimit);
  const samples = history.map(row => row.first).filter(Number.isFinite).sort((a,b) => a-b);
  const mid = Math.floor(samples.length / 2);
  const median = !samples.length ? null : samples.length % 2 ? samples[mid] : (samples[mid-1] + samples[mid]) / 2;
  return {history, median, measured:samples.length};
}

function createCodexPlusUsageModelStatus(ctx) {
  const labels = {
    idle: "空闲", requesting: "请求中", waiting: "请求中",
    generating: "生成中", cancelling: "取消中", unavailable: "状态不可用",
    loading: "正在同步", processing: "处理中", tool: "工具执行中", compacting: "上下文压缩中",
  };
  let active = true;
  let thread = "";
  let model = "";
  let providerHint = "";
  let catalogModel = "";
  let catalogProvider = "";
  let gatewayProviders = new Map();
  let catalogGroups = new Map();
  let catalogModels = new Map();
  let requests = [];
  let compactRequestId;
  let readings;
  let status = "loading";
  let inFlight = false;
  let checkingTurn = "";
  let nextTurnCheck = 0;
  const billingByProvider = new Map();
  const billingNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });

  function billingFor(providerId, expanded) {
    if (!providerId) return null;
    const now = Date.now();
    const entry = billingByProvider.get(providerId);
    if (expanded && ctx.backend?.call && !entry?.pending && (!entry || now >= entry.expires)) {
      const next = { pending: true, value: entry?.value };
      billingByProvider.delete(providerId);
      billingByProvider.set(providerId, next);
      if (billingByProvider.size > 32) billingByProvider.delete(billingByProvider.keys().next().value);
      void Promise.resolve().then(() => active ? ctx.backend.call("billing", { id: providerId }) : null)
        .then((value) => {
          if (!Number.isFinite(value?.ratio) && !Number.isFinite(value?.balance?.amount)) return;
          next.value = {
            multiplier: Number.isFinite(value.ratio) ? `${billingNumber.format(value.ratio)}\u00d7` : "--",
            balance: Number.isFinite(value.balance?.amount)
              ? `${billingNumber.format(value.balance.amount)} ${value.balance.unit}` : "--",
          };
        })
        .catch((e) => codexPlusUsageDiagnoseOnce("usage_billing_failed", e.name, { errorName: e.name }))
        .finally(() => {
          next.pending = false;
          next.expires = Date.now() + (next.value ? 60_000 : 15_000);
        });
    }
    return entry?.value;
  }

  const normalizeThread = (value) => String(value || "").replace(/^local:/, "").trim();
  const text = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const sameThread = (item) => thread && normalizeThread(item?.threadId) === thread;
  const localService = (value) => /^Codex\+\+\s*本地服务$/i.test(text(value));

  // 每个目录只保留一个在途查询。空响应和失败也要冷却，避免跟着状态栏每秒重试。
  function metadataLoader(route, timeout, interval, diagnostic, apply) {
    let nextAt = 0;
    return async () => {
      if (!active || Date.now() < nextAt) return;
      nextAt = Infinity;
      try {
        const data = await ctx.call(route, {}, { timeout });
        if (active) apply(data);
      } catch (error) {
        if (active) codexPlusUsageDiagnoseOnce(diagnostic, error?.name, { errorName: error?.name });
      } finally {
        nextAt = Date.now() + interval;
      }
    };
  }

  const loadCatalog = metadataLoader("/model-catalog/public", 2500, 15000, "usage_catalog_failed",
    catalog => {
      if (!Array.isArray(catalog?.models)) return;
      const metadata = catalog.modelMetadata || {};
      const models = catalog.models.map((id) => {
        const entry = metadata[id] || {};
        return { id: text(id), providerId: text(entry.codex_plus_group_id),
          providerName: text(entry.codex_plus_group || entry.codex_plus_group_name) };
      }).filter(({ id }) => id);
      catalogModels = new Map(models.map((model) => [model.id, model]));
      catalogGroups = new Map(models.filter(({ providerId }) => providerId)
        .map(({ providerId, providerName }) => [providerId, providerName]));
      catalogModel = text(catalog.model || catalog.default_model);
      catalogProvider = text(catalog.provider_name || catalog.model_provider);
    });

  const loadProviders = metadataLoader("/provider-prices/public", 2000, 30000, "usage_providers_failed",
    prices => {
      const providers = prices?.providers || prices?.pool;
      if (!Array.isArray(providers)) return;
      gatewayProviders = new Map(providers.map(({ id, name }) => [text(id), text(name)]).filter(([id]) => id));
    });

  function providerFromLog(item) {
    if (!item) return { id: "", name: "" };
    const direct = text(item.relayId || item.providerId);
    return {
      id: direct,
      name: text(item.providerName || item.relayName || item.provider),
    };
  }

  function providerFor(modelId, item) {
    const fullModel = text(modelId);
    const slash = fullModel.indexOf("/");
    const prefix = slash > 0 ? fullModel.slice(0, slash) : "";
    const meta = catalogModels.get(fullModel);
    const logged = providerFromLog(item);
    const requestName = text(item?.relayName);
    const validRequestName = requestName && !localService(requestName) ? requestName : "";
    const selected = text(model);
    const nameHint = validRequestName || (localService(logged.name) ? "" : logged.name) || (fullModel === selected ? providerHint : "");
    const matches = nameHint ? [...gatewayProviders].filter(([, name]) => name === nameHint) : [];
    const routedId = logged.id || (matches.length === 1 ? matches[0][0] : "");
    const id = routedId || (validRequestName ? "" : meta?.providerId || prefix);
    const mapped = catalogGroups.get(id) || gatewayProviders.get(id);
    const name = validRequestName || mapped || meta?.providerName || nameHint;
    return { id, name: localService(name) ? "" : text(name), prefix };
  }

  function selectedRequest(rows) {
    // 同会话可能并发后台请求。优先完整模型名；一侧不带供应商时才按短名匹配。
    return rows.find(r => r.model === model)
      || rows.find(r => remixModelMatches(model, r.model));
  }

  function describe(expanded, billingOpen) {
    const recent = codexPlusUsageState.cache.get(thread)?.requests;
    const ledger = codexPlusUsageState.tokenUsage.get(thread);
    if (!readings || readings.source !== recent || readings.ledger !== ledger || readings.version !== ledger?.version) {
      readings = {source:recent, ledger, version:ledger?.version, ...orbitRequestHistory(recent || [], ledger)};
    }
    const {history, median, measured} = readings;
    const clock = codexPlusUsageState.turnClock;
    // 完成通知可能比下一次网关轮询先到，已结束的压缩不能闪回「请求中」。
    const running = requests.filter(r => !r.id || ((clock?.compaction || r.id !== compactRequestId) &&
      !history.some(row => row.id === r.id)));
    const request = selectedRequest(running) || running[0];
    const now = Date.now();
    const working = clock && !clock.ended && Number.isFinite(clock.started) && clock.started <= now &&
      !(ledger?.latestTurn && ledger.latestTurn !== clock.id && ledger.latestAt > clock.at);
    let timerStart, timerMs;
    let phase = status, label = labels[status], detail = "", error = "", live = null, band = "";
    if (request) {
      const compact = working && orbitCompactionRequest(running,clock.compaction?.at) === request;
      timerStart = request.startedAtMs;
      const elapsed = Number.isFinite(timerStart) && timerStart > 0 ? Math.max(0, now - timerStart) : null;
      const retries = Number(request.autoRetries) || 0;
      phase = compact ? "compacting" : request.phase || "requesting";
      // autoRetries 是累计次数，不代表网关还在等待重试。
      label = phase === "retrying" ? (retries > 0 ? `重试中 ×${retries}` : "重试中")
        : phase === "waiting" && request.attempts === 0 ? "等待调度" : labels[phase] || "请求中";
      const first = !compact && Number.isFinite(request.firstTokenMs) && request.firstTokenMs >= 0
        ? request.firstTokenMs : null;
      const ms = elapsed == null ? null : Math.max(first ?? 0, elapsed);
      timerMs = ms;
      if (ms == null && working) {
        timerStart = clock.started;
        timerMs = now - timerStart;
      }
      const waiting = phase === "waiting" || phase === "requesting" || phase === "retrying";
      detail = [first == null ? "" : `首字 ${orbitRequestTime(first)}`,
        timerMs == null ? "" : `${ms == null ? "本轮" : compact ? "已用" : "总"} ${orbitRequestTime(timerMs)}`,
        running.length > 1 ? `+${running.length-1}` : ""].filter(Boolean).join(" · ");
      if (phase === "retrying" || retries || request.attemptDetails?.length || request.retryReasons?.length) {
        const reason = orbitRequestReason(request);
        if (reason) error = `上次：${reason}`;
      }
      // 圆点只表示首字等待时间。重试不重置计时，收到首字后不再跟着总耗时变化。
      band = orbitLatencyBand(first ?? (waiting ? ms : null));
      live = {label, first, ms, tps:null, retries, reason:error};
    } else if (working) {
      phase = clock.compaction ? "compacting" : clock.tools?.size ? "tool" : "processing";
      label = labels[phase];
      const at = clock.compaction ? clock.compaction.at : clock.tools?.size ? clock.toolStart : null;
      const timed = Number.isFinite(at) && at <= now;
      timerStart = timed ? at : clock.started;
      timerMs = now - timerStart;
      detail = `${timed ? "已用" : "本轮"} ${orbitRequestTime(timerMs)}`;
    } else if (phase === "idle" && checkingTurn && checkingTurn === thread) {
      phase = "loading";
      label = labels[phase];
    } else if (phase === "idle") {
      const last = history[0];
      if (last && now >= last.at && now - last.at < orbitRequestHoldMs) {
        phase = last.failed ? "failed" : "done";
        label = last.failed ? last.reason : last.compaction ? "上下文压缩" : last.first == null ? "已完成" : `首字 ${orbitRequestTime(last.first)}`;
        detail = `总 ${orbitRequestTime(last.ms)}`;
        band = orbitLatencyBand(last.first);
      } else if (median != null) {
        label = "中位首字";
        detail = orbitRequestTime(median);
        band = orbitLatencyBand(median);
      }
    }
    const summary = {phase, label, detail, band, error, median, measured, count:history.length,
      parallel:running.length > 1 ? `同会话另有 ${running.length-1} 个请求` : ""};
    if (timerMs != null) {
      // 所有阶段按真实起点走秒，只有模型请求才更新面板首行。
      const step = orbitRequestStep(timerMs);
      summary.nextTickAt = timerStart + (Math.round(timerMs / step) + 0.5) * step;
      if (live?.ms != null) summary.liveMs = live.ms;
    }
    if (!expanded) return summary;
    const full = text(request?.model || model);
    const previous = recent?.find(entry => entry.state !== "running" && entry.model === full);
    const routed = providerFor(full, request || previous);
    return {
      ...summary, rows:live ? [live, ...history.slice(0,orbitRequestLimit-1)] : history,
      provider: routed.name || routed.prefix || (full === catalogModel ? catalogProvider : ""),
      ...billingOpen && billingFor(routed.id, !document.hidden),
    };
  }

  function readSelection() {
    const currentThread = normalizeThread(codexPlusUsageState.threadId);
    if (currentThread !== thread) {
      thread = currentThread;
      requests = [];
      compactRequestId = undefined;
      readings = null;
      nextTurnCheck = 0;
      status = thread ? "loading" : "idle";
    }
    const selection = [...document.querySelectorAll("[data-codex-composer-root] [data-model-selection-label]")]
      .find((node) => node.getClientRects().length && !node.closest("[aria-hidden='true']"));
    const selected = codexPlusUsageHost.selection();
    model = (selected?.threadId === thread && selected.model) || text(selection?.dataset.modelSelectionLabel) || catalogModel;
    providerHint = text(selection?.textContent).match(/[\uFF08(]([^\uFF09)]+)[\uFF09)]\s*$/)?.[1] || "";
  }

  function updatePolling(request) {
    let delay = 1000;
    if (codexPlusUsageState.showRequest && request) {
      const phase = request.phase || "requesting";
      if (phase === "generating") delay = 500;
      else if (phase === "waiting" || phase === "requesting" || phase === "retrying") delay = 200;
    }
    if (delay === pollInterval) return;
    stopPolling();
    pollInterval = delay;
    stopPolling = ctx.setInterval(poll, delay);
  }

  async function poll() {
    if (!active || inFlight) return;
    if (document.hidden) {
      updatePolling();
      return;
    }
    inFlight = true;
    readSelection();
    const polledThread = thread;
    try {
      if (!polledThread) { status = "idle"; return; }
      if (codexPlusUsageState.showRequest || !model || model === catalogModel) void loadCatalog();
      if (codexPlusUsageState.showRequest) void loadProviders();
      const live = await ctx.call("/proxy-status", {}, { timeout: 2500 });
      if (!active || normalizeThread(codexPlusUsageState.threadId) !== polledThread) return;
      if (live?.status !== "ok" || !Array.isArray(live.requests)) throw new Error("Invalid proxy status");
      const clock = codexPlusUsageState.turnClock;
      const hadRequest = requests.some(r => !clock?.ended || r.startedAtMs > clock.at);
      requests = live.requests.filter(sameThread).sort((a, b) => b.startedAtMs - a.startedAtMs);
      status = "idle";
      // 会话通知可能滞后或漏发。只在请求空档低频核对轮次边界，不用超时猜测结束。
      if (codexPlusUsageState.showRequest && !requests.length && checkingTurn !== thread &&
          (hadRequest || clock?.ended === false) && Date.now() >= nextTurnCheck) {
        checkingTurn = thread;
        nextTurnCheck = Date.now() + 10000;
        void remixRestoreTurnTime(thread).finally(() => {
          if (!active || checkingTurn !== polledThread) return;
          checkingTurn = "";
          if (thread === polledThread) codexPlusUsageRenderRelay();
        });
      }
    } catch (e) {
      if (active && thread === polledThread) {
        requests = [];
        status = "unavailable";
        codexPlusUsageDiagnoseOnce("usage_proxy_failed", e.name, {errorName:e.name});
      }
    } finally {
      inFlight = false;
      if (active) {
        readSelection();
        const state = codexPlusUsageState;
        const activity = state.turnClock?.compaction;
        if (activity) compactRequestId = orbitCompactionRequest(requests,activity.at)?.id;
        else if (compactRequestId && !requests.some(r => r.id === compactRequestId)) compactRequestId = undefined;
        codexPlusUsageRenderRelay();
        const current = selectedRequest(compactRequestId ? requests.filter(r => r.id !== compactRequestId) : requests);
        updatePolling(current || requests[0]);
        if (thread && (current || state.liveRequest || state.turnClock && !state.turnClock.ended)) {
          state.liveRequest = current ? { ...current, sampledAt: Date.now() } : null;
          remixSampleRequest(state.liveRequest);
          codexPlusUsageRender(codexPlusUsageSnapshot(state.cache.get(thread)));
        }
      }
    }
  }

  let pollInterval = 1000;
  let stopPolling = ctx.setInterval(poll, pollInterval);
  void poll();
  return {
    cached(threadId, expanded = false, billingOpen = false) {
      if (!active || normalizeThread(threadId) !== thread) return null;
      return describe(expanded, billingOpen);
    },
    dispose() {
      active = false;
      stopPolling();
      billingByProvider.clear();
    },
  };
}
