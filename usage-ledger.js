  /** 正常历史缓存 5 分钟；读取失败时逐步延长重试间隔，避免每次 DOM 扫描都重读。 */
  const codexPlusUsageTurnUsageCacheMs = 300000;
  const historyRetryDelays = [10000, 30000, 60000, codexPlusUsageTurnUsageCacheMs];

  /**
   * 只取真实 turn_id 对应的最近一轮。total_token_usage 是会话累计，不会在换轮时
   * 清零；旧记录或尾部截断缺少轮边界时只用最后一次调用，避免把前几轮混进来。
   */
  function codexPlusUsageLatestTurn(events) {
    if (!Array.isArray(events) || !events.length) return [];
    let start = events.length - 1;
    const turnId = events[start].turn_id;
    if (typeof turnId === "string" && turnId) {
      while (start > 0 && events[start - 1].turn_id === turnId) start -= 1;
    }
    return events.slice(start);
  }

  // 历史与实时查询可能乱序完成。旧响应不能覆盖更新的角标，相同数据也不触发重绘。
  function updateTurnBadge(byTurn, turnId, usage, observedAt) {
    if (!usage || usage.total <= 0) return false;
    const previous = byTurn.get(turnId);
    if (Number.isFinite(previous?.observedAt) &&
        (!Number.isFinite(observedAt) || observedAt < previous.observedAt)) return false;
    if (previous && Object.is(previous.observedAt, observedAt) &&
        previous.usage.total === usage.total && previous.usage.input === usage.input &&
        previous.usage.cached === usage.cached && previous.usage.output === usage.output &&
        previous.usage.reasoning === usage.reasoning && previous.usage.contextLimit === usage.contextLimit) return false;
    byTurn.set(turnId, { usage, observedAt });
    return true;
  }

  /**
   * `/thread-usage-history` 会保留同一轮里的每次模型调用。消息角标只使用该 turn 的
   * 最后一条 usage，不能把工具步骤累加成整轮总量。turn_id 缺失的旧记录直接忽略。
   */
  function codexPlusUsageFinalTurnUsage(history) {
    const result = new Map();
    if (!Array.isArray(history)) return result;
    for (const entry of history) {
      const turnId = String(entry?.turn_id || "").trim();
      if (turnId) updateTurnBadge(result, turnId, codexPlusUsageMessageUsage(entry.usage), Date.parse(entry.observed_at));
    }
    return result;
  }

  /** 从既有的轻量尾部事件提取每轮最后一次模型调用，供新消息角标增量更新。 */
  function mergeLiveBadges(byTurn, events) {
    let changed = false;
    for (const event of events) {
      const turnId = String(event?.turn_id || "").trim();
      if (!turnId) continue;
      const usage = codexPlusUsageMessageUsage({
        inputTokens: event?.input_tokens,
        cachedTokens: event?.cached_input_tokens,
        outputTokens: event?.output_tokens,
        reasoningTokens: event?.reasoning_output_tokens,
        totalTokens: event?.total_tokens,
        contextLimit: event?.context_window,
      });
      if (updateTurnBadge(byTurn, turnId, usage, Date.parse(event.t))) changed = true;
    }
    return changed;
  }

  function codexPlusUsageMessageUsage(value) {
    if (!value || typeof value !== "object") return null;
    const input = Math.max(0, Number(value.inputTokens) || 0);
    const cached = Math.max(0, Number(value.cachedTokens) || 0);
    const output = Math.max(0, Number(value.outputTokens) || 0);
    const reasoning = Math.max(0, Number(value.reasoningTokens) || 0);
    const reportedTotal = Math.max(0, Number(value.totalTokens) || 0);
    const total = reportedTotal || input + output;
    if (total <= 0 && input <= 0 && cached <= 0 && output <= 0) return null;
    return {
      total,
      input,
      cached,
      output,
      reasoning,
      contextLimit: Math.max(0, Number(value.contextLimit) || 0),
    };
  }

  function codexPlusUsageTurnTokens(events) {
    const usage = { input: 0, cached: 0, output: 0 };
    for (const event of codexPlusUsageLatestTurn(events)) {
      const record = codexPlusUsageTokenRecord(event);
      if (!record) continue;
      usage.input += record.input;
      if (record.unknownCache) usage.unknownCache = true;
      usage.cached += record.cached;
      usage.output += record.output;
    }
    usage.uncached = Math.max(0, usage.input - usage.cached);
    usage.total = usage.input + usage.output;
    return usage;
  }

  function codexPlusUsageTokenRecord(event) {
    if (!event || !Number.isFinite(Number(event.input_tokens)) || !Number.isFinite(Number(event.output_tokens))) return null;
    const input = Math.max(0, Number(event.input_tokens));
    const raw = event.cached_input_tokens;
    const known = event.cached_known !== false && event.cached_input_tokens_known !== false && raw != null && Number.isFinite(Number(raw)) && raw >= 0 && raw <= input;
    const cached = known ? Number(raw) : 0;
    const output = Math.max(0, Number(event.output_tokens));
    return { input, cached, output, uncached: known ? input - cached : 0, total: input + output, ...(!known && input > 0 ? {unknownCache:true} : {}) };
  }

  function codexPlusUsageTokenKey(event) {
    // 缓存和轮次可能稍后才补齐，不参与身份判断。零输出请求不会推进累计输出。
    if (event.cumulative_total != null) return `total:${event.cumulative_total}|${event.input_tokens}|${event.output_tokens}`;
    if (event.turn_output_tokens > 0 && event.output_tokens > 0) return `output:${event.turn_output_tokens}|${event.output_tokens}`;
    return `time:${event.t}|${event.input_tokens}|${event.output_tokens}`;
  }

  function remixAddUsage(target, usage) {
    if (usage.unknownCache) {
      target.unknownCache = (target.unknownCache || 0) + 1;
    }
    for (const name of ["input", "cached", "output", "uncached", "total"]) {
      target[name] = (target[name] || 0) + usage[name];
    }
  }

  function remixAssignTurn(ledger, call, id) {
    // 缺轮次时每笔独立，拿到轮次边界后再合并；会话累计不受归属变化影响。
    if (call.turnId) {
      if (!id || !ledger.unassigned.delete(call)) return;
      ledger.byTurn.delete(call.turnId);
      ledger.reindex = true;
      const event = ledger.pending.get(call.key);
      if (event) ledger.pending.set(call.key, {...event, turn_id:id});
      ledger.version++;
    }
    call.turnId = id || `unknown:${call.key}`;
    if (!id) ledger.unassigned.add(call);
    const turn = ledger.byTurn.get(call.turnId) || (id ? {} : {partial:true, unassigned:true});
    remixAddUsage(turn, call);
    ledger.byTurn.set(call.turnId, turn);
  }

  function remixFillCache(ledger, call, cached, gateway = false) {
    // 网关可以补空缺，但正式记录优先，已确认的 0 也不是缺失。
    if (!call.unknownCache && !call.gatewayCache) return;
    if (!call.unknownCache && cached === call.cached && gateway === call.gatewayCache) return;
    const uncached = call.input - cached;
    for (const target of [ledger.byTurn.get(call.turnId), ledger.session]) {
      // 经过会话累计值核对的记录已经包含缓存，不再加一次。
      if (target === ledger.session && call.verified) continue;
      target.cached += cached - call.cached;
      target.uncached += uncached - call.uncached;
      if (call.unknownCache && --target.unknownCache === 0) delete target.unknownCache;
    }
    Object.assign(call, {cached, uncached, gatewayCache:gateway});
    delete call.unknownCache;
    const event = ledger.pending.get(call.key);
    if (event && !gateway) ledger.pending.set(call.key, {...event, cached_input_tokens:cached, cached_known:true, cached_input_tokens_known:true});
    ledger.version += 1;
  }

  function remixIndexCall(ledger, call) {
    if (ledger.latestTurn !== call.turnId) {
      ledger.beforeTurn = ledger.latestAt ?? -Infinity;
      ledger.calls = [];
      ledger.timing = null;
      ledger.timingTotals = null;
    }
    call.beforeTurn = ledger.beforeTurn;
    ledger.calls.push(call);
    ledger.recent.push(call);
    if (ledger.recent.length > 30) ledger.recent.shift();
    ledger.contextHistory.push(call);
    if (ledger.contextHistory.length > remixContextHistoryLimit) ledger.contextHistory.shift();
    ledger.latest = call;
    ledger.latestTurn = call.turnId;
    ledger.latestAt = call.at;
  }

  function remixReindexCalls(ledger) {
    if (!ledger.reindex) return;
    ledger.reindex = false;
    ledger.recent = [];
    ledger.contextHistory = [];
    ledger.latestTurn = "";
    ledger.latestAt = undefined;
    for (const call of [...ledger.records.values()].sort((a,b) => a.at - b.at)) remixIndexCall(ledger, call);
  }

  function remixTurnAt(clock, at) {
    return clock?.started != null && at >= clock.started && (!clock.ended || at <= clock.at) ? clock.id : "";
  }

  function remixContextSample(event, at) {
    const tokens = Number(event.total_tokens), size = Number(event.context_window);
    if (!Number.isFinite(at) || event.total_tokens == null || !Number.isSafeInteger(tokens) || tokens < 0
      || !Number.isSafeInteger(size) || size <= 0) return null;
    return {at, contextTokens:tokens, contextWindow:size};
  }

  function remixLatestContext(ledger, events) {
    // 历史查询、尾读和轮次完成通知可能乱序到达。用量可以因压缩而下降，只比较时间。
    let latest = ledger?.contextHistory.findLast(call => call.contextWindow > 0);
    for (const event of events) {
      const at = Date.parse(event.t);
      if (!latest || at > latest.at) latest = remixContextSample(event, at) ?? latest;
    }
    return latest;
  }

  function codexPlusUsageAddTokenRecord(ledger, event, clock) {
    const usage = codexPlusUsageTokenRecord(event);
    const at = Date.parse(event.t);
    if (!usage?.total || !Number.isFinite(at)) return;
    const key = codexPlusUsageTokenKey(event);
    const turn = String(event.turn_id || "").trim() || remixTurnAt(clock, at);
    let existing = ledger.records.get(key);
    // 历史和尾读的累计字段不同。只认时间、输入、输出均相同的交集，不吞掉同毫秒的另一笔。
    if (!existing && event.cumulative_total == null && at <= ledger.through) {
      existing = ledger.historyTail.find(c => c.at === at && c.input === usage.input && c.output === usage.output
        && (!turn || c.turnId === turn || ledger.unassigned.has(c)) && (!c.liveKey || c.liveKey === key));
      if (existing) existing.liveKey = key;
      else if (at < ledger.through) return;
    }
    if (existing) {
      if (existing.input !== usage.input || existing.output !== usage.output) return;
      remixAssignTurn(ledger, existing, turn);
      if (!usage.unknownCache) remixFillCache(ledger, existing, usage.cached);
      if (!existing.contextWindow && existing.at === at) {
        const context = remixContextSample(event, at);
        if (context) {
          Object.assign(existing, context);
          ledger.version++;
        }
      }
      return;
    }
    const call = {key, at, ...usage, ...remixContextSample(event, at)};
    ledger.records.set(key, call);
    if (!ledger.first || at < ledger.first.at) ledger.first = call;
    remixAssignTurn(ledger, call, turn);
    remixAddUsage(ledger.session, call);
    if (event.cumulative_total == null) ledger.pending.set(key, turn ? {...event, turn_id:turn} : event);
    if (at < ledger.latestAt) ledger.reindex = true;
    else remixIndexCall(ledger, call);
    ledger.version++;
  }

  // 分段记录缺少旧段的逐笔明细，但当前会话的 token/usage 仍保留跨段累计值。
  function remixSessionEventTotal(events, last) {
    const at = Date.parse(last?.observed_at);
    if (!Number.isFinite(at) || !Array.isArray(events)) return null;
    // 两次查询之间可能又发出了请求，只取与历史末条对应的快照。
    const total = events.findLast(event => event?.type === "token/usage" && Date.parse(event.time) === at
      && event.data?.total?.total_tokens === last.usage.contextUsed)?.data.total;
    if (!total) return null;
    return {
      inputTokens: total.input_tokens, outputTokens: total.output_tokens, totalTokens: total.total_tokens,
      cachedInputTokens: total.cached_input_tokens,
      cachedKnown: total.cached_input_tokens_known !== false && total.cached_known !== false,
    };
  }

  async function remixSessionCursor(id, ledger, rows, attempt = 0) {
    const current = () => codexPlusUsageState.running && codexPlusUsageState.tokenUsage.get(id) === ledger;
    if (attempt === 0) {
      // 某些分段会话的 sessionQuery 会失败，后台仍可从当前记录读取相同的累计事件。
      for (const source of ["usageEvents", "rolloutUsageEvents"]) {
        if (!codexPlusUsageHost[source]) continue;
        let events;
        try {
          events = await codexPlusUsageHost[source](id);
        } catch (error) {
          codexPlusUsageDiagnoseOnce("usage_session_events_failed", source, { source, errorName: error?.name });
        }
        if (!current()) return;
        if (remixApplySessionCursor(id, ledger, rows, remixSessionEventTotal(events, rows.at(-1)))) return;
      }
    }

    let history;
    try {
      history = await codexPlusUsageHost.call("/usage/history", {
        sessionId:id, period:"all", tokenSnapshot:true, includeSessionCursors:true,
        includeSessionMetadata:false, includeActivity:false, includeFingerprints:false,
      });
    } catch (e) {
      codexPlusUsageDiagnoseOnce("usage_cursor_failed",e.name,{errorName:e.name});
    }
    if (!current() || history?.enabled === false) return;
    // 索引初次扫描可能只返回 processing。只重查索引，不重新读取整份会话。
    const count = history?.sessionCursors?.find(c => c.sessionId === id)?.total;
    if (!remixApplySessionCursor(id, ledger, rows, count) &&
        (!history || history.scan?.processing || history.status === "unavailable")) {
      const delay = [1500, 5000, 15000][attempt];
      if (delay) codexPlusUsageHost.setTimeout(() => {
        if (current() && codexPlusUsageState.threadId === id) {
          void remixSessionCursor(id, ledger, rows, attempt + 1);
        }
      }, delay);
    }
  }

  function remixApplySessionCursor(id, ledger, rows, count) {
    if (!count?.cachedKnown || ![count.inputTokens, count.outputTokens, count.cachedInputTokens, count.totalTokens]
      .every(n => Number.isSafeInteger(n) && n >= 0)
      || !count.totalTokens || count.totalTokens > ledger.session.total
      || count.inputTokens + count.outputTokens !== count.totalTokens
      || count.cachedInputTokens > count.inputTokens) return;
    const totals = {input:count.inputTokens,cached:count.cachedInputTokens,output:count.outputTokens};
    let through = count.totalTokens;
    if (through !== ledger.session.total) {
      // 游标也可能恰好位于首条可读记录之前。每一步都要用宿主累计值核对。
      const index = rows.findLastIndex(row => row.usage.contextUsed === through);
      for (const {usage} of rows.slice(index + 1)) {
        if (usage.contextUsed === through) continue;
        if (usage.contextUsed !== through + usage.inputTokens + usage.outputTokens) return;
        through = usage.contextUsed;
        totals.input += usage.inputTokens;
        if (usage.cachedTokensKnown === false || usage.cachedKnown === false || !Number.isFinite(usage.cachedTokens)
          || usage.cachedTokens < 0 || usage.cachedTokens > usage.inputTokens) return;
        totals.cached += usage.cachedTokens;
        totals.output += usage.outputTokens;
      }
      for (const key of ledger.pending.keys()) {
        const delta = ledger.records.get(key);
        if (delta.unknownCache) return;
        totals.input += delta.input;
        totals.cached += delta.cached;
        totals.output += delta.output;
      }
    }
    if (totals.input + totals.output !== ledger.session.total) return;
    for (const call of ledger.records.values()) if (call.unknownCache || call.gatewayCache) call.verified = true;
    delete ledger.session.missingHistory;
    delete ledger.session.unknownCache;
    Object.assign(ledger.session,totals,{uncached:totals.input-totals.cached,partial:false,verified:true});
    ledger.version++;
    if (codexPlusUsageState.threadId === id) codexPlusUsageRender(codexPlusUsageSnapshot(codexPlusUsageState.cache.get(id)));
    return true;
  }

  const remixContextHistoryLimit = 100;

  function remixEmptyLedger(version) {
    return {
      session: { input: 0, cached: 0, output: 0, uncached: 0, total: 0 },
      byTurn: new Map(), records: new Map(), pending: new Map(), unassigned: new Set(),
      recent: [], contextHistory: [], historyTail: [],
      latest: null, latestTurn: "", through: -Infinity, version,
    };
  }

  function remixRememberLedger(threadId, ledger) {
    const ledgers = codexPlusUsageState.tokenUsage;
    ledgers.delete(threadId);
    ledgers.set(threadId, ledger);
    if (ledgers.size > 32) ledgers.delete(ledgers.keys().next().value);
  }

  function codexPlusUsageTokenHistory(threadId, history) {
    const previous = codexPlusUsageState.tokenUsage.get(threadId);
    const ledger = remixEmptyLedger((previous?.version || 0) + 1);
    const clock = threadId === codexPlusUsageState.threadId ? codexPlusUsageState.turnClock : null;
    const ordered = history.filter(row => row?.usage).sort((a, b) => (Date.parse(a.observed_at) || 0) - (Date.parse(b.observed_at) || 0));
    for (const entry of ordered) {
      const usage = entry?.usage;
      if (!usage || !Number.isFinite(Number(usage.inputTokens)) || !Number.isFinite(Number(usage.outputTokens))) continue;
      const at = Date.parse(entry.observed_at);
      if (Number.isFinite(at)) ledger.through = Math.max(ledger.through, at);
      const event = {
        t: entry.observed_at, turn_id: entry.turn_id,
        cumulative_total: usage.contextUsed || entry.observed_at,
        total_tokens: usage.totalTokens, context_window: usage.contextLimit,
        input_tokens: usage.inputTokens, cached_input_tokens: usage.cachedTokens,
        cached_input_tokens_known:usage.cachedTokensKnown, cached_known:usage.cachedKnown,
        output_tokens: usage.outputTokens,
      };
      codexPlusUsageAddTokenRecord(ledger, event, clock);
    }
    remixReindexCalls(ledger);
    const cumulative = Number(ordered.at(-1)?.usage?.contextUsed);
    if (Number.isFinite(cumulative) && cumulative > ledger.session.total) {
      ledger.session.total = cumulative;
      ledger.session.partial = true;
      ledger.session.missingHistory = true;
    }
    // Keep the last reading if the host temporarily returns an empty or older history.
    if (previous?.latest && (!ledger.latest || previous.through > ledger.through
      || (previous.latestAt > ledger.latestAt && previous.latestAt <= ledger.through))) return previous;
    // 交界处的去重不能依赖滚动的 30 点图表。旧轮次已汇总，不长期保留全部逐笔明细。
    ledger.historyTail = ledger.contextHistory.slice();
    if (ledger.records.size > ledger.historyTail.length) {
      const retained = [...ledger.historyTail, ...ledger.calls, ...ledger.unassigned];
      ledger.records = new Map(retained.map(call => [call.key, call]));
    }
    // 历史重建时保留已经核对过的压缩读数，避免滚动日志淘汰后退回估算。
    if (previous?.compactReadings) ledger.compactReadings = previous.compactReadings;
    remixRememberLedger(threadId, ledger);
    // Live reads may complete while the full-history read is still in flight.
    codexPlusUsageTokenLive(threadId, [...(previous?.pending?.values() || [])]);
    if (previous?.calls && ledger.calls) {
      const known = new Map([...previous.calls,...previous.recent].map(c => [c.at,c]));
      for (const call of new Set([...ledger.calls,...ledger.recent])) {
        const old = known.get(call.at);
        if (old?.input === call.input && old.output === call.output) call.timing = old.timing;
      }
    }
    remixTurnTiming(ledger, codexPlusUsageState.cache.get(threadId)?.requests || [], threadId);
    if (ledger.session.partial) void remixSessionCursor(threadId,ledger,ordered);
    return ledger;
  }

  function codexPlusUsageTokenLive(threadId, events) {
    if (!events.length) return;
    let ledger = codexPlusUsageState.tokenUsage.get(threadId);
    if (!ledger) {
      ledger = remixEmptyLedger(0);
      ledger.session.partial = true;
      remixRememberLedger(threadId, ledger);
    }
    const clock = threadId === codexPlusUsageState.threadId ? codexPlusUsageState.turnClock : null;
    for (const event of events) codexPlusUsageAddTokenRecord(ledger, event, clock);
    remixReindexCalls(ledger);
  }

  function remixUsageTime(call) {
    return call.timing?.end ?? call.at;
  }

  function codexPlusUsageScopedTokens(ledger, snapshot, scope) {
    if (scope === "request") {
      let last = ledger?.latest;
      for (const call of ledger?.recent || []) {
        if (!last || remixUsageTime(call) >= remixUsageTime(last)) last = call;
      }
      const pending = snapshot?.recentRequest;
      if (pending && (!last || remixUsageTime(pending) >= remixUsageTime(last))) return pending;
      return last ?? snapshot?.requestTokens;
    }
    if (scope === "session") return snapshot?.sessionTokens ?? ledger?.session;
    const id = snapshot?.currentTurn ? snapshot.speedTurn : ledger?.latestTurn;
    const turn = snapshot?.currentTurn ? snapshot.turnTokens : ledger?.byTurn.get(id) ?? snapshot?.turnTokens;
    // 补齐会话累计值不代表首个可见轮次的明细也完整。
    if (id && id === ledger?.first?.turnId && (ledger.session.partial || ledger.session.verified)) {
      return {...turn, partial:true};
    }
    return turn;
  }

  function codexPlusUsageTurnUsageCurrent(threadId) {
    const bundle = codexPlusUsageState.turnUsage.get(threadId);
    return bundle && Date.now() < bundle.refreshAt ? bundle : null;
  }

  function codexPlusUsageRememberTurnUsage(threadId, bundle) {
    codexPlusUsageState.turnUsage.delete(threadId);
    codexPlusUsageState.turnUsage.set(threadId, bundle);
    if (codexPlusUsageState.turnUsage.size > 32) {
      codexPlusUsageState.turnUsage.delete(codexPlusUsageState.turnUsage.keys().next().value);
    }
  }

  function retryTurnHistory(id) {
    // 请求期间可能已经收到新用量，保留最新一份而非发请求之前的快照。
    const current = codexPlusUsageState.turnUsage.get(id);
    const attempt = Math.min(current?.failures || 0, historyRetryDelays.length - 1);
    codexPlusUsageRememberTurnUsage(id, {
      byTurn: current?.byTurn ?? new Map(),
      refreshAt: Date.now() + historyRetryDelays[attempt],
      failures: attempt + 1,
    });
  }

  /** 用尾部事件补齐或覆盖当前轮，不整读 rollout，也不延长完整历史的缓存期限。 */
  function codexPlusUsageMergeLiveTurnUsage(threadId, events) {
    const id = codexPlusUsageValidThreadId(threadId);
    if (!id) return null;
    codexPlusUsageTokenLive(id, events);
    const current = codexPlusUsageState.turnUsage.get(id);
    const bundle = current ?? { byTurn: new Map() };
    if (!mergeLiveBadges(bundle.byTurn, events)) return current || null;
    codexPlusUsageRememberTurnUsage(id, bundle);
    if (codexPlusUsageState.threadId === id) codexPlusUsageRenderTurnUsage(id);
    return bundle;
  }

  /** 轮次完成时只补一次轻量尾部；秒级轮询本身也会增量更新同一份角标缓存。 */
  function codexPlusUsageRefreshLiveTurnUsage(threadId) {
    const id = codexPlusUsageValidThreadId(threadId);
    if (!id || !codexPlusUsageState.running) return Promise.resolve(null);
    const pending = codexPlusUsageState.turnUsageLiveInFlight.get(id);
    if (pending) return pending;
    const task = (async () => {
      try {
        const result = await codexPlusUsageHost.call("/thread-usage-live", { session_id: id });
        if (!codexPlusUsageState.running || result?.status !== "ok" || !Array.isArray(result.events)) {
          return null;
        }
        return codexPlusUsageMergeLiveTurnUsage(id, result.events);
      } catch {
        // 常规轮询会继续补数；完成事件上的尾读失败不单独刷诊断日志。
        return null;
      } finally {
        codexPlusUsageState.turnUsageLiveInFlight.delete(id);
      }
    })();
    codexPlusUsageState.turnUsageLiveInFlight.set(id, task);
    return task;
  }

  /**
   * 完整历史只在进入会话或缓存缺失时取。并发请求按 thread id 去重；
   * 新完成的轮次由 `codexPlusUsageMergeLiveTurnUsage` 从轻量尾部增量补齐。
   */
  function codexPlusUsageRefreshTurnUsage(threadId) {
    const id = codexPlusUsageValidThreadId(threadId);
    if (!id || !codexPlusUsageState.running) return Promise.resolve(null);
    const cached = codexPlusUsageTurnUsageCurrent(id);
    if (cached) return Promise.resolve(cached);
    const pending = codexPlusUsageState.turnUsageInFlight.get(id);
    if (pending) return pending;
    const task = (async () => {
      try {
        const result = await codexPlusUsageHost.call("/thread-usage-history", { session_id: id });
        if (!codexPlusUsageState.running) return null;
        if (result?.status !== "ok" || !Array.isArray(result.history)) {
          const status = orbitDiagnosticStatus(result?.status);
          codexPlusUsageDiagnoseOnce("usage_statusline_turn_usage_unavailable", status, { status });
          retryTurnHistory(id);
          return null;
        }
        const previous = codexPlusUsageState.tokenUsage.get(id);
        const ledger = result.history.length ? codexPlusUsageTokenHistory(id, result.history) : null;
        if (!ledger || ledger === previous || !ledger.session.total) {
          retryTurnHistory(id);
          return null;
        }
        const bundle = {
          byTurn: codexPlusUsageFinalTurnUsage(result.history),
          refreshAt: Date.now() + codexPlusUsageTurnUsageCacheMs,
        };
        mergeLiveBadges(bundle.byTurn, ledger.pending.values());
        codexPlusUsageRememberTurnUsage(id, bundle);
        if (codexPlusUsageState.threadId === id) codexPlusUsageRender(codexPlusUsageSnapshot(codexPlusUsageState.cache.get(id)));
        if (codexPlusUsageState.threadId === id) codexPlusUsageRenderTurnUsage(id);
        return bundle;
      } catch (error) {
        if (codexPlusUsageState.running) {
          codexPlusUsageDiagnoseOnce("usage_statusline_turn_usage_failed", "history", { errorName: error?.name });
          retryTurnHistory(id);
        }
        return null;
      } finally {
        codexPlusUsageState.turnUsageInFlight.delete(id);
      }
    })();
    codexPlusUsageState.turnUsageInFlight.set(id, task);
    return task;
  }
