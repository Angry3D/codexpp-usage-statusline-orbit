  // 用量状态栏拓展的入口：拓展启用时开始观察输入框、轮询本会话的 token 事件，停用 / 热重载时摘掉状态栏。
  // 状态栏放进公开插槽 composer.below 给的容器；取数走清单里声明的 /thread-usage-live 与 /request-log/recent。
  // 解码速度来自请求日志；缓存和上下文仍来自 rollout 尾部。
  // 算好的读数作为服务 usage-statusline-orbit.usage 提供：cached(threadId?) → { speed, decodeSpeed, outputThroughput, cache, context, stale, modelContextWindow } | null。
  codexPlus.extension({ inject: {
    sessions: { required: false }, sessionQuery: { required: false }, sessionContext: { required: false },
  }, apply(ctx) {
    // 服务缺失时仍加载其他胶囊；历史用量和计时已有本地记录作为第二来源。
    const sessions = orbitOptionalService(ctx, "sessions");
    const query = orbitOptionalService(ctx, "sessionQuery");
    const canQuery = typeof query?.listEvents === "function";
    codexPlusUsageHost.asset = name => ctx.asset?.(`assets/${name}`) || "";
    codexPlusUsageHost.turnEvents = canQuery ? id => query.listEvents(id, {
      types: ["turn/start", "turn/complete", "turn/aborted"], fromEnd: true, limit: 2,
    }) : null;
    codexPlusUsageHost.rolloutTurnEvents = id => ctx.backend.call("rolloutTurnEvents", { id });
    codexPlusUsageHost.rolloutCompactions = id => ctx.backend.call("rolloutCompactions", { id });
    codexPlusUsageHost.requestHistory = id => ctx.backend.call("requestHistory", { id });
    codexPlusUsageHost.usageEvents = canQuery ? id => query.listEvents(id, {
      types: ["token/usage"], fromEnd: true, limit: 8,
    }) : null;
    codexPlusUsageHost.rolloutUsageEvents = id => ctx.backend.call("rolloutUsageEvents", { id });
    codexPlusUsageHost.call = (route, payload) => ctx.call(route, payload, {
      timeout: route === "/thread-usage-history" || route === "/usage/history" ? 15000 : 3500,
    });
    codexPlusUsageHost.setTimeout = (fn, delay) => ctx.setTimeout(fn, delay);
    codexPlusUsageHost.compact = typeof sessions?.compact === "function" ? id => sessions.compact(id) : null;
    codexPlusUsageHost.toast = (message, type) => ctx.toast(message, { type });
    codexPlusUsageHost.diagnose = (event, detail) => ctx.call("/diagnostics/log", { event, detail: detail || {} }).catch(() => {});
    codexPlusUsageHost.legacySessionId = () => codexPlus.currentSession().id;
    codexPlusUsageHost.storage = ctx.storage;
    codexPlusUsageHost.compactUsage = id => ctx.backend.call("compactUsage",{id});
    const views = orbitTryCache(storage => storage.get("metricViews", {}));
    codexPlusUsageState.speedScope = views?.speed === "live" ? "live" : "turn";
    codexPlusUsageState.tokenScope = ["request","turn"].includes(views?.cache) ? views.cache : "session";
    codexPlusUsageState.charts = { speed: !!views?.speedChart, cache: !!views?.cacheChart, context: !!views?.contextChart };
    codexPlusUsageState.showBottom = ctx.config.showBottom !== false;
    codexPlusUsageState.showRequest = ctx.config.showRequest !== false;
    ctx.registerSettingsPanel?.({ render: panel => orbitRenderSettings(panel, ctx.backend) });
    installRemixContext(ctx);
    if (codexPlusUsageState.showRequest) ctx.registerSlot({
      slot: "composer.above",
      render: ({ container }) => {
        codexPlusUsageState.aboveHosts.add(container);
        codexPlusUsageSyncPlacement();
        return () => {
          codexPlusUsageState.aboveHosts.delete(container);
          if (codexPlusUsageState.above?.parentElement === container) codexPlusUsageState.above.remove();
        };
      },
    });

    if (codexPlusUsageState.showBottom) ctx.registerSlot({
      slot: "composer.below",
      render: ({ container }) => {
        codexPlusUsageState.slotHosts.add(container);
        syncCodexPlusUsageStatusLine();
        return () => {
          codexPlusUsageState.slotHosts.delete(container);
          if (codexPlusUsageState.node?.parentElement === container) codexPlusUsageState.node.remove();
          syncCodexPlusUsageStatusLine();
        };
      },
    });
    ctx.effect(() => {
      const disposeScan = ctx.onScan(() => codexPlusUsageSyncDom(), { phase: "light" });
      const disposeAgentStatus = ctx.on("agent/status", ({ sessionId, status }) => {
        if (status === "idle" || status === "aborted") codexPlusUsageNoteTurnCompleted(sessionId);
        if (status === "aborted") codexPlusUsageState.compactTurns.delete(codexPlusUsageValidThreadId(sessionId));
      });
      const disposeSessionEvent = ctx.on("session/event", (event, meta) => {
        const data = event?.data;
        const turn = data?.turn;
        const id = typeof turn === "string" ? turn : turn?.id || data?.turnId || data?.turn_id;
        const threadId = meta?.sessionId;
        if (["turn/start", "turn/complete", "turn/aborted"].includes(event?.type)) {
          remixRecordTurnTime(threadId, id, event.type, Date.parse(event.time), data?.durationMs);
          if (event.type !== "turn/start" && (document.hidden || codexPlusUsageValidThreadId(threadId) !== codexPlusUsageState.threadId)) {
            orbitScheduleRequestRead();
          }
        } else if (event?.type === "tool/call" || event?.type === "tool/result") {
          orbitRecordActivity(threadId, id, "tool", data?.callId, event.type === "tool/call",
            event.time == null ? null : Date.parse(event.time));
        } else if (event?.type === "session/compacted") {
          orbitRecordActivity(threadId, id, "compacting", null, false, Date.parse(event.time));
        }
        if (event?.type === "turn/start") codexPlusUsageTrackCompactTurn(threadId, id, Date.parse(event.time));
        if (event?.type === "turn/complete") void codexPlusUsageAutoCompact(threadId, id);
        if (event?.type === "turn/aborted" || event?.type === "session/compacted") {
          codexPlusUsageState.compactTurns.delete(codexPlusUsageValidThreadId(threadId));
        }
        if (event?.type === "session/compacted" && codexPlusUsageValidThreadId(threadId) === codexPlusUsageState.threadId) {
          codexPlusUsageState.parts?.context.cancelCompact();
        }
      });
      const disposeItemStart = ctx.on("codex/item/started", params => orbitRecordItem(params, true));
      const disposeItemEnd = ctx.on("codex/item/completed", params => orbitRecordItem(params, false));
      const disposeLegacyStart = ctx.on("codex/turn/started", (params) => {
        const turn = params?.turn;
        const timestamp = turn?.startedAt;
        const started = Number.isFinite(turn?.startedAtMs) ? turn.startedAtMs
          : Number.isFinite(timestamp) ? (timestamp < 1e12 ? timestamp * 1000 : timestamp) : Date.now();
        remixRecordTurnTime(params?.threadId, turn?.id, "turn/start", started);
        codexPlusUsageTrackCompactTurn(params?.threadId, turn?.id, Date.now());
      });
      const disposeLegacyCompletion = ctx.on("codex/turn/completed", (params) => {
        remixRecordTurnTime(params?.threadId, params?.turn?.id, "turn/complete", Date.now(), params?.turn?.durationMs);
        codexPlusUsageNoteTurnCompleted(params?.threadId);
        if (params?.turn?.status === "completed") void codexPlusUsageAutoCompact(params.threadId, params.turn.id);
      });
      startCodexPlusUsageStatusLine();
      const modelStatus = createCodexPlusUsageModelStatus(ctx);
      codexPlusUsageHost.relay = modelStatus.cached;
      const disposeRelay = ctx.setInterval(() => {
        if (!document.hidden) {
          codexPlusUsageRenderRelay();
          if (codexPlusUsageState.parts?.speed.popover.hidden === false) remixRenderTurnTime();
        }
      }, 500);
      return () => {
        modelStatus.dispose();
        codexPlusUsageHost.relay = () => null;
        disposeRelay?.();
        disposeItemStart?.();
        disposeItemEnd?.();
        disposeLegacyStart?.();
        disposeSessionEvent?.();
        disposeLegacyCompletion?.();
        disposeAgentStatus?.();
        disposeScan?.();
        stopCodexPlusUsageStatusLine();
      };
    });
    ctx.provide(`${codexPlusUsageOwner}.usage`, Object.freeze({
      cached: (threadId) => {
        const id = String(threadId || codexPlus.currentSessionId());
        const bundle = codexPlusUsageState.cache.get(id);
        return bundle || id === codexPlusUsageState.threadId ? codexPlusUsageSnapshot(bundle) : null;
      },
    }));
  } });
