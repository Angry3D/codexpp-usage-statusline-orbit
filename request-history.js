  // 网关只返回全局最近 100 条。先按会话留存已完成的请求，切回时再和正式用量配对。
  const orbitRequestThreads = 32;
  const orbitRequestDepth = 30;
  const orbitRequestWindow = 100;
  const orbitRequestCache = new Map();
  let orbitRequestCacheLoaded = false;
  let orbitRequestRead;
  let orbitRequestReadScheduled = false;

  function orbitArchivedRequest(r) {
    const threadId = codexPlusUsageValidThreadId(r?.threadId);
    if (!threadId || typeof r.id !== "string" || !r.id || r.id.length > 128 ||
        !Number.isSafeInteger(r.timestampMs) || r.timestampMs <= 0 ||
        r.state === "running" || typeof r.success !== "boolean") return null;
    // 不保存完整网关对象：其中可能有请求摘要、接入地址、供应商和原始错误。
    const number = value => Number.isFinite(value) && value >= 0 ? value : undefined;
    const usage = r.usage;
    return {
      threadId, id:r.id, timestampMs:r.timestampMs, startedAtMs:number(r.startedAtMs),
      durationMs:number(r.durationMs), firstTokenMs:number(r.firstTokenMs),
      model:typeof r.model === "string" && r.model.length <= 256 ? r.model : undefined,
      success:r.success && r.state !== "failed", stream:r.stream === true,
      statusCode:number(r.statusCode), attempts:number(r.attempts), autoRetries:number(r.autoRetries),
      usage:usage ? {
        inputTokens:number(usage.inputTokens), outputTokens:number(usage.outputTokens),
        cachedTokens:number(usage.cachedTokens), cachedTokensKnown:usage.cachedTokensKnown !== false && usage.cachedKnown !== false,
      } : undefined,
    };
  }

  function orbitLoadRequestCache() {
    if (orbitRequestCacheLoaded) return;
    orbitRequestCacheLoaded = true;
    orbitTryCache(storage => {
      const ids = storage.get("requestThreads1");
      if (!Array.isArray(ids)) return;
      for (const id of ids.slice(0,orbitRequestThreads)) {
        if (!id || codexPlusUsageValidThreadId(id) !== id) continue;
        const rows = storage.get(`requests1:${id}`);
        if (!Array.isArray(rows)) continue;
        const valid = rows.slice(0,orbitRequestDepth).map(orbitArchivedRequest).filter(r => r?.threadId === id);
        if (valid.length) orbitRequestCache.set(id,valid);
      }
    });
  }

  function orbitArchiveRequests(entries) {
    orbitLoadRequestCache();
    const groups = new Map();
    for (const entry of entries) {
      const r = orbitArchivedRequest(entry);
      if (!r) continue;
      if (!groups.has(r.threadId)) groups.set(r.threadId,new Map());
      const group = groups.get(r.threadId);
      if (!group.has(r.id)) group.set(r.id,r);
    }
    const before = [...orbitRequestCache.keys()];
    const changed = [];
    for (const [id, group] of groups) {
      const old = orbitRequestCache.get(id) || [];
      for (const r of old) if (!group.has(r.id)) group.set(r.id,r);
      const next = [...group.values()].sort((a,b) => b.timestampMs-a.timestampMs).slice(0,orbitRequestDepth);
      if (JSON.stringify(old) === JSON.stringify(next)) continue;
      orbitRequestCache.set(id,next);
      changed.push(id);
    }
    if (!changed.length) return;
    const newest = [...orbitRequestCache.keys()].sort((a,b) =>
      orbitRequestCache.get(b)[0].timestampMs - orbitRequestCache.get(a)[0].timestampMs);
    for (const id of newest.slice(orbitRequestThreads)) orbitRequestCache.delete(id);
    const ids = [...orbitRequestCache.keys()];
    orbitTryCache(storage => {
      for (const id of before) if (!orbitRequestCache.has(id)) storage.remove(`requests1:${id}`);
      for (const id of changed) if (orbitRequestCache.has(id)) storage.set(`requests1:${id}`,orbitRequestCache.get(id));
      if (before.length !== ids.length || before.some((id,i) => id !== ids[i])) storage.set("requestThreads1",ids);
    });
  }

  // 只共享网关读取，不读取后台会话的聊天内容，也不更新其界面或触发压缩。
  function orbitReadRequestLog() {
    if (orbitRequestRead) return orbitRequestRead;
    orbitRequestRead = codexPlusUsageHost.call("/request-log/recent", {limit:orbitRequestWindow}).then(result => {
      if (!codexPlusUsageState.running || result?.status !== "ok" || !Array.isArray(result.entries)) return [];
      orbitArchiveRequests(result.entries);
      return result.entries;
    }).catch(error => {
      codexPlusUsageDiagnoseOnce("usage_request_log_failed",error?.name,{errorName:error?.name});
      return [];
    }).finally(() => { orbitRequestRead = null; });
    return orbitRequestRead;
  }

  function orbitScheduleRequestRead() {
    if (orbitRequestReadScheduled || !codexPlusUsageState.running) return;
    orbitRequestReadScheduled = true;
    // 多种完成通知会重复到达，稍等网关落盘；更晚的数据由常规轮询补齐。
    codexPlusUsageHost.setTimeout(() => {
      orbitRequestReadScheduled = false;
      if (codexPlusUsageState.running) void orbitReadRequestLog();
    },350);
  }

  async function orbitThreadRequests(threadId, entries) {
    orbitLoadRequestCache();
    const current = entries.filter(r => codexPlusUsageValidThreadId(r?.threadId) === threadId);
    const seen = new Set(current.map(r => r.id));
    const saved = orbitRequestCache.get(threadId) || [];
    // 首次打开且全局窗口已满时，只补读一次本机仍保留的本会话记录。
    let older = [];
    if (!codexPlusUsageState.cache.get(threadId)?.historyChecked && saved.length < orbitRequestDepth &&
        entries.length >= orbitRequestWindow && codexPlusUsageHost.requestHistory) {
      try {
        const rows = await codexPlusUsageHost.requestHistory(threadId);
        if (!codexPlusUsageState.running) return [];
        if (Array.isArray(rows)) {
          older = rows.map(orbitArchivedRequest).filter(r => r?.threadId === threadId && !seen.has(r.id));
          orbitArchiveRequests(older);
        }
      } catch (error) {
        codexPlusUsageDiagnoseOnce("usage_request_history_failed",error?.name,{errorName:error?.name});
      }
    }
    for (const r of [...(orbitRequestCache.get(threadId) || saved), ...older]) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      current.push({...r,archived:true});
    }
    return current;
  }
