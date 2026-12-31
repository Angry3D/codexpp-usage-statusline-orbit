  function remixSpeedSeries(ledger,snapshot,scope) {
    const r = snapshot?.realtime;
    if (scope === "live") {
      const end = r?.at, start = end - Math.min(remixSpeedWindowMs,r?.ms);
      const points = [];
      if (!r?.id || !Number.isFinite(start) || start >= end) return {points};
      let previous;
      for (const s of codexPlusUsageState.samples) {
        if (s.id !== r.id || s.at < start || s.at > end) continue;
        if (Number.isFinite(s.rate)) {
          points.push({at:s.at, position:s.at, rate:s.rate,
            gap:!Number.isFinite(previous?.rate) || s.at - previous.at > remixSampleGapMs});
        }
        previous = s;
      }
      return {points,start,end,average:r?.average};
    }

    // 压缩不占测速序号；正常请求缺计时仍保留空位，不拿均值补点。
    const recorded = snapshot?.speedTurn === ledger?.latestTurn ? ledger?.calls?.filter(c => !c.timing?.compaction) || [] : [];
    const pending = snapshot?.extra?.filter(c => !c.streaming && !c.timing?.compaction) || [];
    const calls = pending.length ? [...recorded,...pending].sort((a,b)=>a.at-b.at) : recorded;
    const active = r?.id && r.phase !== "done";
    const total = calls.length + (active ? 1 : 0);
    const start = Math.max(1,total-29);
    let measured = 0;
    const slots = [];
    for (let i = 0; i < total; i++) {
      const call = calls[i], timing = call?.timing;
      const rate = call ? remixRequestSpeed(call.output,timing) : r.average;
      if (Number.isFinite(rate)) measured++;
      if (i+1 < start) continue;
      const first = call ? timing?.first : r.firstTokenMs;
      slots.push({position:i+1, at:call ? timing?.end ?? call.at : r.at, rate,
        first:first >= 0 && first <= (call ? timing?.ms : r.ms) ? first : null, output:call ? call.output : r.output,
        estimated:!call && r.estimated, gap:!Number.isFinite(slots.at(-1)?.rate)});
    }
    return {points:slots.filter(p=>Number.isFinite(p.rate)),slots,start,end:total,total,measured,
      partial:!!ledger?.session?.partial && !snapshot?.currentTurn, average:snapshot?.decodeSpeed};
  }

  function remixSpeedPlot(series,id) {
    const {points,start,end,average} = series;
    const peak = Math.max(1,...points.map(p=>p.rate),average || 0);
    const step = Math.max(1,10 ** Math.floor(Math.log10(peak/2)));
    const top = Math.ceil(peak*1.08/step)*step;
    const left = 4, right = 282;
    const x = v => end === start ? (left+right)/2 : left + (v-start)/(end-start)*(right-left);
    const y = rate => 62 - rate/top*56;
    const samples = points.map(p=>({x:x(p.position),y:y(p.rate),gap:p.gap}));
    const curve = remixTrendCurve(samples,64);
    // 只有本轮按请求留有空位。单独描虚线，保留实线、填充和悬停读数。
    let gaps = "";
    if (series.slots) {
      for (let i = 1; i < samples.length; i++) {
        if (samples[i].gap) gaps += remixTrendCurve([samples[i-1], {...samples[i],gap:false}],64).line;
      }
    }
    const svg = `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1">
      <stop stop-color="var(--ink)" stop-opacity=".19"/><stop offset="1" stop-color="var(--ink)" stop-opacity=".01"/>
    </linearGradient></defs>
    <path d="M4 6H282 M4 34H282 M4 62H282" fill="none" stroke="currentColor" stroke-opacity=".12" stroke-dasharray="3 4"/>
    <path d="${curve.area}" fill="url(#${id})"/>
    ${gaps ? `<path class="orbit-speed-gap" d="${gaps}" fill="none" stroke="var(--ink)" stroke-opacity=".75" stroke-width="1.7" stroke-dasharray="3 4" stroke-linecap="round" vector-effect="non-scaling-stroke"/>` : ""}
    <path d="${curve.line}" fill="none" stroke="var(--ink)" stroke-width="1.7" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    <g fill="var(--ink)">${curve.dots}</g>
    <g class="orbit-pointer"><path d="M0 2V65" stroke="var(--ink)" stroke-opacity=".45" stroke-dasharray="3 2"/>
      <circle r="3" fill="var(--ink)" stroke="var(--orbit-panel)" stroke-width="1.5"/></g>`;
    return {svg,x,y};
  }

  function remixSpeedSummary(series,live) {
    if (live) return `${remixScopes.speed.live} · ${series.points.length === 1 ? "1 个采样点" : "最近 30 秒"}`;
    const {total,measured,partial} = series;
    const range = partial ? "已记录" : "本轮对话";
    if (measured < total) return `${range} · ${measured}/${total} 次可测速`;
    return total > 30 ? `${partial ? "已记录" : "本轮"} ${total} 次 · 最近 30 次` : `${range} · ${total} 次请求`;
  }

  function remixDrawSpeedTrend(part,snapshot,ledger) {
    const {trend,activeScope:scope} = part;
    const live = scope === "live";
    const series = remixSpeedSeries(ledger,snapshot,scope);
    const {points,slots,average,total} = series;
    const r = snapshot?.realtime;
    const summary = remixSpeedSummary(series,live);
    const empty = live ? (r?.phase === "done" && Number.isFinite(r.decodeSpeed) ? "仅有本次均速" : remixSpeedStatus(r))
      : total > 30 ? "最近 30 次请求暂无测速" : total ? `${total} 次请求 · 暂无测速` : "本轮暂无测速";
    const key = JSON.stringify([scope,series,empty,r?.phase]);
    if (part.chartKey === key) {
      part.highlight?.(part.hover);
      return;
    }
    part.chartKey = key;
    if (!points.length) {
      part.step = part.highlight = part.hover = null;
      trend.innerHTML = `<div class="orbit-empty">${empty}</div>`;
      return;
    }
    if (!trend.querySelector(".orbit-plot")) {
      trend.innerHTML = `<div class="orbit-head"><span></span><time></time></div>
        <div class="orbit-plot orbit-speed-plot" tabindex="0" role="group">
          <div class="orbit-series"><span></span><b></b></div>
          <svg viewBox="0 0 286 68" preserveAspectRatio="none" aria-hidden="true"></svg>
        </div>`;
      const plot = trend.querySelector(".orbit-plot");
      plot.onpointermove = event => {
        const box = plot.getBoundingClientRect();
        part.highlight?.((event.clientX-box.left)/box.width);
      };
      plot.onpointerleave = plot.onblur = () => part.highlight?.(null);
    }
    const [head,time] = trend.querySelector(".orbit-head").children;
    const plot = trend.querySelector(".orbit-plot");
    const {svg,x,y} = remixSpeedPlot(series,`${trend.id}-fill`);
    plot.querySelector("svg").innerHTML = svg;
    const pointer = plot.querySelector(".orbit-pointer"), dot = pointer.querySelector("circle");
    const [label,value] = plot.querySelector(".orbit-series").children;
    const targets = slots || points;
    let index = -1, inspecting = false;
    part.highlight = ratio => {
      part.hover = ratio;
      const j = ratio == null ? targets.length-1 : targets.reduce((best,p,i) =>
        Math.abs(x(p.position)-ratio*286) < Math.abs(x(targets[best].position)-ratio*286) ? i : best,0);
      if (index === j && inspecting === (ratio != null)) return;
      index = j;
      inspecting = ratio != null;
      const p = targets[j], valid = Number.isFinite(p.rate);
      pointer.setAttribute("transform",`translate(${x(p.position)} 0)`);
      dot.style.display = valid ? "" : "none";
      if (valid) dot.setAttribute("cy",y(p.rate));
      // 复用摘要行回看详情，移动指针时面板和曲线都不移位。
      const detail = live
        ? (Number.isFinite(average) ? `本次均速 ${average.toFixed(1)} tok/s` : "网关估算")
        : `首字 ${Number.isFinite(p.first) ? `${(p.first/1000).toFixed(1)}s` : "--"} · 输出 ${remixOutputLabel(p.output,p.estimated,true)}`;
      head.textContent = inspecting ? detail : summary;
      time.textContent = Number.isFinite(p.at) ? `${remixDate.format(p.at)} ${remixTime.format(p.at)}` : "";
      label.textContent = live ? (!inspecting && r.phase === "generating" && p.at === r.at ? "实时速度" : "采样速度")
        : `第 ${p.position} 次请求`;
      value.textContent = valid ? `${p.rate.toFixed(1)} tok/s` : "暂无测速";
      plot.setAttribute("aria-label",[summary,time.textContent,label.textContent,value.textContent,detail].join("，"));
    };
    part.step = key => {
      const next = key === "Home" ? 0 : key === "End" ? targets.length-1 : index + (key === "ArrowLeft" ? -1 : 1);
      part.highlight(x(targets[Math.min(targets.length-1,Math.max(0,next))].position)/286);
    };
    part.highlight(part.hover);
  }
