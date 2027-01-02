  /** 请求总耗时和首字后的采样窗口分别校验。 */
  const codexPlusUsageMinTimingWindowMs = 50;
  const remixMinDecodeMs = 250;
  // 网关与会话文件分别记时，同一次请求的网关结束时间可能稍晚于用量事件。
  const remixLogSkewMs = 250;
  /** 单路模型流不可能达到这个量级；超过时按整块回放等异常遥测丢弃。 */
  const codexPlusUsageMaxPlausibleTps = 5000;

  function codexPlusUsagePercent(numerator, denominator) {
    if (!(denominator > 0) || !(numerator >= 0)) return null;
    return Math.min(100, Math.max(0, (numerator / denominator) * 100));
  }

  // 只接受当前会话的最新轮次。查询返回的历史记录只校时，不触发自动压缩。
  function remixRecordTurnTime(threadId, id, type, at, durationMs) {
    const state = codexPlusUsageState;
    if (!state.running || !id || !Number.isFinite(at) || codexPlusUsageValidThreadId(threadId) !== state.threadId) return;
    const prev = state.turnClock;
    const ended = type !== "turn/start";
    const same = prev?.id === id;
    if (prev && (at < prev.at || (same && !ended) || (!same && ended && !prev.ended))) return;
    const ms = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs
      : ended && same && prev.started != null ? at - prev.started : null;
    const started = same ? prev.started : !ended ? at : ms == null ? null : at - ms;
    state.turnClock = { id, started, at, ended, ms };
    const ledger = state.tokenUsage.get(threadId);
    if (ledger?.unassigned.size && started != null) {
      for (const call of ledger.unassigned) {
        if (remixTurnAt(state.turnClock, call.at)) remixAssignTurn(ledger, call, id);
      }
      remixReindexCalls(ledger);
    }
    codexPlusUsageRender(codexPlusUsageSnapshot(state.cache.get(state.threadId)));
    codexPlusUsageRenderRelay();
  }

  async function remixRestoreTurnTime(threadId) {
    if (!threadId) return;
    const state = codexPlusUsageState;
    for (const source of ["turnEvents", "rolloutTurnEvents"]) {
      if (!codexPlusUsageHost[source]) continue;
      let events;
      try {
        events = await codexPlusUsageHost[source](threadId);
      } catch (error) {
        codexPlusUsageDiagnoseOnce("usage_turn_time_failed", source, { source, errorName: error?.name });
      }
      if (!state.running || state.threadId !== threadId) return;
      if (!Array.isArray(events)) continue;
      const boundaries = events.flatMap(event => {
        const { type, time, data } = event || {};
        const id = typeof data?.turn === "string" ? data.turn : data?.turn?.id || data?.turnId || data?.turn_id;
        const at = Date.parse(time);
        if (!id || !Number.isFinite(at) || !["turn/start", "turn/complete", "turn/aborted"].includes(type)) return [];
        return [{ id, type, at, durationMs: data.durationMs }];
      }).sort((a, b) => a.at - b.at);
      for (const { id, type, at, durationMs } of boundaries) {
        remixRecordTurnTime(threadId, id, type, at, durationMs);
      }
      const clock = state.turnClock;
      const ledger = state.tokenUsage.get(threadId);
      if (boundaries.length && clock?.started != null &&
          (clock.id === ledger?.latestTurn || !(ledger?.latestAt > clock.at))) return;
    }
  }

  function remixRenderTurnTime() {
    const { parts, turnClock: clock, threadId, tokenUsage } = codexPlusUsageState;
    if (!parts) return;
    const ledger = tokenUsage.get(threadId);
    if (codexPlusUsageState.speedScope === "live") return;
    const stale = clock && ledger?.latestTurn !== clock.id && ledger?.latestAt > clock.at;
    const ms = !clock || stale ? null : clock.ended ? clock.ms : Math.max(0, Date.now() - clock.started);
    const seconds = Math.floor(ms / 1000);
    const duration = parts.speed.popoverRows.duration;
    let label = ms == null ? "--" : seconds < 60 ? `${(ms / 1000).toFixed(1)}s`
      : `${Math.floor(seconds / 60)}m${seconds % 60 ? ` ${seconds % 60}s` : ""}`;
    // 同轮消息在虚拟列表中时沿用原生格式，包括取整和小时单位。
    if (clock && !stale && !parts.speed.popover.hidden) {
      const native = document.querySelector(`[data-content-search-turn-key="${CSS.escape(clock.id)}"] [data-turn-disclosure-button]`);
      const match = native?.textContent.trim().match(/^(?:用时|Worked for)\s*((?:\d+\s*[hms]\s*)+)$/i);
      if (match) label = match[1];
    }
    if (duration.textContent !== label) duration.textContent = label;
  }

  function codexPlusUsageTimingSampleIsPlausible(outputTokens, elapsedMs) {
    if (!(outputTokens > 0) || !Number.isFinite(elapsedMs)
      || elapsedMs < codexPlusUsageMinTimingWindowMs) return false;
    return outputTokens / (elapsedMs / 1000) <= codexPlusUsageMaxPlausibleTps;
  }

  function remixDecodeRate(output, ms, first) {
    const span = ms - first;
    if (!Number.isFinite(ms) || !Number.isFinite(first) || first < 0 || span < remixMinDecodeMs ||
        !codexPlusUsageTimingSampleIsPlausible(output, span)) return null;
    return output * 1000 / span;
  }

  function remixCanMeasureDecode(output, ms, first, baseline) {
    const rate = remixDecodeRate(output, ms, first);
    if (rate == null) return false;
    const span = ms - first;
    // 等首字很久不等于集中下发。历史中位数只判断可信度，不替代本次实测值。
    if (span < ms * .05) return Number.isFinite(baseline) && rate <= 2 * baseline;
    return span >= ms * .2 || rate <= 4 * Math.min(baseline ?? 100, 100);
  }

  function remixRequestTiming(r) {
    return { id:r.id, end:r.timestampMs, ms:r.durationMs, first:r.stream && !r.compaction ? r.firstTokenMs : null,
      compaction:!!r.compaction,
      useCall:r.attempts > 1 || r.autoRetries > 0 || r.useCall };
  }

  function remixRequestSpeed(output,timing) {
    if (!timing || timing.compaction || timing.useCall) return null;
    const {ms,first} = timing;
    // 日志和缓存中的 false 表示已通过历史校验；没有判断结果时按无历史处理。
    if (timing.useCall == null && !remixCanMeasureDecode(output,ms,first)) return null;
    return remixDecodeRate(output,ms,first);
  }

  function remixBaseline(requests,request,start=0) {
    if (!request.model) return null;
    const before = request.timestampMs ?? request.startedAtMs;
    const seen = new Set([request.id]);
    const rates = [];
    for (let i=start;i<requests.length;i++) {
      const r = requests[i];
      if (!r.id || r.compaction || seen.has(r.id) || r.model !== request.model || !(r.timestampMs > 0 && r.timestampMs < before) ||
          !r.success || r.state === "running" || r.state === "failed" || !r.stream || r.attempts > 1 || r.autoRetries > 0) continue;
      // 不传历史基准，避免短窗口的例外样本反过来放宽后续判断。
      const output = r.usage?.outputTokens;
      if (!remixCanMeasureDecode(output,r.durationMs,r.firstTokenMs)) continue;
      seen.add(r.id);
      rates.push(remixDecodeRate(output,r.durationMs,r.firstTokenMs));
      if (rates.length === 9) break;
    }
    if (rates.length < 3) return null;
    rates.sort((a,b)=>a-b);
    const mid = Math.floor(rates.length / 2);
    return rates.length % 2 ? rates[mid] : (rates[mid-1] + rates[mid]) / 2;
  }

  // 只持久化与会话用量核对过的计时。恢复时按时间和输入、输出再次校验。
  function remixSaveTimings(storage,threadId,ledger) {
    const rows = ledger.recent.filter(c=>c.timing).map(({at,input,output,timing:t})=>
      [at,input,output,t.id,t.end,t.ms,t.first,t.useCall,...(t.compaction ? [true] : [])]);
    if (!rows.length) return;
    const key = `timings1:${threadId}`;
    const old = remixCachedTimings(storage,key);
    const merged = new Map(old.map(row=>[row[3],row]));
    for (const row of rows) merged.set(row[3],row);
    const next = [...merged.values()].sort((a,b)=>a[4]-b[4]).slice(-30);
    if (JSON.stringify(old) === JSON.stringify(next)) return;
    storage.set(key,next);
    const saved = storage.get('timingThreads1');
    const order = Array.isArray(saved) ? saved.filter(id=>typeof id === "string") : [];
    if (order.at(-1) === threadId) return;
    const ids = order.filter(id=>id!==threadId);
    ids.push(threadId);
    if (ids.length > 32) storage.remove(`timings1:${ids.shift()}`);
    storage.set('timingThreads1',ids);
  }

  function remixCachedTimings(storage,key) {
    const rows = storage.get(key);
    return Array.isArray(rows) ? rows.filter(row=>Array.isArray(row) && (row.length === 8 || (row.length === 9 && row[8] === true)) &&
      [row[0],row[1],row[2],row[4],row[5]].every(Number.isFinite)) : [];
  }

  function remixGatewayUsage(usage) {
    if (!Number.isFinite(usage?.inputTokens) || !Number.isFinite(usage.outputTokens)
        || usage.inputTokens < 0 || usage.outputTokens < 0) return null;
    return codexPlusUsageTokenRecord({
      input_tokens:usage.inputTokens, output_tokens:usage.outputTokens, cached_input_tokens:usage.cachedTokens,
      cached_known:usage.cachedKnown, cached_input_tokens_known:usage.cachedTokensKnown,
    });
  }

  function remixQualifyRequests(requests, paired) {
    // 从旧到新：先识别压缩，避免把它当成后续短请求的正常测速基准。
    for (let i = requests.length-1; i >= 0; i--) {
      const r = requests[i];
      if (!r.success || !r.usage || r.compaction) continue;
      const call = r.archived && paired?.get(r.id);
      const verified = call && call.input === r.usage.inputTokens && call.output === r.usage.outputTokens &&
        call.timing.end === r.timestampMs && call.timing.ms === r.durationMs ? call.timing : null;
      if (verified?.compaction) {
        r.compaction = true;
        continue;
      }
      // 原来的基准被滚动日志淘汰时，不推翻同一笔已经核对过的测速结果。
      const baseline = remixBaseline(requests,r,i+1);
      const approved = baseline == null && verified?.useCall === false && verified.first === r.firstTokenMs;
      r.useCall = !r.stream || r.attempts > 1 || r.autoRetries > 0 ||
        (!approved && !remixCanMeasureDecode(r.usage.outputTokens,r.durationMs,r.firstTokenMs,baseline));
    }
  }

  // 网关没有 turn_id。用同会话的输入、输出和完成时间逐条对齐，不按最近 N 条猜轮次。
  function remixTurnTiming(ledger, requests, threadId) {
    if (!ledger?.calls) return remixQualifyRequests(requests);
    const calls = ledger.calls;
    // 本轮汇总只用 calls；最近的跨轮请求也要去重，避免被当成待落盘用量。
    const candidates = [...new Set([...ledger.recent, ...calls])];
    if (threadId && !ledger.restored) {
      const rows = orbitTryCache(storage => remixCachedTimings(storage,`timings1:${threadId}`)) ?? [];
      ledger.restored = new Map(rows.map(row=>[row[0],row]));
    }
    for (const c of ledger.recent) {
      const row = ledger.restored?.get(c.at);
      if (!c.timing && row && row[1] === c.input && row[2] === c.output) {
        const [,,,id,end,ms,first,useCall,compaction=false] = row;
        c.timing = {id,end,ms,first,useCall,compaction};
        ledger.version++;
      }
    }
    const paired = new Map(candidates.filter(c => c.timing).map(c => [c.timing.id, c]));
    remixQualifyRequests(requests,paired);
    let changed = false;
    for (const r of requests) {
      if (!r.success || !r.usage || !(r.durationMs > 0)) continue;
      const existing = paired.get(r.id);
      if (existing) {
        // 压缩证据可能晚于计时落盘。只用同一笔完整日志更新测速资格。
        const timing = remixRequestTiming(r);
        const old = existing.timing;
        if (existing.input === r.usage.inputTokens && existing.output === r.usage.outputTokens &&
            old.end === timing.end && old.ms === timing.ms &&
            (old.compaction !== timing.compaction || (old.first === timing.first && old.useCall !== timing.useCall))) {
          existing.timing = timing;
          changed = true;
          ledger.version++;
        }
        continue;
      }
      // 工具执行可能推迟 token_count 落盘。以轮次和先后顺序为界，不限为几秒内。
      let match, distance = Infinity;
      for (const call of candidates) {
        if (call.timing || call.input !== r.usage.inputTokens || call.output !== r.usage.outputTokens) continue;
        const delta = call.at - r.timestampMs;
        if (call.at < r.startedAtMs || delta < -remixLogSkewMs || r.timestampMs <= call.beforeTurn || (!Number.isFinite(call.beforeTurn) && delta > 120000)) continue;
        if (Math.abs(delta) < distance) { match = call; distance = Math.abs(delta); }
      }
      if (!match) continue;
      paired.set(r.id, match);
      match.timing = remixRequestTiming(r);
      changed = true;
      ledger.version++;
    }
    // 时间偏差过大时，不给 TPS 配计时。仅在请求区间内逐笔核对用量，每笔最多配一次。
    const reserved = new Set(paired.values());
    for (const r of requests) {
      if (!r.success || !r.id) continue;
      const usage = remixGatewayUsage(r.usage);
      if (!usage?.total) continue;
      let call = paired.get(r.id);
      if (!call) {
        const start = r.startedAtMs ?? r.timestampMs - r.durationMs;
        call = candidates.findLast(c => !reserved.has(c) && c.at >= start && c.at <= r.timestampMs
          && r.timestampMs > c.beforeTurn && c.input === usage.input && c.output === usage.output
          && (c.unknownCache || c.gatewayCache || usage.unknownCache || c.cached === usage.cached));
        if (!call) continue;
        paired.set(r.id, call);
        reserved.add(call);
      }
      if (call.input === usage.input && call.output === usage.output && !usage.unknownCache) {
        remixFillCache(ledger, call, usage.cached, true);
      }
    }
    ledger.matchedIds = new Set(paired.keys());
    ledger.timingVersion = ledger.version;
    if (changed && threadId) orbitTryCache(storage => remixSaveTimings(storage,threadId,ledger));
    if (!ledger.latestTurn) return;
    const matched = calls.filter(c => c.timing && !c.timing.compaction).sort((a,b) => a.timing.end - b.timing.end);
    let modelMs = 0, start = Infinity, tokens = 0, callMs = 0;
    let firstMs = 0, streams = 0, decodeMs = 0, decoded = 0;
    for (let i = matched.length - 1; i >= 0; --i) {
      const {output, timing:{end, ms, first}} = matched[i];
      modelMs += Math.max(0, Math.min(start,end) - (end-ms));
      start = Math.min(start,end-ms);
      if (codexPlusUsageTimingSampleIsPlausible(output,ms)) { tokens += output; callMs += ms; }
      if (!Number.isFinite(first) || first < 0 || first > ms) continue;
      firstMs += first;
      streams++;
      if (remixRequestSpeed(output,matched[i].timing) != null) { decoded += output; decodeMs += ms-first; }
    }
    ledger.timingTotals = { tokens, callMs, firstMs, streams, decoded, decodeMs };
    ledger.timing = {
      modelMs: modelMs || null, partialTiming: calls.some(c => !c.timing) || decoded !== tokens,
      decodeSpeed: decodeMs ? decoded * 1000 / decodeMs : null,
      // 保留已对外提供的快照字段，界面不再使用它作为速度读数。
      callTps: callMs ? tokens * 1000 / callMs : null,
      firstTokenMs: streams ? firstMs / streams : null,
    };
  }

  /** 单个区间超过这个时长就当作长停顿（等审批、挂起、断线重连），不计入吞吐。 */
  const codexPlusUsageMaxIntervalSeconds = 120;

  /**
   * 输出吞吐（token/s），issue #2636。
   *
   * Codex 只在每次模型调用结束时写一条 token_count，拿不到首个 token 的时间，事件
   * 间隔里同时包含首 token 等待、解码和工具执行，所以这里只能给「吞吐」，不能叫
   * 生成速度 / 解码速度。保留供旧快照消费者使用，不用于界面测速。
   *
   * 口径：本轮各区间的输出 token 求和 ÷ 对应时长求和。不能对各区间速率等权平均：
   * 工具步骤输出少、耗时长，最终回答输出多、耗时短，等权平均会让几十 token 的工具
   * 步骤和上千 token 的回答同样有分量（issue 的算例：10.46 / 14.11 / 109.83 等权得
   * 44.8，按总量是 1781 / 54.293 ≈ 32.8）。
   *
   * 不合格的区间整段剔除（分子分母一起剔）：累计输出没增长（重复记录 / 非单调）、
   * 间隔过短（同一批写入）、间隔过长（中间停了很久）。没有合格区间时返回 null，
   * 界面显示 `--`。turn_output_tokens 是历史字段名，实际为会话累计输出，需用真实
   * 轮 id 切段。
   */
  function codexPlusUsageRate(events) {
    const segment = codexPlusUsageLatestTurn(events);
    let tokens = 0;
    let seconds = 0;
    for (let index = 1; index < segment.length; index += 1) {
      const previous = segment[index - 1];
      const current = segment[index];
      const previousOutput = Number(previous.turn_output_tokens) || 0;
      const currentOutput = Number(current.turn_output_tokens) || 0;
      if (currentOutput <= previousOutput) continue;
      const startedAt = Date.parse(previous.t);
      const endedAt = Date.parse(current.t);
      const interval = (endedAt - startedAt) / 1000;
      if (!(interval >= 0.5) || interval > codexPlusUsageMaxIntervalSeconds) continue;
      tokens += currentOutput - previousOutput;
      seconds += interval;
    }
    return seconds > 0 ? tokens / seconds : null;
  }

  // 网关先于 token_count 返回。临时读数只叠加在展示快照上，不写入用量账本。
  function remixProgress(snapshot, ledger, clock, requests, live) {
    const turn = ledger?.byTurn.get(clock.id);
    const totals = ledger?.latestTurn === clock.id && ledger?.timingTotals;
    let { tokens = 0, callMs = 0, firstMs = 0, streams = 0, decoded = 0, decodeMs = 0 } = totals || {};
    const session = { ...(ledger?.session ?? {partial:true}) };
    const current = { ...turn };
    const model = requests.length ? codexPlusUsageHost.selection()?.model : null;
    const sample = (output, timing) => {
      const {ms, first} = timing;
      if (codexPlusUsageTimingSampleIsPlausible(output, ms)) { tokens += output; callMs += ms; }
      if (!Number.isFinite(first) || first < 0 || first > ms) return;
      firstMs += first;
      streams++;
      if (remixRequestSpeed(output,timing) != null) { decoded += output; decodeMs += ms-first; }
    };
    snapshot.extra = [];
    const added = new Set();
    for (const r of requests) {
      if (r.timestampMs < clock.started) break;
      if (added.has(r.id) || !remixPendingRequest(r,ledger,clock,model)) continue;
      const record = remixGatewayUsage(r.usage);
      if (!record?.total) continue;
      if (r.id) added.add(r.id);
      const usage = {at:r.timestampMs, timing:remixRequestTiming(r), ...record};
      snapshot.extra.push(usage);
      if (!snapshot.recentRequest) snapshot.recentRequest = usage;
      remixAddUsage(current, usage);
      // 分段历史的累计数已经包含这笔旧请求，只补逐笔明细和本轮，不再加到会话上。
      if (!((session.missingHistory || session.verified) && usage.at <= ledger.through)) remixAddUsage(session, usage);
      if (!r.compaction) sample(usage.output, usage.timing);
    }
    if (live?.phase === "generating") {
      const output = Number.isFinite(live.estimatedOutputTokens) ? live.estimatedOutputTokens : 0;
      sample(output, remixLiveTiming(live));
      snapshot.streaming = true;
      if (output > 0) {
        for (const target of [current, session]) {
          target.output = (target.output || 0) + output;
          target.total = (target.total || 0) + output;
          target.estimated = true;
        }
        snapshot.extra.unshift({at:live.sampledAt, input:0, cached:0, output, total:output,streaming:true});
      }
    }
    snapshot.currentTurn = true;
    snapshot.speedTurn = clock.id;
    snapshot.provisional = snapshot.extra.length > 0 || snapshot.streaming;
    snapshot.sessionTokens = session;
    snapshot.turnTokens = current;
    snapshot.cache = remixHitRate(current);
    snapshot.firstTokenMs = streams ? firstMs / streams : null;
    snapshot.callTps = callMs ? tokens * 1000 / callMs : null;
    snapshot.decodeSpeed = decodeMs ? decoded * 1000 / decodeMs : null;
    if (decoded !== tokens) snapshot.partialTiming = true;
    const elapsed = clock.ended ? clock.ms : (snapshot.streaming ? live.sampledAt : Date.now()) - clock.started;
    if (current.output > 0 && elapsed >= 500) snapshot.outputThroughput = current.output * 1000 / elapsed;
    snapshot.speed = snapshot.outputThroughput;
  }

  function codexPlusUsageSnapshot(source) {
    const state = codexPlusUsageState;
    if (source && source.threadId !== state.threadId) return remixComputeSnapshot(source);
    // DOM 高频扫描复用同一拍的结果；新轮次、用量落盘、网关更新立即失效。
    const ledger = state.tokenUsage.get(state.threadId);
    const second = Math.floor(Date.now() / 1000);
    const prev = state.lastSnapshot;
    if (prev && prev.thread === state.threadId && prev.source === source && prev.ledger === ledger
        && prev.version === ledger?.version && prev.clock === state.turnClock
        && prev.live === state.liveRequest && prev.second === second) return prev.value;
    const value = remixComputeSnapshot(source);
    state.lastSnapshot = { thread:state.threadId, source, ledger, version:ledger?.version,
      clock:state.turnClock, live:state.liveRequest, second, value };
    return value;
  }

  function remixComputeSnapshot(source) {
    const state = codexPlusUsageState;
    const bundle = Array.isArray(source) ? { events: source } : source ?? { threadId: state.threadId };
    const events = Array.isArray(bundle.events) ? bundle.events : [];
    const active = bundle.threadId === state.threadId;
    const clock = active ? state.turnClock : null;
    const ledger = state.tokenUsage.get(bundle.threadId);
    if (ledger?.calls && ledger.timingVersion !== ledger.version) {
      remixTurnTiming(ledger, bundle.requests || state.cache.get(bundle.threadId)?.requests || [], bundle.threadId);
    }
    const current = active ? state.liveRequest : null;
    // 网关轮询可能还停在上一拍；已收到正式用量时，不再叠加那次生成的估算输出。
    const settled = current && ledger?.recent.some(c => !c.timing && c.at >= current.startedAtMs
      && c.at >= current.sampledAt && (!clock || c.turnId === clock.id));
    const live = current && (!clock || (clock.ended ? current.startedAtMs > clock.at : current.startedAtMs >= clock.started))
      && !settled && !ledger?.matchedIds?.has(current.id) && !bundle.requests?.some(r => r.id === current.id) ? current : null;
    if (!events.length && !bundle.requests?.length && !live && !clock && !ledger?.latest) return null;
    const latest = events.at(-1) || {};
    const reading = remixLatestContext(ledger, events);
    const observedAt = Date.parse(latest.t);
    const waiting = clock && ledger?.latestTurn !== clock.id && !(ledger?.latestAt > clock.at);
    const outputThroughput = waiting || (ledger?.latestTurn && latest.turn_id !== ledger.latestTurn) ? null : codexPlusUsageRate(events);
    const turnTokens = waiting ? {} : ledger?.byTurn.get(ledger.latestTurn) ?? codexPlusUsageTurnTokens(events);
    const snapshot = {
      speed: outputThroughput,
      ...(waiting ? null : ledger?.timing),
      outputThroughput,
      cache: remixHitRate(turnTokens),
      turnTokens,
      currentTurn: !!waiting,
      speedTurn: waiting ? clock.id : ledger?.latestTurn,
      requestTokens: codexPlusUsageTokenRecord(latest),
      context: codexPlusUsagePercent(reading?.contextTokens, reading?.contextWindow),
      contextTokens: reading?.contextTokens ?? 0,
      contextAt: reading?.at,
      stale: Number.isFinite(observedAt) ? Date.now() - observedAt > codexPlusUsageStaleMs : false,
      modelContextWindow: reading?.contextWindow ?? 0,
    };
    if (clock?.started != null && (!clock.ended || ledger?.latestTurn === clock.id)
        && !(clock.ended && live?.startedAtMs > clock.at)
        && !(clock.ended && ledger?.latestAt > clock.at)) {
      remixProgress(snapshot, ledger, clock, clock.ended ? [] : bundle.requests || [], clock.ended ? null : live);
    } else if (live && live.startedAtMs > (clock?.at ?? -Infinity)) {
      remixProgress(snapshot, ledger, { id: "", started: live.startedAtMs }, [], live);
    }
    if (active) snapshot.realtime = remixCurrentRequest(snapshot,ledger,clock,live,bundle.requests);
    return snapshot;
  }

  // 吞吐含工具和等待时间，不能替代生成速度。
  function codexPlusUsageSpeedDisplay(snapshot) {
    if (Number.isFinite(snapshot?.decodeSpeed)) return { value: String(Math.round(snapshot.decodeSpeed)), source: "decode" };
    return { value: "--", source: "none" };
  }
