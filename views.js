  const remixScopes = {
    speed: { live: "单次请求", turn: "本轮对话" },
    cache: { request: "最近请求", turn: "本轮对话", session: "整个会话" },
  };
  const remixSpeedRows = {
    live: {
      duration: ["本次耗时", "单次请求，不含工具执行"],
      ttft: ["本次首字延迟", "含排队和重试"],
      output: ["本次输出"],
    },
    turn: {
      duration: ["本轮耗时", "含工具执行和等待"],
      ttft: ["本轮平均首字延迟", "只统计流式请求，含排队和重试"],
      output: ["本轮输出"],
    },
  };

  function remixSpeedLabel(scope, stats) {
    if (scope === "turn") return "本轮均速";
    return stats?.phase === "done" ? "本次均速" : "实时速度";
  }

  function remixSpeedStatus(stats) {
    if (!stats?.phase || stats.phase === "done") return "暂无测速";
    if (stats.phase === "retrying") return "重试中";
    if (stats.phase === "cancelling") return "取消中";
    return stats.phase === "generating" ? "采样中" : "等首字";
  }

  function remixHitRate(usage) {
    return usage?.input > 0 && !usage.unknownCache && !usage.missingHistory
      && Number.isFinite(usage.cached) && usage.cached >= 0 && usage.cached <= usage.input
      ? usage.cached * 100 / usage.input : null;
  }

  function remixHitLabel(rate, digits = 1) {
    if (rate == null) return "--";
    const display = rate < 100 ? Math.min(rate,100 - 10 ** -digits) : rate;
    return `${display.toFixed(digits)}%`;
  }

  const remixSpeedWindowMs = 30000;
  const remixSampleGapMs = 2500;

  // 只在网关新样本到达时计算。缺样、重试或休眠后不跨段算差值。
  function remixSampleRequest(r) {
    if (!r) return;
    const state = codexPlusUsageState;
    const points = state.samples;
    let last = points.at(-1);
    if (r.phase !== "generating") {
      points.length = 0;
      return;
    }
    const at = r.sampledAt, output = r.estimatedOutputTokens;
    if (!Number.isFinite(at) || !Number.isFinite(r.startedAtMs) || at < r.startedAtMs) return;
    if (last && (last.id !== r.id || last.start !== r.startedAtMs || last.attempt !== r.attempts
        || (at > last.at && Number.isFinite(output) && output < last.output))) {
      points.length = 0;
      last = null;
    }
    if (last && at <= last.at) return;
    while (points.length && points[0].at < at - remixSpeedWindowMs) points.shift();
    const point = {id:r.id,start:r.startedAtMs,attempt:r.attempts,at,output,rate:null};
    points.push(point);
    if (!Number.isFinite(output) || output < 0) return;
    const elapsed = at - r.startedAtMs;
    const first = r.firstTokenMs;
    let anchor = point;
    for (let i = points.length - 2; i >= 0; --i) {
      const p = points[i];
      if (!Number.isFinite(p.output) || p.output < 0 || at-p.at > 4000 || anchor.at-p.at > remixSampleGapMs) break;
      anchor = p;
    }
    const ms = at - anchor.at, delta = output - anchor.output;
    const baseline = remixBaseline(state.cache.get(state.threadId)?.requests || [],r);
    const burst = ms >= 1000 && delta > 0 && delta * 1000 / ms > 4 * (baseline || 100) && delta === output-last.output;
    r.unreliable = burst || !remixCanMeasureDecode(output,elapsed,first,baseline);
    if (ms >= 1000 && !burst && (delta === 0 || codexPlusUsageTimingSampleIsPlausible(delta,ms))) {
      point.rate = delta * 1000 / ms;
    }
  }

  function remixLiveTiming(live) {
    return {id:live.id, end:live.sampledAt, ms:live.sampledAt-live.startedAtMs,
      first:live.phase === "generating" ? live.firstTokenMs : null,
      useCall:live.attempts > 1 || live.autoRetries > 0 || live.unreliable};
  }

  function remixPendingRequest(r,ledger,clock,model) {
    if (r.archived || !r.success || !r.usage || !remixModelMatches(model,r.model) || ledger?.matchedIds?.has(r.id)) return false;
    if (clock && !clock.ended && r.startedAtMs >= clock.started) {
      // 同轮其他调用可能先落盘。已超出最近窗口的旧请求不能再次叠加。
      if (r.timestampMs > (ledger?.latestAt ?? -Infinity)) return true;
      return ledger.latestTurn === clock.id && (ledger.recent.length < 30 || r.timestampMs >= ledger.recent[0].at);
    }
    return (!clock || clock.ended) && r.timestampMs > (ledger?.latestAt ?? -Infinity);
  }

  function remixCurrentRequest(snapshot,ledger,clock,live,requests) {
    if (live) {
      const timing = remixLiveTiming(live);
      const sample = codexPlusUsageState.samples.at(-1);
      const active = live.phase === "generating";
      const output = active && Number.isFinite(live.estimatedOutputTokens) && live.estimatedOutputTokens >= 0
        ? live.estimatedOutputTokens : undefined;
      const rate = active && sample?.at === live.sampledAt && sample.id === live.id
        && sample.start === live.startedAtMs && sample.attempt === live.attempts ? sample.rate : null;
      return {
        id:live.id, phase:live.phase, at:live.sampledAt, ms:timing.ms, output, estimated:output != null,
        firstTokenMs:timing.first, decodeSpeed:rate, average:remixRequestSpeed(output,timing),
        note:!active ? "等待首字" : rate == null ? "等待有效采样" : "近 4 秒估算均速",
      };
    }
    const recorded = snapshot.speedTurn === ledger?.latestTurn ? ledger?.recent.findLast(c => !c.timing?.compaction) : null;
    const model = requests?.length ? codexPlusUsageHost.selection()?.model : null;
    const pending = requests?.find(r => !r.compaction && (clock?.started == null || r.timestampMs >= clock.started)
      && remixPendingRequest(r,ledger,clock,model));
    const last = pending && pending.timestampMs >= (recorded?.timing?.end ?? recorded?.at ?? -Infinity)
      ? {timing:remixRequestTiming(pending), output:pending.usage.outputTokens} : recorded;
    if (!last) return clock && !clock.ended ? {phase:"waiting", note:"等待本轮第一次请求"} : undefined;
    const {timing,output} = last;
    if (!timing) return {phase:"done",output,at:last.at,note:"本次请求缺少计时记录"};
    const {ms,first,end} = timing;
    const valid = Number.isFinite(first) && first >= 0 && first <= ms;
    const decodeSpeed = remixRequestSpeed(output,timing);
    return {
      id:timing.id, phase:"done", at:end, ms, output, firstTokenMs:valid ? first : null,
      decodeSpeed, average:decodeSpeed,
      note:decodeSpeed == null ? "缺少可靠计时" : "不含首字等待",
    };
  }

  function remixSaveViews() {
    const {speedScope,tokenScope,charts} = codexPlusUsageState;
    orbitTryCache(storage => storage.set("metricViews",{
      speed:speedScope, cache:tokenScope, speedChart:charts.speed, cacheChart:charts.cache, contextChart:charts.context,
    }));
  }

  function remixSelectScope(button) {
    const state = codexPlusUsageState;
    const key = button.dataset.speedScope ? "speedScope" : "tokenScope";
    const next = button.dataset[key];
    if (state[key] === next) return;
    state[key] = next;
    remixSaveViews();
    const part = state.parts[key === "speedScope" ? "speed" : "cache"];
    orbitChangeView(part, () => codexPlusUsageRender(codexPlusUsageSnapshot(state.cache.get(state.threadId))));
  }

  // 只在用户切换视图时播放。采样刷新可更新 SVG 内部的路径，不重启动效。
  function orbitChangeView(part, render) {
    const {trendFrame, trend, activeScope} = part;
    if (!trendFrame.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return render();
    const from = trendFrame.offsetHeight;
    const opacity = from ? Number(getComputedStyle(trend).opacity) : 0;
    const running = trendFrame.getAnimations({subtree:true});
    render();
    const switched = activeScope !== part.activeScope;
    // 连点时从当前高度和透明度反向过渡，不把画到一半的曲线重置到起点。
    for (const animation of running) {
      if (animation.id !== "orbit-curve" || switched || !from) animation.cancel();
    }
    const to = trendFrame.offsetHeight;
    if (from !== to) {
      trendFrame.animate({height:[`${from}px`,`${to}px`]}, {
        duration:to ? 180 : 110, easing:to ? orbitEaseOut : "ease-in",
      });
    }
    if (switched) {
      const readings = part.popover.querySelectorAll(".codex-plus-usage-title-value,.codex-plus-usage-row,.orbit-usage-note:not([hidden])");
      for (const node of readings) node.animate({opacity:[.55,1]}, {duration:140,easing:orbitEaseOut});
    }
    if (!to) {
      if (from) trend.animate({opacity:[opacity,0]}, {duration:110,easing:"ease-in"});
      return;
    }
    trend.animate({opacity:[switched ? Math.min(.55,opacity) : opacity,1]}, {duration:140,easing:orbitEaseOut});
    if (switched || from) return;
    for (const svg of trend.querySelectorAll(".orbit-plot svg")) {
      svg.animate({clipPath:["inset(-4px 100% -4px -4px)","inset(-4px)"]},
        {id:"orbit-curve",delay:40,duration:180,easing:"ease-in-out",fill:"backwards"});
    }
  }

  function remixBuildView(part,key) {
    part.key = key;
    const {popover,title} = part;
    popover.classList.add("orbit-stack");
    const icon = codexPlusUsageHost.asset("chart.svg");
    if (icon) {
      const chart = document.createElement("img");
      chart.alt = "";
      chart.width = chart.height = 17;
      chart.src = icon;
      if (key === "context") title.append(chart);
      else part.titleLabel.after(chart);
    }
    const sheet = document.createElement("div");
    sheet.className = "orbit-sheet";
    sheet.append(...popover.children);
    if (key === "context") orbitBuildGauge(part, sheet);
    else remixBuildScopes(part,key,sheet);
    const trend = part.trend = document.createElement("div");
    trend.id = `${popover.id}-trend`;
    trend.className = "orbit-sheet orbit-trend";
    const frame = part.trendFrame = document.createElement("div");
    frame.className = "orbit-trend-frame";
    frame.inert = true;
    frame.append(trend);
    trend.setAttribute("role","group");
    trend.setAttribute("aria-label",{speed:"速度趋势",cache:"用量与缓存命中趋势",context:"上下文占用趋势"}[key]);
    title.type = "button";
    title.setAttribute("aria-controls",trend.id);
    title.addEventListener("click",() => {
      const {charts} = codexPlusUsageState;
      charts[key] = !charts[key];
      remixSaveViews();
      orbitChangeView(part, () => remixOpenTrend(part));
    });
    popover.append(frame,sheet);
  }

  function remixBuildScopes(part,key,sheet) {
    const scope = part.scope = document.createElement("div");
    scope.className = "codex-plus-usage-scope";
    scope.setAttribute("role","radiogroup");
    scope.setAttribute("aria-label",key === "speed" ? "速度统计范围" : "用量统计范围");
    part.scopeButtons = Object.entries(remixScopes[key]).map(([value,label]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset[key === "cache" ? "tokenScope" : `${key}Scope`] = value;
      button.setAttribute("role","radio");
      button.textContent = label;
      scope.append(button);
      return button;
    });
    scope.style.setProperty("--scopes",part.scopeButtons.length);
    sheet.insertBefore(scope,sheet.children[2]);
  }

  function remixUpdateView(part,scope) {
    if (part.activeScope === scope) return;
    part.activeScope = scope;
    part.chartKey = null;
    part.hover = null;
    const index = Object.keys(remixScopes[part.key]).indexOf(scope);
    part.scope.style.setProperty("--active",index);
    part.scopeButtons.forEach((b,i) => {
      b.setAttribute("aria-checked",String(index === i));
      b.tabIndex = index === i ? 0 : -1;
    });
    if (part.key === "speed") Object.entries(part.popoverRows).forEach(([key,value]) => {
      const [name,hint] = remixSpeedRows[scope][key];
      value.previousElementSibling.textContent = name;
      if (hint) value.parentElement.title = hint;
    });
  }

  function remixOpenTrend(part) {
    const state = codexPlusUsageState;
    const open = state.charts[part.key];
    part.title.setAttribute("aria-expanded",String(open));
    part.title.title = open ? "收起趋势图" : "展开趋势图";
    part.trendFrame.inert = !open;
    remixFitTrend(part);
    if (!open) return;
    part.hover = null;
    remixDrawTrend(part,codexPlusUsageSnapshot(state.cache.get(state.threadId)),state.tokenUsage.get(state.threadId));
  }

  function remixFitTrend(part) {
    // CSS 将面板固定在胶囊上方 8px；这里只限制高度，给窗口顶部留 12px。
    const top = codexPlusUsageState.node.getBoundingClientRect().top;
    part.popover.style.maxHeight = `${Math.max(0, Math.floor(top) - 20)}px`;
  }

  // 以当前视图的总数为锚点逆推历史，避免把截断历史当作从零开始。
  function remixUsageSeries(ledger,snapshot,scope) {
    const current = codexPlusUsageScopedTokens(ledger,snapshot,scope);
    if (!current?.total) return [];
    const calls = scope === "turn" ? ledger?.calls : ledger?.recent;
    const rows = (snapshot?.extra || []).filter(r => scope !== "request" || !r.streaming);
    const previousTurn = scope === "turn" && snapshot?.currentTurn && ledger?.latestTurn !== snapshot.speedTurn;
    const tail = previousTurn ? [] : calls?.slice(-30) || [];
    // 待确认请求可能比已落盘的更早，先按完成时间合并，再截取并倒推累计值。
    const ordered = [...tail, ...rows].sort((a,b) => remixUsageTime(a) - remixUsageTime(b));
    let {total,input,cached,missingHistory} = current;
    let unknown = Number(current.unknownCache || 0);
    const points = [];
    for (const r of ordered.slice(-30).reverse()) {
      const data = scope === "request" ? r : {total,input,cached,missingHistory,unknownCache:unknown};
      points.push({at:remixUsageTime(r),values:[data.total,remixHitRate(data)],single:remixHitRate(r),estimated:r.streaming});
      total -= r.total;
      input -= r.input;
      cached -= r.cached;
      if (r.unknownCache) {
        // 累计缓存已核对、单笔仍未知时，无法倒推更早的命中率。
        if (unknown > 0 && !(scope === "session" && r.verified)) unknown--;
        else missingHistory = true;
      }
    }
    return points.reverse();
  }

  const remixDate = new Intl.DateTimeFormat("en-US",{month:"2-digit",day:"2-digit"});
  const remixTime = new Intl.DateTimeFormat("zh-CN",{hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});

  // 平滑时同向斜率取调和平均，转折处水平，曲线不越过相邻采样值。
  function remixTrendCurve(points,base,smooth = true) {
    let line = "", estimatedLine = "", area = "", dots = "";
    const slope = (a,b) => (b.y-a.y)/(b.x-a.x);
    const round = n => Math.round(n * 100) / 100;
    const move = p => `M${round(p.x)},${round(p.y)}`;
    let path, start, tangent, dashed;
    for (let i = 0; i < points.length; i++) {
      const p = points[i], prev = points[i-1], next = points[i+1];
      const end = !next || next.gap;
      if (p.gap || !prev) {
        start = p;
        path = move(p);
        tangent = 0;
        dashed = undefined;
      } else {
        let segment = `L${round(p.x)},${round(p.y)}`;
        if (smooth) {
          const a = slope(prev,p), b = end ? 0 : slope(p,next);
          const t = a*b > 0 ? 2*a*b/(a+b) : 0;
          const dx = (p.x-prev.x)/3;
          segment = `C${round(prev.x+dx)},${round(prev.y+dx*tangent)} ${round(p.x-dx)},${round(p.y-dx*t)} ${round(p.x)},${round(p.y)}`;
          tangent = t;
        }
        path += segment;
        // 任一端是估算就用虚线。只切换描边，保持曲线斜率和下方填充连续。
        const estimated = !!(prev.estimated || p.estimated);
        if (dashed !== estimated) segment = move(prev) + segment;
        if (estimated) estimatedLine += segment;
        else line += segment;
        dashed = estimated;
      }
      if (end) {
        if (start === p) dots += `<circle cx="${round(p.x)}" cy="${round(p.y)}" r="2.4"${p.estimated ? ' fill="none" stroke="var(--ink)"' : ""}/>`;
        else area += `${path}V${base}H${round(start.x)}Z`;
      }
    }
    return {line,estimatedLine,area,dots};
  }

  function remixDrawTrend(part,snapshot,ledger) {
    const {key,activeScope:scope,trend} = part;
    if (key === "speed") return remixDrawSpeedTrend(part,snapshot,ledger);
    const context = key === "context";
    // 使用每次压缩计数对应的窗口，不能用当前窗口重算历史。
    const points = context ? remixContextPoints(ledger,snapshot) : remixUsageSeries(ledger,snapshot,scope);
    const cumulative = key === "cache" && scope !== "request";
    const captions = context ? ["已用空间"]
      : cumulative ? ["累计 Token 用量","累计缓存命中"] : ["Token 用量","缓存命中"];
    const unit = "次请求";
    // 旧请求晚到时，最后一个时间戳可能没有变化。
    const signature = context ? [codexPlusUsageState.threadId,ledger?.version,points.at(-1)?.at,
      points.at(-1)?.contextTokens,points.at(-1)?.contextWindow].join("|")
      : [scope,unit,captions[0],...points.map(p=>`${p.at}:${p.values}:${p.single}:${p.estimated}`)].join("|");
    if (part.chartKey === signature) {
      part.highlight?.(part.hover);
      return;
    }
    part.chartKey = signature;
    part.highlight = null;
    const n = points.length;
    if (!n || (context && !points.some(p => Number.isFinite(p.contextTokens)))) {
      part.step = null;
      trend.innerHTML = '<div class="orbit-empty">暂无趋势数据</div>';
      return;
    }
    if (!trend.querySelector(".orbit-plot")) {
      trend.innerHTML = `<div class="orbit-head"><span></span><time></time></div>
        <div class="orbit-plot" tabindex="0" role="group" aria-label="趋势数据">${captions.map((_,i) => `
          <div class="orbit-series"${i ? ' style="--ink:var(--alt)"' : ""}><span></span><b></b></div>
          <svg viewBox="0 0 268 60" preserveAspectRatio="none" aria-hidden="true"${i ? ' style="--ink:var(--alt)"' : ""}>
            <defs><linearGradient id="${trend.id}-${i}" x1="0" x2="0" y1="0" y2="1">
              <stop stop-color="var(--ink)" stop-opacity=".19"/><stop offset="1" stop-color="var(--ink)" stop-opacity=".01"/>
            </linearGradient></defs>
            <path d="M4 6H264 M4 30H264 M4 54H264" fill="none" stroke="currentColor" stroke-opacity=".12" stroke-dasharray="3 4"/>
            <path class="area" fill="url(#${trend.id}-${i})"/>
            <path class="line" fill="none" stroke="var(--ink)" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
            ${context ? '<path class="estimate" fill="none" stroke="var(--ink)" stroke-width="1.7" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>' : ""}
            <g class="dots" fill="var(--ink)"></g>
            <path class="guide" stroke="var(--ink)" stroke-opacity=".45" stroke-dasharray="3 2"/>
            <circle class="marker" r="3" fill="var(--ink)" stroke="var(--color-token-bg-primary,Canvas)" stroke-width="1.5"/>
          </svg>`).join("")}</div>`;
      const plot = trend.querySelector(".orbit-plot");
      plot.onpointermove = event => {
        const box = plot.getBoundingClientRect();
        part.highlight((event.clientX-box.left)/box.width);
      };
      plot.onpointerleave = plot.onblur = () => part.highlight?.(null);
    }
    const last = n-1;
    const x = j => last ? 4 + 260 * j / last : 134;
    const full = n === (context ? remixContextHistoryLimit : 30);
    trend.querySelector(".orbit-head span").textContent = `${context ? "上下文趋势" : remixScopes[key][scope]} · ${full ? "最近 " : ""}${n} ${unit}`;
    const time = trend.querySelector("time");
    const series = [...trend.querySelectorAll("svg")].map((svg,i) => {
      const label = svg.previousElementSibling;
      const data = points.map(p => context ? codexPlusUsagePercent(p.contextTokens,p.contextWindow) : p.values[i]);
      const known = data.filter(Number.isFinite);
      if (context) known.push(0,100);
      const low = known.length ? Math.min(...known) : 0;
      const high = known.length ? Math.max(...known) : 0;
      const span = Math.max(high-low,1);
      const y = v => 30 + ((high+low)/2-v)*48/span;
      const samples = [];
      data.forEach((v,j) => {
        if (Number.isFinite(v)) samples.push({x:x(j),y:y(v),gap:!Number.isFinite(data[j-1]),estimated:context && points[j].estimated});
      });
      const curve = remixTrendCurve(samples,56);
      svg.querySelector(".line").setAttribute("d",curve.line);
      if (context) svg.querySelector(".estimate").setAttribute("d",curve.estimatedLine);
      svg.querySelector(".area").setAttribute("d",curve.area);
      svg.querySelector(".dots").innerHTML = curve.dots;
      const guide = svg.querySelector(".guide"), dot = svg.querySelector(".marker");
      return (j,inspecting) => {
        const v = data[j];
        const knownValue = Number.isFinite(v);
        const detail = inspecting && i === 1 && cumulative;
        label.firstElementChild.textContent = detail && points[j].single != null
          ? `单次 ${remixHitLabel(points[j].single,2)} · 累计缓存命中` : captions[i];
        if (!knownValue) label.lastElementChild.textContent = "--";
        else if (context) {
          const {contextWindow,contextTokens} = points[j];
          label.firstElementChild.textContent = `${captions[i]} ${remixHitLabel(v,inspecting ? 2 : 1)}`;
          label.lastElementChild.textContent = orbitTokenPair(contextTokens,contextWindow);
        } else {
          label.lastElementChild.textContent = i ? remixHitLabel(v,inspecting ? 2 : 1)
            : remixOutputLabel(v,points[j].estimated);
        }
        guide.setAttribute("d",`M${x(j)},2V57`);
        dot.style.display = knownValue ? "" : "none";
        dot.setAttribute("cx",x(j));
        if (knownValue) dot.setAttribute("cy",y(v));
      };
    });
    let index = -1, inspecting = false;
    part.highlight = ratio => {
      part.hover = ratio;
      const j = ratio == null ? last : Math.min(last,Math.max(0,Math.round((ratio*268-4)/260*last)));
      if (j === index && inspecting === (ratio != null)) return;
      index = j;
      inspecting = ratio != null;
      const at = points[j].at;
      time.textContent = Number.isFinite(at) ? `${remixDate.format(at)} ${remixTime.format(at)}` : "";
      series.forEach(show => show(j,inspecting));
    };
    part.step = key => part.highlight(x(key === "Home" ? 0 : key === "End" ? last :
      index + (key === "ArrowLeft" ? -1 : 1))/268);
    part.highlight(part.hover);
  }

  const remixViewStyle = `
    .orbit-usage .orbit-sheet{min-width:0;padding:12px var(--orbit-panel-inset);font-variant-numeric:tabular-nums}
    .orbit-usage .orbit-stack [aria-expanded=true] .codex-plus-usage-title-label{color:var(--orbit-accent)}
    .orbit-usage .orbit-trend-frame{overflow:clip}
    .orbit-usage .orbit-trend-frame[inert]{height:0}
    .orbit-usage .orbit-trend{--ink:var(--orbit-teal);--alt:var(--orbit-accent);font-size:11px;line-height:16px;border-bottom:1px solid var(--orbit-line)}
    .orbit-usage [data-usage=context] .orbit-trend{--ink:var(--orbit-accent)}
    .orbit-usage .orbit-head,.orbit-usage .orbit-series{display:flex;align-items:center;justify-content:space-between;gap:4px}
    .orbit-usage .orbit-head{color:var(--orbit-muted);margin-bottom:6px}
    .orbit-usage .orbit-series{font-size:12px;margin-top:5px}
    .orbit-usage .orbit-series b{font-weight:550;color:var(--ink)}
    .orbit-usage .orbit-plot{position:relative;cursor:crosshair;outline-offset:3px;border-radius:3px}
    .orbit-usage .orbit-plot:focus-visible{outline:1px solid color-mix(in srgb,var(--ink) 55%,transparent)}
    .orbit-usage .orbit-plot svg{overflow:visible;display:block;width:100%;height:54px;margin:3px 0 2px}
    .orbit-usage .orbit-speed-plot svg{height:68px}
    .orbit-usage [data-usage=speed] .orbit-head time{white-space:nowrap}
    .orbit-usage [data-usage=context] .orbit-plot svg{height:86px}
    .orbit-usage .orbit-trend:has(>.orbit-empty){display:grid;align-items:center;min-height:100%;padding-block:8px}
    .orbit-usage .orbit-empty{text-align:center;color:var(--orbit-muted)}
    @media(max-height:520px){
      .orbit-usage .orbit-plot svg{height:35px}
      .orbit-usage .orbit-speed-plot svg{height:54px}
    }
  `;
