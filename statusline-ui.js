  const codexPlusUsageSvgNs = "http://www.w3.org/2000/svg";

  function codexPlusUsageText() {
    const language = (document.documentElement?.lang || navigator.language || "").toLowerCase();
    return language.startsWith("zh")
      ? {
        speed: (value) => `${value} tok/s`,
        cache: (value) => `缓存命中 ${value}`,
        context: (value) => value,
        minutesAgo: (n) => `${n} 分钟前`,
        hoursAgo: (n) => `${n} 小时前`,
        daysAgo: (n) => `${n} 天前`,
        aria: "用量状态栏",
        turnUsageTitle: (usage) => [
          remixOutputLabel(usage.total),
          `输入 ${codexPlusUsageFormatCompact(usage.input)} · 缓存 ${codexPlusUsageFormatCompact(usage.cached)}`,
          `输出 ${codexPlusUsageFormatCompact(usage.output)}` + (usage.reasoning > 0 ? ` · 推理 ${codexPlusUsageFormatCompact(usage.reasoning)}` : ""),
        ].join("\n"),
      }
      : {
        speed: (value) => `${value} tok/s`,
        cache: (value) => `cache hit ${value}`,
        context: (value) => value,
        minutesAgo: (n) => `${n}m ago`,
        hoursAgo: (n) => `${n}h ago`,
        daysAgo: (n) => `${n}d ago`,
        aria: "Usage status line",
        turnUsageTitle: (usage) => [
          remixOutputLabel(usage.total),
          `Input ${codexPlusUsageFormatCompact(usage.input)} · Cached ${codexPlusUsageFormatCompact(usage.cached)}`,
          `Output ${codexPlusUsageFormatCompact(usage.output)}` + (usage.reasoning > 0 ? ` · Reasoning ${codexPlusUsageFormatCompact(usage.reasoning)}` : ""),
        ].join("\n"),
      };
  }

  function codexPlusUsageFormatNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0
      ? Math.round(number).toLocaleString(document.documentElement?.lang || navigator.language || undefined)
      : "--";
  }

  const orbitTokenUnits = ["", "K", "M", "B", "T"];
  function codexPlusUsageFormatCompact(value) {
    if (!Number.isFinite(value) || value < 0) return "--";
    const count = Math.round(value);
    if (count < 1000) return String(count);
    let unit = 1, scale = 1000;
    while (unit < orbitTokenUnits.length - 1 && count >= scale * 1000) {
      unit++;
      scale *= 1000;
    }
    // 在原始数量上取整，避免 999,950 被格式化为 1000K。
    const precision = count < 10 * scale ? 100 : 10;
    const rounded = Math.round(count / (scale / precision)) / precision;
    if (rounded === 1000 && unit + 1 < orbitTokenUnits.length) return `1${orbitTokenUnits[unit + 1]}`;
    return `${rounded}${orbitTokenUnits[unit]}`;
  }

  function orbitTokenPair(value, capacity) {
    return `${codexPlusUsageFormatCompact(value)} / ${codexPlusUsageFormatCompact(capacity)}`;
  }

  function remixOutputLabel(value, estimated = false) {
    if (!Number.isFinite(value) || value < 0) return "--";
    return `${estimated ? "≈" : ""}${codexPlusUsageFormatCompact(value)} tok`;
  }

  function orbitTokenReadout(node, value, estimated) {
    const label = remixOutputLabel(value, estimated);
    node.textContent = label;
    if (node.title) node.removeAttribute("title");
    // 读屏保留原数，避免把 K、M 当作普通字母朗读。
    node.setAttribute("aria-label", label === "--" ? label : `${estimated ? "≈" : ""}${codexPlusUsageFormatNumber(value)} tok`);
  }

  /** 描边图标，尺寸与颜色都跟随文字，避免在浅色主题下露白。 */
  function codexPlusUsageIcon(shapes, size = 24) {
    const svg = document.createElementNS(codexPlusUsageSvgNs, "svg");
    svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
    svg.setAttribute("width", "13");
    svg.setAttribute("height", "13");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", size === 24 ? "2" : "1.4");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const created = shapes.map((shape) => {
      const node = document.createElementNS(codexPlusUsageSvgNs, shape.tag);
      Object.entries(shape.attrs).forEach(([key, value]) => node.setAttribute(key, value));
      svg.appendChild(node);
      return node;
    });
    return { svg, created };
  }

  // 底栏使用 Lucide Circle、Gauge、Database（许可见 assets/lucide-LICENSE.txt）。
  function codexPlusUsageRingIcon() {
    const circle = { cx: "12", cy: "12", r: "10" };
    const icon = codexPlusUsageIcon([
      { tag: "circle", attrs: { ...circle, "stroke-opacity": ".3" } },
      { tag: "circle", attrs: { ...circle, pathLength: "100", "stroke-dasharray": "0 100", "stroke-linecap": "butt", transform: "rotate(-90 12 12)" } },
    ]);
    return { svg: icon.svg, ring: icon.created[1] };
  }

  function orbitUpdateContextIcon(part, percent, label) {
    const fill = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
    const dash = `${fill.toFixed(2)} 100`;
    part.ring.setAttribute("stroke-dasharray", dash);
    part.titleIcon.lastElementChild.setAttribute("stroke-dasharray", dash);
    if (part.gaugeLabel.textContent !== label) part.gaugeLabel.textContent = label;
  }

  function orbitBuildGauge(part, sheet) {
    const controls = document.createElement("div");
    controls.className = "orbit-controls";
    controls.append(...sheet.children);
    const gauge = document.createElement("div");
    gauge.className = "orbit-gauge";
    gauge.setAttribute("aria-hidden", "true");
    part.gaugeLabel = document.createElement("strong");
    gauge.append(part.gaugeLabel);
    part.gauge = orbitBuildContextVial(gauge);
    sheet.classList.add("orbit-instrument");
    sheet.append(gauge, controls);
  }

  function codexPlusUsageItem(node, key, label, icon) {
    const group = document.createElement("div");
    group.className = "codex-plus-usage-group";
    group.dataset.usage = key;
    const item = document.createElement("button");
    item.type = "button";
    item.className = "codex-plus-usage-item";
    item.dataset.usage = key;
    item.setAttribute("aria-expanded", "false");
    item.setAttribute("aria-label", label);
    item.appendChild(icon);
    const value = document.createElement("span");
    value.className = "codex-plus-usage-value";
    value.textContent = "--";
    item.appendChild(value);
    const popover = document.createElement("div");
    popover.className = "codex-plus-usage-popover";
    popover.id = `${codexPlusUsageStatusLineId}-${key}-details`;
    item.setAttribute("aria-controls", popover.id);
    popover.hidden = true;
    popover.setAttribute("role", "dialog");
    const title = document.createElement(key === "relay" ? "div" : "button");
    title.className = "codex-plus-usage-popover-title";
    title.id = `${popover.id}-title`;
    popover.setAttribute("aria-labelledby", title.id);
    const titleLabel = document.createElement("span");
    titleLabel.className = "codex-plus-usage-title-label";
    const titleIcon = icon.cloneNode(true);
    titleIcon.setAttribute("aria-hidden", "true");
    const titleText = document.createElement("span");
    titleText.textContent = label;
    titleLabel.append(titleIcon, titleText);
    const titleValue = document.createElement("span");
    titleValue.className = "codex-plus-usage-title-value";
    title.append(titleLabel, titleValue);
    const rule = document.createElement("div");
    rule.className = "codex-plus-usage-title-rule";
    rule.setAttribute("aria-hidden", "true");
    popover.append(title, rule);
    group.append(item, popover);
    node.appendChild(group);
    return { group, item, value, label, popover, title, titleLabel: titleText, titleIcon, titleValue };
  }

  function codexPlusUsagePopoverRow(popover, label) {
    const row = document.createElement("div");
    row.className = "codex-plus-usage-row";
    const name = document.createElement("span");
    name.textContent = label;
    const value = document.createElement("strong");
    value.textContent = "--";
    row.append(name, value);
    popover.appendChild(row);
    return value;
  }

  function orbitBindReading(value, unit) {
    const number = document.createElement("span");
    const suffix = document.createElement("span");
    suffix.className = "orbit-unit";
    suffix.textContent = ` ${unit}`;
    value.replaceChildren(number, suffix);
    return (text, showUnit = true) => {
      if (number.textContent !== text) number.textContent = text;
      if (suffix.hidden === showUnit) suffix.hidden = !showUnit;
    };
  }

  function orbitUpdateContextRows(part, reading, threshold, pending, message) {
    const used = reading?.contextTokens;
    const size = reading?.modelContextWindow;
    const available = size > 0 && Number.isFinite(used) && used >= 0;
    const amount = available ? orbitTokenPair(used,size) : "--";
    part.titleValue.textContent = amount;
    part.titleValue.title = available ? "" : "暂无上下文记录";
    part.gauge?.update(reading);
    part.threshold(threshold, pending, reading, message);
    return available ? `已用 ${amount} tok` : "暂无上下文记录";
  }

  function orbitBuildCompactPrompt(part, actions) {
    const {compact, edit, popover} = part;
    const controls = document.createElement("div");
    controls.className = "orbit-default-actions";
    controls.append(compact, edit);
    const prompt = document.createElement("div");
    prompt.className = "orbit-compact-prompt";
    prompt.inert = true;
    prompt.setAttribute("role", "group");
    const question = document.createElement("div");
    question.id = `${popover.id}-compact-question`;
    question.textContent = "现在压缩上下文？";
    prompt.setAttribute("aria-labelledby", question.id);
    const cancel = document.createElement("button");
    const confirm = document.createElement("button");
    cancel.type = confirm.type = "button";
    cancel.textContent = "取消";
    confirm.textContent = "确认压缩";
    prompt.append(question, cancel, confirm);
    actions.append(controls, prompt);

    const state = codexPlusUsageState;
    let pendingThread = null;
    part.cancelCompact = (restoreFocus = false) => {
      if (!pendingThread) return false;
      pendingThread = null;
      prompt.inert = true;
      controls.inert = false;
      if (restoreFocus) compact.focus({preventScroll:true});
      return true;
    };
    compact.onclick = () => {
      if (!state.threadId || !compact.isConnected || popover.hidden || compact.disabled) return;
      part.editRequest = null;
      pendingThread = state.threadId;
      controls.inert = true;
      prompt.inert = false;
      cancel.focus({preventScroll:true});
    };
    cancel.onclick = () => part.cancelCompact(true);
    confirm.onclick = () => {
      const id = pendingThread;
      if (!part.cancelCompact()) return;
      if (!state.running || !compact.isConnected || popover.hidden || id !== state.threadId ||
          compact.disabled || state.compacting.has(id)) return;
      codexPlusUsageOpenPopover(state.node, "");
      part.item.focus({preventScroll:true});
      state.compactTurns.delete(id);
      void codexPlusUsageCompact(id);
    };
  }

  async function orbitEditContext(part) {
    const state = codexPlusUsageState;
    const {threadId} = state;
    if (!threadId || part.edit.disabled || part.editRequest || part.popover.hidden) return;
    if (codexPlusUsageHost.selection()?.threadId !== threadId) {
      const request = part.editRequest = codexPlusUsageHost.refreshContext();
      const message = await request;
      if (part.editRequest !== request) return;
      part.editRequest = null;
      if (!state.running || threadId !== state.threadId || !part.edit.isConnected || part.popover.hidden) return;
      if (message) return codexPlusUsageHost.toast(message, "warn");
    }
    codexPlusUsageOpenPopover(state.node, "");
    codexPlusUsageHost.edit(part.item);
  }

  function orbitClosePopover(part, animate) {
    const {popover} = part;
    // 立即停止交互，保留试管和展开的明细直到最后一帧。
    popover.inert = animate;
    popover.hidden = true;
    const exit = animate && popover.getAnimations?.().find(a => a.transitionProperty === "display");
    part.exit = exit;
    const finish = () => {
      if (part.exit !== exit) return;
      part.exit = null;
      popover.inert = false;
      part.gauge?.close();
      if (part.billing) part.billing.open = false;
    };
    if (exit) exit.finished.then(finish, finish);
    else finish();
  }

  function codexPlusUsageOpenPopover(node, key, animate = true) {
    const {parts, above} = codexPlusUsageState;
    for (const group of [...node.children, ...above.children]) {
      const name = group.dataset.usage;
      const part = parts[name];
      const {item, popover} = part;
      if (name !== key || !popover.hidden) {
        // 切换胶囊或会话时，连同还在收起的面板一起让位。
        const immediate = !animate || (key !== "" && name !== key);
        if (popover.hidden && !(part.exit && immediate)) continue;
        item.setAttribute("aria-expanded", "false");
        if (name === "context") {
          part.editRequest = null;
          part.cancelCompact();
        }
        orbitClosePopover(part, !immediate);
        continue;
      }
      part.exit = null;
      if (key === "relay") orbitFitRequestPanel(part);
      popover.inert = false;
      popover.hidden = false;
      item.setAttribute("aria-expanded", "true");
      if (key === "context") {
        part.gauge.open();
        void codexPlusUsageHost.refreshContext?.();
      }
      if (part.trend) remixOpenTrend(part);
      if (key === "relay") {
        codexPlusUsageRenderRelay();
        part.list.scrollTop = 0;
      }
      if (key === "speed") {
        remixRenderTurnTime();
        if (!codexPlusUsageState.turnClock?.ended) void remixRestoreTurnTime(codexPlusUsageState.threadId);
      }
    }
  }

  /** DOM 只建一次；之后每轮只改文本与环长，避免每秒重建节点触发扫描。 */
  function codexPlusUsageBuild(node) {
    node.textContent = "";
    const ring = codexPlusUsageRingIcon();
    const parts = {
      speed: codexPlusUsageItem(node, "speed", "speed", codexPlusUsageIcon([
        { tag: "path", attrs: { d: "m12 14 4-4" } },
        { tag: "path", attrs: { d: "M3.34 19a10 10 0 1 1 17.32 0" } },
      ]).svg),
      cache: codexPlusUsageItem(node, "cache", "cache", codexPlusUsageIcon([
        { tag: "ellipse", attrs: { cx: "12", cy: "5", rx: "9", ry: "3" } },
        { tag: "path", attrs: { d: "M3 5V19A9 3 0 0 0 21 19V5" } },
        { tag: "path", attrs: { d: "M3 12A9 3 0 0 0 21 12" } },
      ]).svg),
      context: codexPlusUsageItem(node, "context", "context", ring.svg),
    };
    parts.context.ring = ring.ring;
    parts.relay = orbitBuildRequestPanel(codexPlusUsageState.above);
    parts.speed.setReading = orbitBindReading(parts.speed.value, "tok/s");
    parts.speed.popover.setAttribute("aria-label", "速度统计");
    parts.speed.titleLabel.textContent = "速度统计";
    parts.speed.popoverRows = Object.fromEntries(Object.entries(remixSpeedRows[codexPlusUsageState.speedScope])
      .map(([key, [label]]) => [key, codexPlusUsagePopoverRow(parts.speed.popover, label)]));
    remixBuildView(parts.speed,"speed");
    parts.cache.popoverRows = {
      hit: codexPlusUsagePopoverRow(parts.cache.popover, "缓存命中"),
      input: codexPlusUsagePopoverRow(parts.cache.popover, "未缓存输入"),
      cached: codexPlusUsagePopoverRow(parts.cache.popover, "缓存读取"),
      output: codexPlusUsagePopoverRow(parts.cache.popover, "输出"),
    };
    const note = parts.cache.note = document.createElement("div");
    note.className = "orbit-usage-note";
    note.hidden = true;
    parts.cache.popover.append(note);
    remixBuildView(parts.cache,"cache");
    parts.cache.separator = document.createElement("span");
    parts.cache.separator.className = "codex-plus-usage-separator";
    parts.cache.separator.textContent = "·";
    parts.cache.amount = document.createElement("span");
    parts.cache.amount.className = "codex-plus-usage-value";
    parts.cache.setAmount = orbitBindReading(parts.cache.amount, "tok");
    parts.cache.item.insertBefore(parts.cache.separator, parts.cache.value);
    parts.cache.item.insertBefore(parts.cache.amount, parts.cache.separator);

    parts.context.titleLabel.textContent = "上下文";
    parts.cache.hit = document.createElement("span");
    parts.cache.value.innerHTML = '<span class="orbit-cache-label"><span>缓存</span>命中 </span>';
    parts.cache.value.append(parts.cache.hit);
    parts.context.window = document.createElement("span");
    parts.context.window.className = "orbit-window";
    parts.context.item.append(parts.context.window);
    parts.context.pending = document.createElement("span");
    parts.context.pending.className = "orbit-pending";
    parts.context.pending.dataset.pending = "true";
    const readout = document.createElement("div");
    readout.className = "orbit-readout";
    const readoutHead = document.createElement("div");
    readoutHead.className = "orbit-readout-head";
    readoutHead.textContent = "已用空间";
    readout.append(readoutHead, parts.context.titleValue);
    parts.context.popover.append(readout);
    parts.context.threshold = buildRemixThreshold(parts.context);

    const compact = document.createElement("button");
    compact.type = "button";
    compact.className = "codex-plus-usage-item codex-plus-usage-compact";
    compact.appendChild(codexPlusUsageIcon([
      { tag: "path", attrs: { d: "M3 3l4 4M3 7h4V3m6 10-4-4m0 4V9h4" } },
    ], 16).svg);
    compact.append("立即压缩");
    parts.context.compact = compact;
    const actions = document.createElement("div");
    actions.className = "orbit-actions";
    const edit = parts.context.edit = document.createElement("button");
    edit.className = "codex-plus-usage-item";
    edit.type = "button";
    edit.setAttribute("aria-haspopup","dialog");
    edit.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497zM15 5l4 4"/></svg>调节上下文';
    edit.onclick = () => orbitEditContext(parts.context);
    orbitBuildCompactPrompt(parts.context, actions);
    parts.context.popover.append(parts.context.pending, actions);
    remixBuildView(parts.context,"context");
    const inside = target => node.contains(target) || codexPlusUsageState.above.contains(target);
    const cancelPress = orbitBindRequestToggle(parts.relay.item, () => codexPlusUsageOpenPopover(node, "relay"));

    const clickHandler = (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const scopeButton = target?.closest(".codex-plus-usage-scope button");
      if (scopeButton && node.contains(scopeButton)) {
        remixSelectScope(scopeButton);
        return;
      }
      const button = target?.closest(".codex-plus-usage-item[data-usage]");
      if (button && node.contains(button)) {
        event.preventDefault();
        codexPlusUsageOpenPopover(node, button.dataset.usage);
      } else if (!inside(event.target)) {
        codexPlusUsageOpenPopover(node, "");
      }
    };
    const keyHandler = (event) => {
      if (event.key === "Escape") {
        const open = [parts.speed, parts.cache, parts.context, parts.relay].find(p => !p.popover.hidden);
        if (!open) return;
        event.stopPropagation();
        event.preventDefault();
        if (open === parts.context && open.cancelCompact(true)) return;
        codexPlusUsageOpenPopover(node, "");
        open.item.focus({preventScroll:true});
        return;
      }
      if (inside(event.target)) event.stopPropagation();
      const target = event.target instanceof Element ? event.target : null;
      if (target?.matches(".orbit-plot") && node.contains(target)) {
        if (["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) {
          event.preventDefault();
          parts[target.closest("[data-usage]").dataset.usage].step?.(event.key);
        }
        return;
      }
      if (!target?.matches(".codex-plus-usage-scope button") || !node.contains(target)) return;
      const keys = parts[target.closest("[data-usage]").dataset.usage].scopeButtons;
      let index = keys.indexOf(target);
      if (event.key === "ArrowRight" || event.key === "ArrowDown") index = (index + 1) % keys.length;
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") index = (index + keys.length - 1) % keys.length;
      else if (event.key === "Home") index = 0;
      else if (event.key === "End") index = keys.length - 1;
      else return;
      event.preventDefault();
      remixSelectScope(keys[index]);
      keys[index].focus({preventScroll:true});
    };
    document.addEventListener("click", clickHandler);
    const dismiss = event => {
      if (event.type === "blur") cancelPress();
      if (event.type === "blur" || !inside(event.target)) codexPlusUsageOpenPopover(node,"");
    };
    const resize = () => {
      if (!parts.relay.popover.hidden) orbitFitRequestPanel(parts.relay);
      for (const part of [parts.speed,parts.cache,parts.context]) {
        if (!part.popover.hidden) remixFitTrend(part);
      }
    };
    window.addEventListener("resize",resize);
    const composer = node.closest("[data-codex-composer-root]");
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
    if (composer) observer?.observe(composer);
    observer?.observe(codexPlusUsageState.above);
    for (const sheet of node.querySelectorAll(".orbit-sheet")) observer?.observe(sheet);
    window.addEventListener("blur",dismiss);
    document.addEventListener("focusin",dismiss);
    window.addEventListener("keydown", keyHandler, true);
    parts.cleanup = () => {
      codexPlusUsageOpenPopover(node, "", false);
      clearTimeout(parts.relay.clock);
      observer?.disconnect();
      document.removeEventListener("click", clickHandler);
      window.removeEventListener("blur",dismiss);
      document.removeEventListener("focusin",dismiss);
      window.removeEventListener("resize",resize);
      window.removeEventListener("keydown", keyHandler, true);
    };
    codexPlusUsageState.parts = parts;
    codexPlusUsageRenderRelay();
    return parts;
  }

  function orbitBindRequestToggle(item, toggle) {
    // 计时文案可能在按下后缩短，插槽重新挂载还会让浏览器取消随后的 click。
    let press = null;
    const cancel = () => { press = null; };
    item.onpointerdown = event => {
      if (event.pointerType !== "mouse" || event.button !== 0) return;
      press = {id:event.pointerId, thread:codexPlusUsageState.threadId, x:event.clientX, y:event.clientY};
      item.setPointerCapture(event.pointerId);
    };
    item.onpointercancel = cancel;
    item.onpointerup = event => {
      if (!press || press.id !== event.pointerId) return;
      const start = press;
      cancel();
      if (event.button !== 0 || start.thread !== codexPlusUsageState.threadId) return;
      const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4;
      if (moved && !item.contains(document.elementFromPoint(event.clientX, event.clientY))) return;
      toggle();
    };
    item.onclick = event => {
      event.stopPropagation();
      // 鼠标已在松开时处理；键盘、读屏和触摸仍沿用按钮原生激活。
      if (event.pointerType !== "mouse" || !event.detail) toggle();
    };
    return cancel;
  }

  function orbitFitRequestPanel(relay) {
    const {top,bottom} = codexPlusUsageState.above.getBoundingClientRect();
    const below = window.innerHeight - bottom;
    const flip = top < 180 && below > top;
    relay.popover.dataset.below = String(flip);
    relay.popover.style.maxHeight = `${Math.max(0, Math.floor(flip ? below : top) - 20)}px`;
  }

  function orbitRequestStamp(at, now, text) {
    if (!Number.isFinite(at) || at <= 0) return null;
    const date = new Date(at);
    if (!Number.isFinite(date.getTime())) return null;
    const pad = n => String(n).padStart(2,"0");
    const day = `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`;
    const clock = date.toTimeString().slice(0,8);
    const minutes = Math.max(1, Math.floor((now - at) / 60000));
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);
    // 跨过本地午夜后，昨天的钟点看起来会比今天的更新。
    let label;
    if (minutes < 30 && date.toDateString() === now.toDateString()) label = clock;
    else if (minutes < 60) label = text.minutesAgo(minutes);
    else if (hours < 24) label = text.hoursAgo(hours);
    else if (days < 30) label = text.daysAgo(days);
    else label = day;
    return {label, exact:`${day} ${clock}`, iso:date.toISOString()};
  }

  function orbitBuildRequestPanel(above) {
    const make = (tag, name = "", text = "") => {
      const node = document.createElement(tag);
      node.className = name;
      node.textContent = text;
      return node;
    };
    const relay = codexPlusUsageItem(above, "relay", "最近请求", make("span","codex-plus-usage-relay-dot"));
    relay.item.setAttribute("aria-haspopup","dialog");
    relay.meta = make("span","orbit-meta");
    relay.error = make("span","orbit-error");
    relay.item.append(relay.meta,relay.error);
    relay.list = make("div","orbit-request-list");
    const table = make("table");
    table.setAttribute("aria-label","当前会话最近的请求");
    const header = table.createTHead().insertRow();
    for (const [name, hint] of [
      ["时间","完成时间"], ["首字","等待首次输出，含排队和重试"],
      ["总耗时","不含工具执行"], ["TPS","每秒输出量，不含首字等待"],
    ]) {
      const th = make("th","",name);
      th.scope = "col";
      th.title = hint;
      header.append(th);
    }
    const body = table.createTBody();
    relay.rows = Array.from({length:orbitRequestLimit}, () => {
      const row = body.insertRow();
      const time = row.insertCell();
      const stamp = make("time");
      const status = make("span");
      const badge = make("span","orbit-request-badge");
      time.append(stamp,badge);
      return {row,time,stamp,status,badge,first:row.insertCell(),total:row.insertCell(),speed:row.insertCell()};
    });
    relay.empty = make("div","orbit-request-empty");
    relay.list.append(table);
    relay.billing = make("details","orbit-request-billing");
    const summary = make("summary");
    relay.provider = make("strong");
    relay.provider.onpointerenter = () => {
      const provider = relay.provider;
      provider.title = provider.scrollWidth > provider.clientWidth ? provider.textContent : "";
    };
    const chevron = codexPlusUsageIcon([{tag:"path",attrs:{d:"m6 9 6 6 6-6"}}]).svg;
    summary.append(make("span","","供应商"),relay.provider,chevron);
    relay.billing.append(summary);
    relay.multiplier = codexPlusUsagePopoverRow(relay.billing,"分组倍率");
    relay.balance = codexPlusUsagePopoverRow(relay.billing,"当前余额");
    relay.billing.ontoggle = () => {
      if (!relay.popover.hidden && relay.billing.open) codexPlusUsageRenderRelay();
    };
    relay.popover.append(relay.list,relay.empty,relay.billing);
    return relay;
  }

  function orbitScheduleRelayClock(relay, nextTickAt) {
    if (document.hidden || !relay.item.isConnected) nextTickAt = undefined;
    if (relay.nextTickAt === nextTickAt) return;
    clearTimeout(relay.clock);
    relay.nextTickAt = nextTickAt;
    if (!nextTickAt) return;
    relay.clock = window.setTimeout(() => {
      relay.nextTickAt = null;
      if (!document.hidden && relay.item.isConnected && codexPlusUsageState.parts?.relay === relay) {
        codexPlusUsageRenderRelay(true);
      }
    }, Math.max(1, Math.ceil(nextTickAt - Date.now())));
  }

  function codexPlusUsageRenderRelay(clockOnly = false) {
    const state = codexPlusUsageState;
    if (!state.showRequest) return;
    const relay = state.parts?.relay;
    if (!relay) return;
    const expanded = !clockOnly && !relay.popover.hidden;
    const view = codexPlusUsageHost.relay(state.threadId, expanded, expanded && relay.billing.open);
    orbitScheduleRelayClock(relay,view?.nextTickAt);
    const phase = view?.phase || (state.threadId ? "loading" : "idle");
    const status = view?.label || (state.threadId ? "正在同步" : "空闲");
    const medianHint = view?.measured ? `${view.count} 次完成，${view.measured} 次有首字记录` : "";
    const label = [status,view?.detail,view?.error,view?.parallel].filter(Boolean).join("，");
    const hint = [view?.error,view?.parallel].filter(Boolean).join(" · ");
    const set = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    const band = (node, value) => { if (node.dataset.band !== value) node.dataset.band = value; };
    band(relay.group,view?.band || "");
    if (relay.group.dataset.phase !== phase) relay.group.dataset.phase = phase;
    if (relay.item.title !== hint) relay.item.title = hint;
    const aria = `请求状态，${label}`;
    if (relay.item.getAttribute("aria-label") !== aria) relay.item.setAttribute("aria-label", aria);
    set(relay.value, status);
    set(relay.meta, view?.detail || "");
    set(relay.error, view?.error || "");
    if (relay.error.hidden !== !view?.error) relay.error.hidden = !view?.error;
    if (relay.popover.hidden) return;
    if (clockOnly) {
      const first = relay.rows[0];
      if (view?.liveMs != null && first.row.dataset.live === "true") set(first.total,orbitRequestTime(view.liveMs));
      return;
    }
    const rows = view?.rows || [];
    set(relay.titleLabel, rows.length ? `最近 ${rows.length} 次请求` : "最近请求");
    set(relay.titleValue, view?.measured ? `中位首字 ${orbitRequestTime(view.median)}` : "");
    band(relay.titleValue,orbitLatencyBand(view?.median));
    if (relay.titleValue.title !== medianHint) relay.titleValue.title = medianHint;
    if (relay.list.hidden !== !rows.length) relay.list.hidden = !rows.length;
    if (relay.empty.hidden !== !!rows.length) relay.empty.hidden = !!rows.length;
    if (!rows.length) set(relay.empty,phase === "loading" || phase === "unavailable" ? status : "暂无请求记录");
    const now = new Date(Date.now());
    const text = codexPlusUsageText();
    relay.rows.forEach(({row,time,stamp,status,badge,first,total,speed},index) => {
      const entry = rows[index];
      if (row.hidden !== !entry) row.hidden = !entry;
      if (!entry) return;
      const live = !!entry.label;
      if (row.dataset.live !== String(live)) row.dataset.live = String(live);
      const completed = live ? null : orbitRequestStamp(entry.at,now,text);
      const reading = completed ? stamp : status;
      if (time.firstChild !== reading) time.firstChild.replaceWith(reading);
      set(reading,completed?.label || entry.label || "--");
      if (completed) {
        if (stamp.dateTime !== completed.iso) stamp.dateTime = completed.iso;
        const aria = `${completed.label} · ${completed.exact}`;
        if (stamp.getAttribute("aria-label") !== aria) stamp.setAttribute("aria-label",aria);
      }
      const retry = entry.retries ? `重试 ${entry.retries} 次` : "";
      const reason = !live && !entry.failed && entry.reason ? `上次：${entry.reason}` : entry.reason;
      const hint = [completed?.exact,retry,reason].filter(Boolean).join(" · ");
      if (time.title !== hint) time.title = hint;
      // 压缩没有首字读数，合并前两列显示时间和类型，保留总耗时列的位置。
      const compact = !!entry.compaction;
      if (time.colSpan !== (compact ? 2 : 1)) time.colSpan = compact ? 2 : 1;
      if (first.hidden !== compact) first.hidden = compact;
      set(badge,compact ? "上下文压缩" : entry.failed ? "失败" : !live && entry.retries ? `×${entry.retries}` : "");
      band(badge,compact ? "" : entry.failed ? "late" : "slow");
      set(first,orbitRequestTime(entry.first));
      band(first,orbitLatencyBand(entry.first));
      set(total,orbitRequestTime(entry.ms));
      set(speed,entry.tps == null ? "--" : entry.tps.toFixed(entry.tps < 10 ? 1 : 0));
    });
    set(relay.provider,view?.provider || "--");
    if (relay.billing.open) {
      set(relay.multiplier,view?.multiplier || "--");
      set(relay.balance,view?.balance || "--");
    }
  }

  /** `snapshot` 为 null 时渲染占位符：会话已确定但还没有第一条 token 事件。 */
  function codexPlusUsageRender(snapshot) {
    const node = codexPlusUsageState.node;
    if (!node?.isConnected) return;
    const parts = codexPlusUsageState.parts || codexPlusUsageBuild(node);
    const text = codexPlusUsageText();
    const state = codexPlusUsageState;
    const liveMode = state.speedScope === "live";
    const stats = liveMode ? snapshot?.realtime : snapshot;
    const speedDisplay = codexPlusUsageSpeedDisplay(stats);
    const measured = speedDisplay.source === "decode";
    const status = remixSpeedStatus(stats);
    const detail = measured ? text.speed(stats.decodeSpeed.toFixed(1)) : status;
    const firstToken = Number.isFinite(stats?.firstTokenMs)
      ? `${(Math.max(0, stats.firstTokenMs) / 1000).toFixed(1)}s`
      : liveMode && stats?.phase && !["done","generating"].includes(stats.phase) ? "等待中" : "--";
    const speedOutput = liveMode ? stats?.output : snapshot?.turnTokens?.output;
    const estimated = liveMode ? stats?.estimated : snapshot?.streaming && snapshot?.realtime?.output > 0;
    const ledger = codexPlusUsageState.tokenUsage.get(codexPlusUsageState.threadId);
    const selectedScope = codexPlusUsageState.tokenScope;
    const scopedTokens = codexPlusUsageScopedTokens(ledger, snapshot, selectedScope);
    const cache = remixHitLabel(remixHitRate(scopedTokens));
    // 在指纹检查前补读：用量没有变化时，Codex 的压缩日志也可能刚刚落盘。
    void remixEnsureCompact(state,ledger,snapshot);
    const reading = remixContextReading(ledger,snapshot);
    const used = reading.contextTokens;
    const percent = reading.context;
    const context = remixHitLabel(percent);
    const turnTokens = scopedTokens || {};
    const contextWindow = reading.modelContextWindow || 0;
    const {selection, reason} = codexPlusUsageHost.contextStatus();
    const target = selection?.effectiveWindow || contextWindow;
    const pending = !!selection && (contextWindow ? target !== contextWindow : selection.override != null);
    const {setting:threshold, message} = orbitThresholdStatus(selection, reason);
    remixRenderTurnTime();
    // 指纹一样就不写 DOM：每秒一次无意义赋值会让 Codex 的 MutationObserver 空转。
    const fingerprint = [state.threadId, state.speedScope, selectedScope, ledger?.version, detail, firstToken, stats?.note,
      reading.contextAt, used, reading.estimated, reading.compactLimit, threshold?.custom, message,
      snapshot?.speedTurn, snapshot?.realtime?.id, snapshot?.realtime?.at, snapshot?.realtime?.phase, estimated,
      turnTokens.partial, turnTokens.missingHistory, turnTokens.estimated,
      snapshot?.partialTiming, speedOutput, cache, turnTokens.total, turnTokens.unknownCache, snapshot?.provisional, snapshot?.streaming, context, contextWindow, snapshot?.contextTokens, turnTokens.input, turnTokens.cached, turnTokens.output, selection?.model, target, pending, threshold?.tokens, threshold?.size, threshold?.limit, stats?.ms, ledger?.timing?.modelMs].join("|");
    if (fingerprint === codexPlusUsageState.lastFingerprint) return;
    codexPlusUsageState.lastFingerprint = fingerprint;

    parts.speed.setReading(measured ? speedDisplay.value : status, measured);
    parts.cache.hit.textContent = cache;
    const prefix = turnTokens.estimated ? "≈" : "";
    parts.cache.setAmount(`${prefix}${codexPlusUsageFormatCompact(turnTokens.total)}`);
    parts.context.value.textContent = text.context(context);
    const speedLabel = remixSpeedLabel(state.speedScope, stats);
    const speedScope = remixScopes.speed[state.speedScope];
    parts.speed.item.setAttribute("aria-label", `速度统计，${speedScope}，${speedLabel} ${detail}`);
    const liveNote = turnTokens.estimated ? "输出为估算值" : snapshot?.recentRequest ? "用量待确认" : "";
    const scopeLabel = remixScopes.cache[selectedScope];
    const gap = !turnTokens.total ? "等待首次用量回报"
      : turnTokens.missingHistory ? "历史明细不完整，仅显示会话总量"
      : turnTokens.unassigned ? "轮次未确认，仅显示最近一次请求"
      : [turnTokens.partial && "历史不完整，仅统计已读取记录", turnTokens.unknownCache && "缓存数据不完整"].filter(Boolean).join(" · ");
    const totalLabel = remixOutputLabel(turnTokens.total, turnTokens.estimated);
    parts.cache.item.title = [scopeLabel, totalLabel, liveNote].filter(Boolean).join(" · ");
    parts.cache.item.setAttribute("aria-label", [parts.cache.item.title, text.cache(cache), gap].filter(Boolean).join("，"));
    const actual = orbitUpdateContextRows(parts.context, reading, threshold, pending, message);
    const future = pending ? `下次窗口 ${codexPlusUsageFormatCompact(target)}` : "";
    parts.context.window.textContent = (contextWindow || target) ? `· ${codexPlusUsageFormatCompact(contextWindow || target)}` : "";
    parts.context.window.dataset.pending = String(pending && !contextWindow);
    parts.context.pending.textContent = future;
    parts.context.pending.hidden = !pending;
    parts.context.item.title = [actual, future].filter(Boolean).join(" · ");
    parts.context.item.setAttribute("aria-label", [`上下文 ${context}`, actual, future].filter(Boolean).join("，"));
    parts.context.compact.disabled = !codexPlusUsageHost.compact || state.compacting.has(state.threadId);
    parts.context.compact.title = codexPlusUsageHost.compact ? "" : "压缩服务不可用";
    parts.context.edit.disabled = !state.threadId || !codexPlusUsageHost.edit;
    parts.context.edit.title = parts.context.edit.disabled ? "会话上下文服务不可用"
      : selection ? "" : "重试读取会话设置";
    parts.speed.titleValue.textContent = `${speedLabel} ${detail}`;
    const speedHint = liveMode ? stats?.note || "等待请求数据"
      : !measured ? "缺少可靠计时" : "总输出 ÷ 生成时间，不含首字等待";
    parts.speed.item.title = measured ? `${speedLabel} ${detail}` : speedHint;
    parts.speed.titleValue.title = speedHint;
    const rows = parts.speed.popoverRows;
    rows.ttft.textContent = firstToken;
    orbitTokenReadout(rows.output,speedOutput,estimated);
    if (liveMode) {
      rows.duration.textContent = stats?.ms == null ? "--" : `${(stats.ms/1000).toFixed(1)}s`;
    }
    orbitTokenReadout(parts.cache.titleValue,turnTokens.total,turnTokens.estimated);
    remixUpdateView(parts.speed,state.speedScope);
    remixUpdateView(parts.cache,selectedScope);
    parts.cache.titleLabel.textContent = scopeLabel;
    parts.cache.note.hidden = !gap;
    parts.cache.note.textContent = gap;
    parts.cache.popoverRows.hit.textContent = cache;
    const hideCache = turnTokens.unknownCache || turnTokens.missingHistory;
    orbitTokenReadout(parts.cache.popoverRows.input,hideCache ? undefined : turnTokens.uncached);
    orbitTokenReadout(parts.cache.popoverRows.cached,hideCache ? undefined : turnTokens.cached);
    orbitTokenReadout(parts.cache.popoverRows.output,turnTokens.missingHistory ? undefined : turnTokens.output,turnTokens.estimated);
    for (const part of [parts.speed,parts.cache,parts.context]) {
      if (!part.popover.hidden && !part.trendFrame.inert) remixDrawTrend(part,snapshot,ledger);
    }
    orbitUpdateContextIcon(parts.context, percent, context);
    node.setAttribute("aria-label", text.aria);
  }

  /** 把 token 角标放到本轮最后一个已完成 assistant 动作栏，和原生时间提示同一行。 */
  function codexPlusUsageRenderTurnUsage(threadId) {
    if (!threadId) return;
    const bundle = codexPlusUsageState.turnUsage.get(threadId);
    const byTurn = bundle?.byTurn instanceof Map ? bundle.byTurn : new Map();
    const rows = [...document.querySelectorAll(".turn-action-controls")]
      .filter((row) => row.querySelector("[data-assistant-message-sent-time]"));
    const rowTurns = new Map();
    const latestByTurn = new Map();
    for (const row of rows) {
      const turnId = row.closest("[data-content-search-turn-key]")
        ?.getAttribute("data-content-search-turn-key") || "";
      rowTurns.set(row, turnId);
      if (turnId) latestByTurn.set(turnId, row);
    }
    const text = codexPlusUsageText();
    for (const row of rows) {
      const turnId = rowTurns.get(row) || "";
      const isLatestRow = turnId ? latestByTurn.get(turnId) === row : false;
      const usage = isLatestRow && !row.querySelector("[data-codex-plus-turn-usage]") ? byTurn.get(turnId)?.usage : null;
      const badges = [...row.querySelectorAll("[data-orbit-turn-usage]")];
      if (!usage) {
        badges.forEach((badge) => badge.remove());
        continue;
      }
      let badge = badges.shift() || null;
      badges.forEach((extra) => extra.remove());
      if (!badge) {
        badge = document.createElement("span");
        badge.dataset.codexPlusExt = codexPlusUsageOwner;
        badge.dataset.orbitTurnUsage = turnId;
        badge.setAttribute("role", "note");
      }
      const time = row.querySelector("[data-assistant-message-sent-time]");
      if (badge.parentElement !== row || badge.nextElementSibling !== time) {
        row.insertBefore(badge, time || null);
      }
      const total = remixOutputLabel(usage.total);
      if (badge.textContent !== total) badge.textContent = total;
      const title = text.turnUsageTitle(usage);
      if (badge.title !== title) {
        badge.title = title;
        badge.setAttribute("aria-label", title);
      }
    }
  }
