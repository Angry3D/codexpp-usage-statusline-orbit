  /**
   * Modified from BigPizzaV3/CodexPlusPlus official usage-statusline extension.
   * Original source: https://github.com/BigPizzaV3/CodexPlusPlus/tree/main/assets/extensions/usage-statusline
   * Licensed under AGPL-3.0; see LICENSE. The compact popover UI is a local adaptation.
   */
  /**
   * 输入框下方用量状态栏：解码速度 / 首 token 延迟 / 缓存命中率 / 上下文占用，
   * 以及已完成消息的末次模型调用 token 用量。
   *
   * 缓存命中 = cached_input_tokens / input_tokens。解码速度来自 Codex++ 的请求日志。
   * 第三个胶囊用 rollout 用量定位同一次 Codex 压缩采样，按实测窗口计算占比。
   * 原始请求读数仍用于历史匹配、对外服务和自定义提前压缩。
   *
   * 状态栏的实时数字走 `/thread-usage-live`，宿主只读文件尾部。
   * 完整记录由 `/thread-usage-history` 低频补齐。轮次完成时只增量读取尾部。
   *
   * 节点放进公开插槽 composer.below 给的容器（输入框下方、卡片外）；没有插槽容器时紧跟在
   * 输入卡片（[data-composer-surface-variant]）之后。旧版 Codex 没有这个属性，退回旧类名或输入框所在的 form，
   * 会话 id 退回 Codex++ 认的当前会话，挂不上时写诊断日志（issue #2753）。
   * 节点带 data-codex-plus-ext，扫描调度器会把它排除在
   * 自喂循环之外（issue #1960）。
   *
   * 清单中的 renderer 共享作用域。这里管理会话定位、挂载和轮询，最后由 main.js
   * 通过 codexPlusUsageHost 接入宿主并启动。
   */
  // 2026-12-12 二创：独立命名空间，保留原版的供应商明细和会话用量口径。
  const codexPlusUsageOwner = "usage-statusline-orbit";
  /** main.js 在拓展装上时填好：调清单里声明的路由、写诊断日志、取 Codex++ 认的当前会话 id。 */
  const codexPlusUsageHost = {
    call: () => Promise.reject(new Error("用量状态栏还没装上")),
    compact: () => Promise.reject(new Error("会话压缩接口不可用")),
    relay: () => null,
    contextStatus: () => ({reason:"no_service"}),
    selection: () => null,
    toast: () => {},
    diagnose: () => {},
    legacySessionId: () => "",
  };

  function orbitOptionalService(ctx, name) {
    try { return ctx.get?.(name) ?? ctx[name]; }
    catch { return null; }
  }

  // 偏好、计时和窗口备份可缺省；压缩阈值本身必须显式验证，不能走这里。
  function orbitTryCache(operation) {
    try { return operation(codexPlusUsageHost.storage); }
    catch (error) {
      codexPlusUsageDiagnoseOnce("usage_cache_unavailable", "storage", {errorName:error?.name});
    }
  }

  const codexPlusUsageStatusLineId = "codex-plus-usage-orbit";
  const codexPlusUsageStyleId = `${codexPlusUsageStatusLineId}-style`;
  /** 空闲轮询间隔；最近有 token 事件时切到活跃间隔。 */
  const codexPlusUsageIdleIntervalMs = 5000;
  /** 本轮在跑（最近有事件）时的间隔。 */
  const codexPlusUsageActiveIntervalMs = 1200;
  /** 已经拿到会话、但还没写出第一条 token 事件时的间隔。 */
  const codexPlusUsageWarmupIntervalMs = 2500;
  /** 最近一条 token 事件超过这个时间就认为本轮已经结束，速度值转为淡化显示。 */
  const codexPlusUsageStaleMs = 120000;

  /** 连续失败到这个次数后停掉轮询，避免桥接不可用时每秒写诊断日志。 */
  const codexPlusUsageFailureLimit = 5;

  const codexPlusUsageState = {
    /** 拓展装着时为 true：观察与轮询只在这期间跑。 */
    running: false,
    timer: 0,
    node: null,
    parts: null,
    threadId: "",
    failures: 0,
    inFlight: false,
    lastFingerprint: "",
    cache: new Map(),
    turnUsage: new Map(),
    turnUsageInFlight: new Map(),
    turnUsageLiveInFlight: new Map(),
    tokenUsage: new Map(),
    turnClock: null,
    liveRequest: null,
    speedScope: "turn",
    charts: {speed:false,cache:false},
    samples: [],
    tokenScope: "session",
    aboveHosts: new Set(),
    above: null,
    compacting: new Set(),
    compactTurns: new Map(),
    observer: null,
    /** 页面里出现过新版 composer 标记后就不再走旧版兜底。 */
    modernDom: false,
    /** 已经写过的诊断原因，每个页面生命周期一条只记一次。 */
    diagnosed: new Set(),
    /** composer.below 插槽给的容器（每个输入框一个），由 main.js 增删。 */
    slotHosts: new Set(),
  };

  const codexPlusUsageBackground = '[data-app-shell-active-page="false"], [data-codex-inactive-chat-pane]';

  function codexPlusUsageVisible(node) {
    if (!node || typeof node.getBoundingClientRect !== "function") return false;
    // 后台标签页保留了布局，宽高仍然可能大于零。
    if (node.closest?.(codexPlusUsageBackground) || node.checkVisibility?.({visibilityProperty:true}) === false) return false;
    const rect = node.getBoundingClientRect();
    return !!rect && rect.width > 0 && rect.height > 0;
  }

  /** 当前版本 Codex（26.825 起）的输入卡片。 */
  const codexPlusUsageCardSelector = "[data-composer-surface-variant]";
  /**
   * 旧版 Codex 的输入卡片（issue #2753）：26.825 之前没有 data-composer-surface-variant，
   * 卡片是 `.composer-surface-chrome`，或带 CSS Modules 类名 `_ComposerLayoutRoot_` 的容器，
   * 和 Dream Skin 选择器契约里 composer-chrome 的几代写法一致。Intel Mac 拿不到新版
   * Codex（新版只发 arm64），只能停在旧版，所以这条兜底在 macOS 上最常用到。
   */
  const codexPlusUsageLegacyCardSelector = '.composer-surface-chrome, [class*="_ComposerLayoutRoot_"]';
  const codexPlusUsageEditorSelector = '.ProseMirror[contenteditable="true"], textarea:not(:disabled):not([readonly]), [role="textbox"][contenteditable="true"]';
  /** 同一页面生命周期内诊断事件的上限，避免 DOM 反复变化时刷屏。 */
  const codexPlusUsageDiagnosticLimit = 8;

  /**
   * 找输入卡片，返回 `{ card, source }`；source 记录走的是哪条路径，写进诊断日志。
   *
   * 旧版兜底只在页面从没出现过新版输入卡片标记时启用：新版 Codex 停在设置页等没有 composer 的
   * 页面时，不能把别处的 form 当成输入框。
   *
   * 「新版」只认 data-composer-surface-variant：部分旧版 Codex 已经有 data-codex-composer-root，
   * 却还没有新版卡片标记（#2753 的 Intel Mac 日志：composerRoot=1、surfaceVariant=0），
   * 把根标记也算作新版会让旧版永远走不到兜底。
   */
  function codexPlusUsageComposerCard() {
    let fallback = null;
    const editors = [];
    for (const card of document.querySelectorAll(codexPlusUsageCardSelector)) {
      if (!codexPlusUsageVisible(card) || card.closest('[data-codex-plus-ext]')) continue;
      fallback = card;
      if (card.querySelector(codexPlusUsageEditorSelector)) editors.push(card);
    }
    if (editors.length) {
      // 分栏时只在已有输入框中选取，不用侧栏 ID 覆盖输入框自己的会话。
      const active = editors.length > 1 && codexPlusUsageValidThreadId(codexPlusUsageLegacyThreadId());
      const match = active && editors.find(card => codexPlusUsageValidThreadId(
        codexPlusUsageComposerMarker(card.closest("[data-codex-composer-root]"))) === active);
      return { card: match || editors[0], source: "surface-variant" };
    }
    if (fallback) return { card: fallback, source: "surface-variant" };
    if (!codexPlusUsageState.modernDom && document.querySelector(codexPlusUsageCardSelector)) {
      codexPlusUsageState.modernDom = true;
    }
    if (codexPlusUsageState.modernDom) return null;
    for (const card of document.querySelectorAll(codexPlusUsageLegacyCardSelector)) {
      if (!codexPlusUsageVisible(card) || card.closest('[data-codex-plus-ext]')) continue;
      // 旧版类名也可能挂在装饰容器上，必须真的包着输入框才算。
      if (card.querySelector(codexPlusUsageEditorSelector)) return { card, source: "legacy-chrome" };
    }
    // 有 composer 根标记、没有旧类名的过渡版本：根节点包着输入框时就挂在根上。
    for (const card of document.querySelectorAll("[data-codex-composer-root]")) {
      if (!codexPlusUsageVisible(card) || card.closest('[data-codex-plus-ext]')) continue;
      if (card.querySelector(codexPlusUsageEditorSelector)) return { card, source: "composer-root" };
    }
    // 类名也对不上时按输入框本身找：取 ProseMirror 所在的 form。
    for (const editor of document.querySelectorAll('.ProseMirror[contenteditable="true"]')) {
      if (!codexPlusUsageVisible(editor) || editor.closest('[data-codex-plus-ext], [role="dialog"]')) continue;
      const form = editor.closest("form");
      if (form && codexPlusUsageVisible(form)) return { card: form, source: "editor-form" };
    }
    return null;
  }

  function codexPlusUsageValidThreadId(value) {
    const id = String(value || "").replace(/^local:/, "").trim();
    if (!id || id === "__proto__" || id === "prototype" || id === "constructor") return "";
    return /^[A-Za-z0-9_.-]{8,128}$/.test(id) ? id : "";
  }

  /**
   * 新版 Codex 的侧边栏当前行可能晚一拍更新，Codex++ 的当前会话也可能短暂保留旧值。
   * 可见 assistant 自己的 conversation id 是当前对话最直接的标识。
   */
  function codexPlusUsageVisibleConversationId(scope = document) {
    const nodes = [...(scope.querySelectorAll?.("[data-response-annotation-conversation]") || [])]
      .filter((node) => codexPlusUsageVisible(node))
      .reverse();
    for (const node of nodes) {
      const id = codexPlusUsageValidThreadId(node.getAttribute("data-response-annotation-conversation"));
      if (id) return id;
    }
    return "";
  }

  /**
   * 旧版 Codex 的当前会话：Codex++ 认的当前会话（侧边栏当前行 + 地址栏，删除 / 导出也靠它），
   * 由 main.js 经 codexPlus.currentSession() 提供。
   */
  function codexPlusUsageLegacyThreadId() {
    try {
      return String(codexPlusUsageHost.legacySessionId() || "");
    } catch (_) {
      return "";
    }
  }

  function codexPlusUsageComposerMarker(root) {
    return root?.querySelector("[data-above-composer-conversation-id]")
      ?.getAttribute("data-above-composer-conversation-id");
  }

  /**
   * 当前会话，返回 `{ id, source, reason, placement }`；拿不到 id 时 reason 说明原因。
   *
   * `[data-above-composer-conversation-id]` 是 Codex 自己挂在 composer 上的会话标识，
   * 比侧边栏选中行更贴近「这个输入框属于哪个会话」。侧边栏只作兜底，而且**只在
   * placement=thread 时用**：首页/新会话草稿的 composer 是 placement=home，此时侧边栏
   * 仍选中着上一个 thread，兜底会把上一个会话的读数挂到新会话上。
   * 新会话草稿的 id 形如 `local:client-new-thread:<uuid>`，还没有 rollout，直接当作无会话。
   *
   * 旧版 Codex 的 composer 上既没有 data-codex-composer-root / data-composer-placement，
   * 也没有会话标识（issue #2753），这时 placement 为空，退回侧边栏当前行 + 地址栏。
   */
  function codexPlusUsageResolveThread(card) {
    const none = (reason, placement = "") => ({ id: "", source: "", reason, placement });
    if (!card) return none("no-card");
    const composerRoot = card.closest?.("[data-codex-composer-root]") || null;
    const placement = String(composerRoot?.getAttribute("data-composer-placement") || "");
    const fromComposer = codexPlusUsageComposerMarker(composerRoot);
    if (fromComposer) {
      const id = codexPlusUsageValidThreadId(fromComposer);
      if (id) return { id, source: "composer", reason: "", placement };
      return none(/client-new-thread:/i.test(fromComposer) ? "draft" : "invalid-id", placement);
    }
    if (!placement || placement === "thread") {
      const page = card.closest?.('[data-app-shell-active-page="true"]');
      const fromVisibleAssistant = codexPlusUsageVisibleConversationId(page || document);
      if (fromVisibleAssistant) {
        return { id: fromVisibleAssistant, source: "visible-assistant", reason: "", placement };
      }
    }
    if (placement === "home") return none("home", placement);
    if (placement === "thread") {
      const fromSidebar = codexPlusUsageValidThreadId(document
        .querySelector('[data-app-action-sidebar-thread-selected="true"][data-app-action-sidebar-thread-id]')
        ?.getAttribute("data-app-action-sidebar-thread-id"));
      if (fromSidebar) return { id: fromSidebar, source: "sidebar", reason: "", placement };
    } else if (placement) {
      // 其它显式 placement（侧边对话等）不认侧边栏，和原来的行为一致。
      return none("other-placement", placement.slice(0, 32));
    }
    const legacy = codexPlusUsageValidThreadId(codexPlusUsageLegacyThreadId());
    if (legacy) return { id: legacy, source: "legacy", reason: "", placement };
    return none("no-thread-id", placement);
  }

  function codexPlusUsageThreadId(card) {
    return codexPlusUsageResolveThread(card).id;
  }

  function orbitDiagnosticStatus(value) {
    return typeof value === "string" && /^[a-z_]{1,32}$/i.test(value) ? value : "invalid";
  }

  /** 同一原因每个页面生命周期只记一次。 */
  function codexPlusUsageDiagnoseOnce(event, key, detail) {
    const seen = codexPlusUsageState.diagnosed;
    const fullKey = `${event}:${key}`;
    if (seen.has(fullKey) || seen.size >= codexPlusUsageDiagnosticLimit) return;
    seen.add(fullKey);
    try {
      if (detail && "errorName" in detail && (typeof detail.errorName !== "string" ||
          !/^[A-Za-z]{0,32}Error$/.test(detail.errorName))) detail = { ...detail, errorName: "Error" };
      Promise.resolve(codexPlusUsageHost.diagnose(event, detail)).catch(() => {});
    } catch (_) {
      // 诊断失败不能影响状态栏本身。
    }
  }

  /** 挂载失败时的 DOM 快照：只记数量和布尔值，不记会话 id 与内容。 */
  function codexPlusUsageDomProbe() {
    const count = (selector) => {
      try {
        return document.querySelectorAll(selector).length;
      } catch (_) {
        return -1;
      }
    };
    return {
      surfaceVariant: count(codexPlusUsageCardSelector),
      composerRoot: count("[data-codex-composer-root]"),
      conversationMarker: count("[data-above-composer-conversation-id]"),
      legacyChrome: count(".composer-surface-chrome"),
      layoutRoot: count('[class*="_ComposerLayoutRoot_"]'),
      editors: count('.ProseMirror[contenteditable="true"]'),
      sidebarRows: count("[data-app-action-sidebar-thread-id]"),
      sidebarSelected: count('[data-app-action-sidebar-thread-selected="true"]'),
      currentSessionKnown: !!codexPlusUsageLegacyThreadId(),
    };
  }

  function codexPlusUsageVisibleEditor() {
    return [...document.querySelectorAll('.ProseMirror[contenteditable="true"]')]
      .some((editor) => codexPlusUsageVisible(editor) && !editor.closest("[data-codex-plus-ext]"));
  }

  /**
   * 把挂载结果写进诊断日志（issue #2753：同样设置 Windows 有、Mac 没有，用户侧无从排查）。
   *   - 页面上有输入框却找不到卡片、或找到卡片却认不出会话 → usage_statusline_mount_missing；
   *   - 走了旧版兜底才挂上 → usage_statusline_fallback_mount，方便确认用户是旧版 Codex。
   * 首页、新会话草稿、没有输入框的页面本来就不显示，不记。
   */
  function codexPlusUsageReportPlacement(found, thread) {
    let event = "";
    let detail = null;
    if (!found) {
      if (!codexPlusUsageVisibleEditor()) return;
      event = "usage_statusline_mount_missing";
      detail = { reason: "no-composer-card" };
    } else if (!thread?.id) {
      const reason = thread?.reason || "no-thread-id";
      if (reason === "home" || reason === "draft") return;
      event = "usage_statusline_mount_missing";
      detail = { reason, card: found.source, placement: thread?.placement || "" };
    } else if (found.source !== "surface-variant" || thread.source === "legacy") {
      event = "usage_statusline_fallback_mount";
      detail = { card: found.source, thread: thread.source };
    } else {
      return;
    }
    codexPlusUsageDiagnoseOnce(event, Object.values(detail).join("|"), { ...detail, dom: codexPlusUsageDomProbe() });
  }

  /** 旧版 Codex 的 rollout 可能缺窗口或轮 id：照样显示（对应项为 --），只记一次缺了什么。 */
  function codexPlusUsageNoteDataGaps(events) {
    if (!Array.isArray(events) || !events.length) return;
    const latest = events[events.length - 1] || {};
    const missing = [];
    if (!(Number(latest.context_window) > 0)) missing.push("context_window");
    if (!events.some((item) => typeof item?.turn_id === "string" && item.turn_id)) missing.push("turn_id");
    if (!events.some((item) => Number.isFinite(Date.parse(item?.t)))) missing.push("t");
    if (!missing.length) return;
    codexPlusUsageDiagnoseOnce("usage_statusline_data_partial", missing.join(","), { missing, events: events.length });
  }

  /**
   * 状态栏放在哪：main.js 经公开的 composer.below 插槽登记了容器时放进卡片所在输入框的那个容器，
   * 否则（插槽还没画出来、旧版页面）紧跟在输入卡片后面。
   */
  function codexPlusUsageSlotHost(card) {
    const root = card?.closest?.("[data-codex-composer-root]");
    if (!root) return null;
    for (const container of codexPlusUsageState.slotHosts || []) {
      if (container.isConnected && root.contains(container)) return container;
    }
    return null;
  }

  function codexPlusUsageNodePlaced(node, card) {
    if (!node?.isConnected) return false;
    const host = codexPlusUsageSlotHost(card);
    return host ? node.parentElement === host : node.previousElementSibling === card;
  }

  function codexPlusUsageEnsureNode(card) {
    const host = card?.parentElement;
    if (!host) return null;
    let node = codexPlusUsageState.node;
    if (codexPlusUsageNodePlaced(node, card)) return node;
    if (!node) {
      node = document.createElement("div");
      node.id = codexPlusUsageStatusLineId;
      if (!codexPlusUsageState.showBottom) node.style.display = "none";
      node.className = "orbit-usage";
      node.setAttribute("data-codex-plus-ext", codexPlusUsageOwner);
      node.setAttribute("role", "status");
      codexPlusUsageState.node = node;
    }
    const slotHost = codexPlusUsageSlotHost(card);
    if (slotHost) slotHost.appendChild(node);
    else card.insertAdjacentElement("afterend", node);
    return node;
  }

  function codexPlusUsageHide() {
    const node = codexPlusUsageState.node;
    if (node) {
      codexPlusUsageState.parts?.context.cancelCompact();
      codexPlusUsageState.parts?.context.gauge.close();
      // 只切属性、不摘节点：新会话在第一条 token 事件写出前会反复走空数据路径，
      // 每秒增删一次节点既浪费又会让 Codex 的 MutationObserver 空转。
      node.dataset.hidden = "true";
    }
    codexPlusUsageState.lastFingerprint = "";
  }

  function codexPlusUsageShow(node) {
    if (node.dataset.hidden !== "true") return;
    node.dataset.hidden = "false";
    codexPlusUsageState.lastFingerprint = "";
  }

  function codexPlusUsageSchedule(delay) {
    if (!codexPlusUsageState.running) return;
    clearTimeout(codexPlusUsageState.timer);
    codexPlusUsageState.timer = window.setTimeout(codexPlusUsageTick, delay);
  }

  /** 开关就是拓展本身：拓展启用（装上）时显示，停用 / 卸下时撤掉。 */
  function codexPlusUsageEnabled() {
    return codexPlusUsageState.running;
  }

  /** 挂载与取数分开：切换时先恢复栏位，网络请求只更新数值。 */
  function codexPlusUsageSyncPlacement() {
    const enabled = codexPlusUsageEnabled();
    const found = enabled ? codexPlusUsageComposerCard() : null;
    const card = found?.card || null;
    const thread = codexPlusUsageResolveThread(card);
    if (enabled) codexPlusUsageReportPlacement(found, thread);
    const threadId = thread.id;
    if (!card) {
      codexPlusUsageState.above?.remove();
      codexPlusUsageHide();
      codexPlusUsageState.threadId = "";
      codexPlusUsageState.liveRequest = null;
      codexPlusUsageState.samples = [];
      codexPlusUsageState.turnClock = null;
      codexPlusUsageState.compactTurns.clear();
      return null;
    }
    const state = codexPlusUsageState;
    if (!state.above) {
      state.above = document.createElement("div");
      state.above.className = "orbit-usage";
      state.above.id = "orbit-request";
      state.above.dataset.codexPlusExt = codexPlusUsageOwner;
    }
    const root = card.closest("[data-codex-composer-root]") || card;
    const slot = [...state.aboveHosts].find(c => c.isConnected && c.closest("[data-codex-plus-ui-slot]")?.nextElementSibling === root);
    if (state.showRequest) {
      if (slot && state.above.parentElement !== slot) slot.append(state.above);
      if (!slot && state.above.nextElementSibling !== root) root.before(state.above);
    }
    const changed = codexPlusUsageState.threadId !== threadId
      || !codexPlusUsageState.node?.isConnected
      || !codexPlusUsageNodePlaced(codexPlusUsageState.node, card);
    const node = codexPlusUsageEnsureNode(card);
    if (!node) return null;
    if (changed) {
      if (codexPlusUsageState.threadId !== threadId) {
        state.turnClock = null;
        state.liveRequest = null;
        state.samples = [];
        void remixRestoreTurnTime(threadId);
        codexPlusUsageState.compactTurns.clear();
        if (state.parts) codexPlusUsageOpenPopover(node,"",false);
      }
      codexPlusUsageState.threadId = threadId;
      codexPlusUsageState.failures = 0;
      codexPlusUsageState.lastFingerprint = "";
    }
    if (!threadId) {
      if (!state.parts) codexPlusUsageBuild(node);
      if (node.dataset.hidden !== "true") codexPlusUsageHide();
      if (changed) codexPlusUsageRenderRelay();
      return null;
    }
    codexPlusUsageShow(node);
    codexPlusUsageRender(codexPlusUsageSnapshot(codexPlusUsageState.cache.get(threadId)));
    if (changed) codexPlusUsageRenderRelay();
    codexPlusUsageRenderTurnUsage(threadId);
    if (changed) {
      void codexPlusUsageRefreshTurnUsage(threadId);
    }
    return { card, threadId, changed };
  }

  /**
   * Codex 会随滚动重建消息节点。这里只同步轻量 DOM 并复用历史缓存；公开的
   * ctx.onScan 调它，不能把整份 `/thread-usage-history` 带进高频扫描。
   */
  function codexPlusUsageSyncDom() {
    if (!codexPlusUsageState.running) return null;
    const placement = codexPlusUsageSyncPlacement();
    const threadId = placement?.threadId || codexPlusUsageState.threadId;
    if (!threadId) return placement;
    codexPlusUsageRenderTurnUsage(threadId);
    if (!codexPlusUsageTurnUsageCurrent(threadId)) {
      void codexPlusUsageRefreshTurnUsage(threadId);
    }
    return placement;
  }

  /** 轮次结束后只补轻量尾部；当前会话仍以 composer / 可见 assistant 为准。 */
  function codexPlusUsageNoteTurnCompleted(threadId) {
    if (!codexPlusUsageState.running) return;
    const placement = codexPlusUsageSyncPlacement();
    const current = placement?.threadId || codexPlusUsageState.threadId;
    if (!current) return;
    const completed = codexPlusUsageValidThreadId(threadId);
    if (completed && completed !== current) return;
    void codexPlusUsageRefreshLiveTurnUsage(current);
  }

  // 只匹配同会话中起止边界都吻合的唯一请求。缺首字、没有用量都不是压缩证据。
  function orbitCompactionRequest(requests, start, end) {
    if (!Number.isSafeInteger(start) || start <= 0) return null;
    let match;
    for (const r of requests) {
      if (!r.id) continue;
      const at = r.startedAtMs ?? (r.timestampMs - r.durationMs);
      if (!Number.isFinite(at) || at < start - remixLogSkewMs || at > start + 1000) continue;
      if (end != null && (!r.success || r.state === "running" || !Number.isFinite(r.timestampMs) ||
          !(at < end && r.timestampMs > start && r.timestampMs > at)
          || r.timestampMs < end - 1000 || r.timestampMs > end + remixLogSkewMs)) continue;
      if (match && match.id !== r.id) return null;
      match ??= r;
    }
    return match;
  }

  function orbitRememberCompactions(threadId, ranges) {
    const state = codexPlusUsageState;
    const previous = state.cache.get(threadId);
    const compactions = new Map((previous?.compactions || []).map(c => [c.start,c]));
    let changed = false;
    for (const {start,end} of ranges) {
      if (!Number.isSafeInteger(start) || start <= 0 || !Number.isSafeInteger(end) || end <= start ||
          compactions.get(start)?.end === end) continue;
      compactions.set(start,{start,end});
      changed = true;
    }
    if (!changed) return;
    // 完成事件和网关记录都可能先到。补齐证据后重新核对已显示的请求。
    codexPlusUsageRemember(threadId,{threadId,events:[],...previous,
      compactions:[...compactions.values()].sort((a,b)=>a.end-b.end).slice(-100)});
    if (threadId === state.threadId) {
      codexPlusUsageRenderRelay();
      codexPlusUsageRender(codexPlusUsageSnapshot(state.cache.get(threadId)));
    }
  }

  async function orbitReadCompactions(threadId, check, latest) {
    if (!codexPlusUsageHost.rolloutCompactions || !latest || check.pending || latest <= check.through ||
        Date.now() < check.retryAt) return;
    check.pending = true;
    // 新请求完成时才增量核对；刚写入的请求下一拍再查一次，避免漏掉迟到的完成事件。
    const through = Date.now() - codexPlusUsageActiveIntervalMs;
    try {
      const ranges = await codexPlusUsageHost.rolloutCompactions(threadId);
      if (!codexPlusUsageState.running || codexPlusUsageState.cache.get(threadId)?.compactionCheck !== check) return;
      check.through = Math.min(latest,through);
      if (Array.isArray(ranges)) orbitRememberCompactions(threadId,ranges);
    } catch (error) {
      check.retryAt = Date.now() + 30000;
      codexPlusUsageDiagnoseOnce("usage_compactions_failed",error?.name,{errorName:error?.name});
    } finally {
      check.pending = false;
    }
  }

  function codexPlusUsageRemember(threadId, update) {
    const bundle = Array.isArray(update) ? { events: update } : update;
    if (!bundle) return;
    const previous = codexPlusUsageState.cache.get(threadId);
    const incomingRequests = Array.isArray(bundle.requests)
      ? bundle.requests.filter(request => codexPlusUsageValidThreadId(request.threadId) === threadId)
        .map(request => ({...request,threadId,compaction:false})).sort((a,b) => b.timestampMs - a.timestampMs)
      : [];
    const compactions = bundle.compactions ?? previous?.compactions ?? [];
    if (compactions.length && incomingRequests.length) {
      const ids = new Set();
      for (const {start,end} of compactions) {
        const match = orbitCompactionRequest(incomingRequests,start,end);
        if (match) ids.add(match.id);
      }
      for (const r of incomingRequests) r.compaction = ids.has(r.id);
    }
    // 请求完成事件和 request-log 落盘不是同一时刻。临时空结果或读取失败时保留
    // 本会话最近一组可计算的速度样本，避免轮次刚结束时 TPS 跳成 `--`。
    const old = previous?.requests || [];
    const requests = incomingRequests.length && (incomingRequests.length !== old.length ||
      incomingRequests.some((r,i) => {
        const prev = old[i];
        return r.id !== prev.id || r.success !== prev.success || r.model !== prev.model || r.stream !== prev.stream
          || r.state !== prev.state || r.compaction !== prev.compaction || r.statusCode !== prev.statusCode || r.autoRetries !== prev.autoRetries
          || r.relayName !== prev.relayName || r.relayId !== prev.relayId
          || r.startedAtMs !== prev.startedAtMs || r.timestampMs !== prev.timestampMs || r.attempts !== prev.attempts
          || r.durationMs !== prev.durationMs || r.firstTokenMs !== prev.firstTokenMs
          || r.usage?.inputTokens !== prev.usage?.inputTokens || r.usage?.outputTokens !== prev.usage?.outputTokens
          || r.usage?.cachedTokens !== prev.usage?.cachedTokens || r.usage?.cachedKnown !== prev.usage?.cachedKnown
          || r.usage?.cachedTokensKnown !== prev.usage?.cachedTokensKnown;
      })) ? incomingRequests : old;
    if (requests !== old) {
      for (const [index,r] of requests.entries()) {
        if (!r.success || !r.usage || r.compaction) continue;
        const baseline = remixBaseline(requests,r,index+1);
        r.useCall = !r.stream || r.attempts > 1 || !remixCanMeasureDecode(r.usage.outputTokens,r.durationMs,r.firstTokenMs,baseline);
      }
    }
    const ledger = codexPlusUsageState.tokenUsage.get(threadId);
    if (requests !== old || ledger?.version !== previous?.timingVersion) remixTurnTiming(ledger, requests, threadId);
    codexPlusUsageState.cache.delete(threadId);
    const compactionCheck = previous?.compactionCheck ?? {through:0,retryAt:0};
    codexPlusUsageState.cache.set(threadId, { ...bundle, requests, compactions, compactionCheck,
      timingVersion:ledger?.version, events: bundle.events.length ? bundle.events.slice(-24) : previous?.events || [] });
    if (codexPlusUsageState.cache.size > 32) {
      codexPlusUsageState.cache.delete(codexPlusUsageState.cache.keys().next().value);
    }
    void orbitReadCompactions(threadId,compactionCheck,requests.find(r => r.success)?.timestampMs);
  }

  /** 只观察输入框结构和会话标识，忽略状态栏自身的写入，避免自喂循环。 */
  function codexPlusUsageObserve() {
    if (!document.body || typeof MutationObserver !== "function") return;
    // 旧版 Codex 没有前三个标记，输入框结构变化只能靠旧类名感知（issue #2753）。
    const selector = `[data-codex-composer-root], ${codexPlusUsageCardSelector}, [data-above-composer-conversation-id], ${codexPlusUsageLegacyCardSelector}`;
    codexPlusUsageState.observer = new MutationObserver((records) => {
      const relevant = records.some((record) => {
        if (record.target?.closest?.("[data-codex-plus-ext]")) return false;
        if (record.type === "attributes") return true;
        return [...record.addedNodes, ...record.removedNodes].some((node) =>
          node.nodeType === 1 && !node.matches?.("[data-codex-plus-ext]")
          && (node.matches?.(selector) || node.querySelector?.(selector)));
      });
      if (!relevant) return;
      const placement = codexPlusUsageSyncPlacement();
      if (placement?.changed) codexPlusUsageSchedule(0);
    });
    codexPlusUsageState.observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "data-above-composer-conversation-id", "data-composer-placement",
        "data-app-shell-active-page", "data-codex-inactive-chat-pane",
        "data-app-action-sidebar-thread-selected", "data-app-action-sidebar-thread-id",
        // 旧版侧边栏用 active / aria-current 标当前行。
        "data-app-action-sidebar-thread-active", "aria-current",
      ],
    });
  }

  async function codexPlusUsageRefresh(threadId) {
    if (codexPlusUsageState.inFlight) return null;
    codexPlusUsageState.inFlight = true;
    try {
      // ctx.call 遇到 status: "failed" 会 reject，和桥接出错一样按失败计数。
      const [result, requestLog] = await Promise.all([
        codexPlusUsageHost.call("/thread-usage-live", { session_id: threadId }),
        codexPlusUsageHost.call("/request-log/recent", { limit: 100 }).catch((e) => {
          codexPlusUsageDiagnoseOnce("usage_request_log_failed",e.name,{errorName:e.name});
          return null;
        }),
      ]);
      if (!codexPlusUsageState.running) return null;
      codexPlusUsageState.failures = 0;
      const requests = requestLog?.status === "ok" && Array.isArray(requestLog.entries)
        ? requestLog.entries
        : [];
      if (result?.status !== "ok" || !Array.isArray(result.events)) {
        // 错误正文可能包含本机文件路径或请求内容。
        const status = orbitDiagnosticStatus(result?.status);
        codexPlusUsageDiagnoseOnce("usage_statusline_data_unavailable", status, { status });
        return { threadId, events: [], requests };
      }
      codexPlusUsageNoteDataGaps(result.events);
      codexPlusUsageMergeLiveTurnUsage(threadId, result.events);
      return { threadId, events: result.events, requests };
    } finally {
      codexPlusUsageState.inFlight = false;
    }
  }

  async function codexPlusUsageTick() {
    if (!codexPlusUsageState.running) return;
    if (!codexPlusUsageEnabled()) {
      codexPlusUsageHide();
      codexPlusUsageSchedule(codexPlusUsageIdleIntervalMs);
      return;
    }
    // 页面不可见时不拉数据，但保留轮询，切回来下一拍就会刷新。
    if (document.hidden) {
      codexPlusUsageSchedule(codexPlusUsageIdleIntervalMs);
      return;
    }
    const placement = codexPlusUsageSyncPlacement();
    if (!placement) {
      codexPlusUsageSchedule(codexPlusUsageIdleIntervalMs);
      return;
    }
    const { threadId } = placement;
    // 即使界面没有变化、没有触发 onScan，失败的历史读取到期后也有机会恢复。
    if (!codexPlusUsageTurnUsageCurrent(threadId)) void codexPlusUsageRefreshTurnUsage(threadId);
    if (codexPlusUsageState.inFlight) {
      codexPlusUsageSchedule(codexPlusUsageActiveIntervalMs);
      return;
    }
    let update = null;
    try {
      update = await codexPlusUsageRefresh(threadId);
    } catch (error) {
      if (codexPlusUsageState.threadId === threadId) codexPlusUsageState.failures += 1;
      if (codexPlusUsageState.failures === codexPlusUsageFailureLimit) {
        codexPlusUsageDiagnoseOnce("usage_statusline_bridge_failed", "bridge", { errorName: error?.name });
      }
    }
    if (!codexPlusUsageState.running) return;
    codexPlusUsageRemember(threadId, update);
    const current = codexPlusUsageSyncPlacement();
    if (!current || current.threadId !== threadId) {
      codexPlusUsageSchedule(current ? 0 : codexPlusUsageIdleIntervalMs);
      return;
    }
    const snapshot = codexPlusUsageSnapshot(codexPlusUsageState.cache.get(threadId));
    if (snapshot) {
      codexPlusUsageRender(snapshot);
      codexPlusUsageRenderTurnUsage(threadId);
      // 刚有事件说明本轮在跑，加密轮询；本轮已经结束就拉长间隔。
      const running = codexPlusUsageState.turnClock?.ended === false || codexPlusUsageState.liveRequest;
      codexPlusUsageSchedule(snapshot.stale && !running ? codexPlusUsageIdleIntervalMs : codexPlusUsageActiveIntervalMs);
      return;
    }
    if (codexPlusUsageState.failures >= codexPlusUsageFailureLimit) {
      // 桥接连续失败仍保留栏位与最近读数，只降低取数频率。
      codexPlusUsageSchedule(30000);
      return;
    }
    // 会话已经确定、只是还没写出 token 事件（新会话第一轮）：先显示占位符，
    // 用较慢的间隔等第一条数据，避免空转。
    codexPlusUsageRender(null);
    codexPlusUsageRenderTurnUsage(threadId);
    codexPlusUsageSchedule(codexPlusUsageWarmupIntervalMs);
  }

  /**
   * 观察与轮询随拓展装卸（main.js 的 ctx.effect）：装上时开始，停用 / 热重载时停下并摘掉状态栏与样式，
   * 没装着时什么也不跑。热重载会重新执行本文件，旧实例的状态随旧作用域丢掉。
   */
  function startCodexPlusUsageStatusLine() {
    if (codexPlusUsageState.running) return;
    codexPlusUsageState.running = true;
    codexPlusUsageInstallStyle();
    if (!codexPlusUsageState.observer) codexPlusUsageObserve();
    codexPlusUsageSyncDom();
    codexPlusUsageSchedule(600);
  }

  /** 立即重新挂载、取一次数（插槽容器变了时由 main.js 调）。 */
  function syncCodexPlusUsageStatusLine() {
    codexPlusUsageSyncDom();
    codexPlusUsageSchedule(0);
  }

  function stopCodexPlusUsageStatusLine() {
    codexPlusUsageState.running = false;
    codexPlusUsageState.parts?.cleanup?.();
    clearTimeout(codexPlusUsageState.timer);
    codexPlusUsageState.timer = 0;
    codexPlusUsageState.observer?.disconnect();
    codexPlusUsageState.observer = null;
    // 把节点整个摘掉：留一个隐藏节点等于每次重载多挂一个。
    codexPlusUsageState.node?.remove();
    codexPlusUsageState.above?.remove();
    codexPlusUsageState.above = null;
    codexPlusUsageState.node = null;
    codexPlusUsageState.parts = null;
    codexPlusUsageState.lastFingerprint = "";
    codexPlusUsageState.cache.clear();
    codexPlusUsageState.lastSnapshot = null;
    codexPlusUsageState.liveRequest = null;
    codexPlusUsageState.turnClock = null;
    codexPlusUsageState.turnUsage.clear();
    codexPlusUsageState.turnUsageInFlight.clear();
    codexPlusUsageState.turnUsageLiveInFlight.clear();
    codexPlusUsageState.tokenUsage.clear();
    codexPlusUsageState.compactTurns.clear();
    codexPlusUsageState.tokenScope = "session";
    document.querySelectorAll("[data-orbit-turn-usage]").forEach((node) => node.remove());
    document.getElementById(codexPlusUsageStyleId)?.remove();
  }
