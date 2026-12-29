// The slider uses the configured window. The liquid and every mark on the
// glass use the last measured window, so compare token counts, not percentages.
function orbitVialLimit(tokens, capacity, used) {
  if (!Number.isFinite(tokens) || !(tokens > 0 && tokens <= capacity) ||
      !Number.isFinite(capacity) || !Number.isFinite(used) || used < 0) return null;
  return {y:orbitVialCore.surfaceY(tokens / capacity), remaining:tokens - used};
}

function orbitBuildContextVial(gauge) {
  const stage = document.createElement("div");
  stage.className = "orbit-vial";
  const glass = document.createElement("div");
  glass.className = "orbit-glass";
  const scale = document.createElement("div");
  scale.className = "orbit-scale";
  const ticks = Array.from({length:8}, (_, index) => {
    const fraction = (index + 1) / 8;
    const label = document.createElement("span");
    label.style.top = `${orbitVialCore.surfaceY(fraction)}px`;
    scale.append(label);
    return {fraction, label};
  });
  const line = document.createElement("span");
  line.className = "orbit-compress-line";
  const caption = document.createElement("span");
  caption.textContent = "压缩";
  line.append(caption);
  line.hidden = true;
  stage.append(glass, scale, line);
  gauge.append(stage);

  const state = {fill:0, streaming:false, critical:false, isDark:true};
  let used, capacity, limit, vial, observer, frame, previous;
  const scheme = window.matchMedia("(prefers-color-scheme: dark)");
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

  function wake() {
    if (vial && frame == null && !document.hidden) frame = window.requestAnimationFrame(step);
  }

  function step(now) {
    frame = null;
    if (!vial || document.hidden || !glass.isConnected) return;
    vial.step(previous == null ? 1 / 60 : (now - previous) / 1000);
    previous = now;
    if (vial.isSettled()) previous = null;
    else wake();
  }

  function theme() {
    const modes = window.getComputedStyle(gauge).colorScheme.split(" ");
    state.isDark = modes.includes("dark") && (!modes.includes("light") || scheme.matches);
    wake();
  }

  // Allocate the context only while this popover is open. Prism can replace
  // its canvas with a 2D fallback if WebGL is lost.
  function open() {
    if (vial) return;
    theme();
    const canvas = document.createElement("canvas");
    glass.append(canvas);
    vial = orbitVialCore.mountPhysicalWaterVial(canvas, {
      fill:state.fill, streaming:state.streaming, externalScale:true, getState:() => state, onWake:wake,
    });
    glass.dataset.renderer = vial.getDebugState().rendererMode;
    observer = new MutationObserver(theme);
    const attrs = {attributes:true, attributeFilter:["class","style","data-theme","data-color-mode"]};
    observer.observe(document.documentElement,attrs);
    observer.observe(document.body,attrs);
    scheme.addEventListener("change",theme);
    motion.addEventListener("change",wake);
    document.addEventListener("visibilitychange",wake);
    window.addEventListener("resize",wake);
    wake();
  }

  function close() {
    if (!vial) return;
    if (frame != null) window.cancelAnimationFrame(frame);
    frame = previous = null;
    observer.disconnect();
    scheme.removeEventListener("change",theme);
    motion.removeEventListener("change",wake);
    document.removeEventListener("visibilitychange",wake);
    window.removeEventListener("resize",wake);
    vial.dispose();
    vial = null;
    glass.replaceChildren();
  }

  function mark(tokens) {
    limit = tokens;
    const point = orbitVialLimit(tokens,capacity,used);
    if (line.hidden !== !point) line.hidden = !point;
    if (point) {
      const top = `${point.y}px`;
      if (line.style.top !== top) line.style.top = top;
      const gap = point.remaining > 0 ? `还差 ${remixOutputLabel(point.remaining,false,true)}` : "已到压缩点";
      const hint = `压缩点 ${codexPlusUsageFormatNumber(tokens)} · ${gap}`;
      if (stage.title !== hint) stage.title = hint;
    } else stage.removeAttribute("title");
    const reached = !!point && point.remaining <= 0;
    if (state.critical !== reached) {
      state.critical = reached;
      wake();
    }
  }

  function update(snapshot) {
    const nextSize = snapshot?.modelContextWindow;
    const nextUsed = nextSize > 0 ? snapshot.contextTokens : null;
    const streaming = !!snapshot?.streaming && nextUsed > 0;
    if (used === nextUsed && capacity === nextSize && state.streaming === streaming) return;
    used = nextUsed;
    capacity = nextSize;
    state.streaming = streaming;
    state.fill = (codexPlusUsagePercent(used,capacity) ?? 0) / 100;
    scale.hidden = !(capacity > 0);
    for (const {fraction, label} of ticks) {
      if (!Number.isInteger(fraction * 4)) continue;
      const amount = Math.round(capacity * fraction);
      label.textContent = capacity > 0 ? codexPlusUsageFormatCompact(amount) : "";
      label.dataset.reached = String(state.fill >= fraction);
    }
    mark(limit);
    wake();
  }
  return {update, mark, open, close};
}
