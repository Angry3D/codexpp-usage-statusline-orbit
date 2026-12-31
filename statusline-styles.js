  const orbitEaseOut = "cubic-bezier(.2,.8,.2,1)";

  function codexPlusUsageInstallStyle() {
    if (document.getElementById(codexPlusUsageStyleId)) return;
    const style = document.createElement("style");
    style.id = codexPlusUsageStyleId;
    style.dataset.codexPlusExt = codexPlusUsageOwner;
    style.textContent = `
      .orbit-usage,.orbit-context-panel {
        --orbit-text:light-dark(#192333,#eceef2);
        --orbit-muted:light-dark(#505c6d,#bec3cc);
        --orbit-line:light-dark(#2d487125,#d4dfff24);
        --orbit-edge:light-dark(#36547738,#d2e1fa38);
        --orbit-panel:light-dark(#fcfdff,#1b1c20);
        --orbit-surface:light-dark(#f8fafd,#212225);
        --orbit-hover:light-dark(#e9eff7,#2c3037);
        --orbit-accent:light-dark(#0862b9,#67b8ff);
        --orbit-active:light-dark(#e3efff,#202e41);
        --orbit-active-line:light-dark(#518ccd,#5aaaff);
        --orbit-teal:light-dark(#007675,#5ce1d7);
        --orbit-highlight:inset 0 1px 0 light-dark(#fff,#ffffff10);
        --orbit-shadow:var(--orbit-highlight),0 8px 24px light-dark(#142b461c,#0005);
      }
      .orbit-usage {
        display:flex;align-items:center;justify-content:center;width:100%;margin:0 auto;
        position:relative;container:orbit / inline-size;user-select:none;
        font:inherit;font-size:12px;line-height:17px;letter-spacing:0;
        color:var(--orbit-text);font-variant-numeric:tabular-nums;
      }
      .orbit-usage,.orbit-usage *{box-sizing:border-box}
      .orbit-usage [hidden],#orbit-request[hidden],#${codexPlusUsageStatusLineId}[data-hidden="true"]{display:none!important}
      #${codexPlusUsageStatusLineId}{
        display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.98fr) minmax(min(30%,112px),1.17fr);
        gap:clamp(4px,2.8%,12px);max-width:444px;margin-top:8px;
      }
      [data-codex-plus-ui-slot="composer.below"] #${codexPlusUsageStatusLineId}{margin-top:2px}
      [data-codex-plus-ui-slot="composer.below"]:has(#${codexPlusUsageStatusLineId}:not([data-hidden="true"])) [data-script-key="user:usage-statusline"]{display:none}
      .orbit-usage .codex-plus-usage-group{display:flex;justify-content:center;min-width:0;max-width:100%}
      .orbit-usage button{font:inherit;letter-spacing:0;color:inherit;background:none;border:0;cursor:pointer}
      .orbit-usage button:disabled{opacity:.48;cursor:default}
      .orbit-usage :is(button,input):focus-visible{outline:2px solid var(--orbit-accent);outline-offset:2px}
      .orbit-usage .codex-plus-usage-item{
        display:inline-flex;align-items:center;justify-content:center;gap:6px;
        min-width:0;min-height:26px;padding:2px 5px;white-space:nowrap;border-radius:6px;
      }
      .orbit-usage .codex-plus-usage-group>.codex-plus-usage-item{
        width:100%;min-height:29px;padding:3px 4px;border:1px solid transparent;border-radius:7px;
        transition:background-color .14s,border-color .14s,box-shadow .14s;
      }
      .orbit-usage [data-usage=relay]>.codex-plus-usage-item{
        border-color:var(--orbit-edge);background:var(--orbit-surface);box-shadow:var(--orbit-highlight),0 2px 4px #0000000d;
      }
      .orbit-usage .codex-plus-usage-item:not(:disabled):hover{background:var(--orbit-hover)}
      .orbit-usage [data-usage=relay]>button[aria-expanded=true]{
        border-color:var(--orbit-active-line);background:var(--orbit-active);
        box-shadow:inset 0 1px 7px #579aff22,0 0 8px #307eff1f;
      }
      .orbit-usage .codex-plus-usage-item svg{flex:none;width:15px;height:15px;color:var(--orbit-teal)}
      .orbit-usage .codex-plus-usage-value{font-weight:450}
      #${codexPlusUsageStatusLineId} button[data-usage]:hover{background:light-dark(#223d600d,#ffffff0e)}
      #${codexPlusUsageStatusLineId} button[data-usage][aria-expanded=true]{
        background:color-mix(in srgb,var(--orbit-accent) 11%,transparent);
        border-color:color-mix(in srgb,var(--orbit-accent) 22%,transparent);
      }
      #${codexPlusUsageStatusLineId} button[data-usage] svg{
        width:14px;height:14px;color:color-mix(in srgb,var(--orbit-muted) 75%,var(--orbit-teal));
      }
      #${codexPlusUsageStatusLineId} button[data-usage][aria-expanded=true] svg{color:var(--orbit-accent)}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-value{font-weight:600}
      #${codexPlusUsageStatusLineId} button[data-usage=cache]{padding-inline:0}
      .orbit-usage :is(.orbit-unit,.orbit-cache-label,.orbit-window,.codex-plus-usage-separator){
        color:color-mix(in srgb,var(--orbit-muted) 85%,transparent);font-size:11px;font-weight:400;
      }
      .orbit-usage :is([data-pending=true],.orbit-usage-note){color:light-dark(#845106,#ffd084)}
      .orbit-usage .orbit-usage-note{margin-top:6px;border-top:1px solid var(--orbit-line);padding-top:8px}
      #orbit-request{
        justify-content:flex-end;padding:0 2px 2px;--fast:var(--orbit-teal);
        --slow:light-dark(#905700,#ffcc77);--late:light-dark(#b22632,#ff949b);
      }
      #orbit-request .codex-plus-usage-group{pointer-events:auto}
      #orbit-request .codex-plus-usage-group>button{min-height:24px;padding:2px 11px;gap:7px;border-radius:20px;white-space:nowrap;flex-wrap:nowrap}
      #orbit-request .codex-plus-usage-value{flex:none}
      #orbit-request .orbit-meta:empty{display:none}
      #orbit-request .orbit-meta:not(:empty)::before{content:"·";padding-right:7px}
      #orbit-request [data-phase=idle]>button{animation:orbit-idle .3s ease 2s forwards}
      #orbit-request [data-phase=idle]>button:is(:hover,:focus-visible,[aria-expanded=true]){opacity:1!important}
      @keyframes orbit-idle{from{opacity:1}to{opacity:.75}}
      .orbit-usage .orbit-meta,.orbit-usage .orbit-error{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .orbit-usage .orbit-meta{color:var(--orbit-muted);font-weight:450;min-width:3ch}
      .orbit-usage .orbit-error{max-width:30%;color:var(--late)}
      .orbit-usage .codex-plus-usage-relay-dot{width:7px;height:7px;border-radius:50%;flex:none;background:#8b8f96}
      #orbit-request [data-band=fast] .codex-plus-usage-relay-dot{background:var(--fast)}
      #orbit-request [data-band=slow] .codex-plus-usage-relay-dot{background:var(--slow)}
      #orbit-request [data-band=late] .codex-plus-usage-relay-dot{background:var(--late)}

      .orbit-usage .codex-plus-usage-popover{
        --orbit-panel-inset:16px;--orbit-fold:translateY(6px) scale(.97);
        position:absolute;z-index:1000;bottom:calc(100% + 8px);left:50%;translate:-50% 0;transform-origin:center bottom;
        width:320px;max-width:100%;max-height:calc(100dvh - 24px);overflow:auto;overscroll-behavior:contain;
        scrollbar-width:thin;white-space:normal;text-align:left;font:inherit;color:var(--orbit-text);
        background:var(--orbit-panel);border:1px solid var(--orbit-edge);border-top-color:light-dark(#b9c9e0,#677280);
        border-radius:10px;box-shadow:var(--orbit-shadow);transition:none;
      }
      .orbit-usage [data-usage=context] .codex-plus-usage-popover{width:384px;left:auto;right:0;translate:none;transform-origin:85% bottom}
      .orbit-usage [data-usage=speed] .codex-plus-usage-popover{left:0;translate:none;transform-origin:16% bottom}
      #orbit-request .codex-plus-usage-popover{
        display:flex;flex-direction:column;width:346px;left:auto;right:0;translate:none;transform-origin:80% bottom;
        padding:12px var(--orbit-panel-inset) 10px;
      }
      #orbit-request .codex-plus-usage-popover[data-below=true]{
        bottom:auto;top:calc(100% + 8px);transform-origin:80% top;--orbit-fold:translateY(-6px) scale(.97);
      }
      @media(prefers-reduced-motion:no-preference){
        .orbit-usage .codex-plus-usage-popover:not([hidden]){
          transition:transform .18s ${orbitEaseOut},opacity .1s ${orbitEaseOut};
          @starting-style{opacity:0;transform:var(--orbit-fold)}
        }
        .orbit-usage .codex-plus-usage-popover[hidden][inert]{
          opacity:0;transform:var(--orbit-fold);pointer-events:none;
          transition:transform .11s ease-in,opacity .11s ease-in,display .11s allow-discrete;
        }
        .orbit-usage .codex-plus-usage-popover:not([hidden])::after{
          content:"";position:absolute;inset:0;border-radius:inherit;padding:1px;pointer-events:none;opacity:0;
          background:linear-gradient(110deg,transparent 37%,var(--orbit-accent) 47%,var(--orbit-teal) 52%,transparent 63%) 0 0/250% 100%;
          mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude;
          animation:orbit-edge-glint .22s linear;
        }
        .orbit-usage :is([data-usage=context],[data-usage=relay])>.codex-plus-usage-popover::after{animation-direction:reverse}
        @keyframes orbit-edge-glint{
          0%{background-position:100% 0;opacity:0}
          25%,65%{opacity:.85}
          100%{background-position:0 0;opacity:0}
        }
      }
      #orbit-request .codex-plus-usage-popover-title{flex:none}
      #orbit-request .codex-plus-usage-title-rule{margin:0}
      #orbit-request .codex-plus-usage-title-value{font-weight:500;font-size:12px;color:var(--orbit-muted)}
      #orbit-request .orbit-request-list{overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;min-height:58px}
      #orbit-request table{width:100%;table-layout:fixed;border-spacing:0;border-collapse:separate;font:inherit;color:inherit}
      #orbit-request :is(td,th){height:26px;text-align:right;padding:0 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #orbit-request th{position:sticky;top:0;background:var(--orbit-panel);color:var(--orbit-muted);height:30px;font-weight:500}
      #orbit-request :is(td,th):first-child{width:35%;text-align:left;color:var(--orbit-muted);border-radius:5px 0 0 5px}
      #orbit-request :is(td,th):last-child{width:18%;border-radius:0 5px 5px 0}
      #orbit-request tbody tr:hover{background:var(--orbit-hover)}
      #orbit-request tr[data-live=true] td{background:var(--orbit-active);font-weight:550}
      #orbit-request tr[data-live=true] td:first-child{color:var(--orbit-accent)}
      #orbit-request td[data-band=fast]{color:var(--fast)}
      #orbit-request .codex-plus-usage-popover [data-band=slow]{color:var(--slow)}
      #orbit-request .codex-plus-usage-popover [data-band=late]{color:var(--late)}
      #orbit-request .orbit-request-badge:not(:empty){margin-left:5px;font-size:11px}
      #orbit-request .orbit-request-empty{padding:18px 0 12px;text-align:center;color:var(--orbit-muted)}
      #orbit-request .orbit-request-billing{flex:none;border-top:1px solid var(--orbit-line);margin-top:8px;padding-top:6px}
      #orbit-request summary{display:flex;align-items:center;gap:8px;min-height:30px;padding:4px;border-radius:5px;cursor:pointer;list-style:none;color:var(--orbit-muted)}
      #orbit-request summary:hover{background:var(--orbit-hover)}
      #orbit-request summary:focus-visible{outline:2px solid var(--orbit-accent);outline-offset:-1px}
      #orbit-request summary strong{margin-left:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;color:var(--orbit-text)}
      #orbit-request summary :is(span,svg){flex:none}
      #orbit-request details[open] summary svg{transform:rotate(180deg)}
      #orbit-request .codex-plus-usage-row{padding:4px}
      #orbit-request .codex-plus-usage-row span{flex:none}
      @container orbit (max-width:345px){
        #orbit-request .codex-plus-usage-popover{--orbit-panel-inset:10px}
        #orbit-request :is(td,th){font-size:11px}
        #orbit-request :is(td,th):first-child{width:106px}
        #orbit-request .orbit-error{display:none}
      }
      .orbit-usage .codex-plus-usage-popover-title{
        display:flex;align-items:center;justify-content:space-between;gap:6px 10px;flex-wrap:wrap;
        width:100%;min-height:24px;padding:0;margin:0 0 8px;font-size:13px;font-weight:600;line-height:19px;
      }
      .orbit-usage button.codex-plus-usage-popover-title:hover{color:var(--orbit-accent)}
      .orbit-usage .codex-plus-usage-title-label{display:inline-flex;align-items:center;gap:6px;min-width:0}
      .orbit-usage .codex-plus-usage-title-label svg{width:15px;height:15px;flex:none;color:var(--orbit-teal)}
      .orbit-usage .codex-plus-usage-title-label img{width:14px;height:14px}
      .orbit-usage .codex-plus-usage-title-value{font-variant-numeric:tabular-nums;text-align:right}
      .orbit-usage .codex-plus-usage-title-rule{margin-bottom:10px;border-top:1px solid var(--orbit-line)}
      .orbit-usage .codex-plus-usage-row{display:flex;justify-content:space-between;gap:12px;padding:5px 0;line-height:18px;color:var(--orbit-muted)}
      .orbit-usage .codex-plus-usage-row strong{color:var(--orbit-text);font-weight:500;text-align:right;overflow-wrap:anywhere;min-width:0}
      .orbit-usage [data-usage=cache] .codex-plus-usage-scope + .codex-plus-usage-row strong{color:var(--orbit-teal)}
      .orbit-usage .codex-plus-usage-scope{
        position:relative;display:grid;grid-template-columns:repeat(var(--scopes),minmax(0,1fr));margin:0 0 6px;
        border-radius:7px;background:var(--orbit-surface);box-shadow:inset 0 0 0 1px var(--orbit-line);
      }
      .orbit-usage .codex-plus-usage-scope::before{
        content:"";position:absolute;inset:0 auto 0 0;width:calc(100% / var(--scopes));box-sizing:border-box;pointer-events:none;
        transform:translateX(calc(var(--active,0) * 100%));border:1px solid light-dark(#86add7,#496584);
        border-radius:inherit;background:var(--orbit-active);box-shadow:var(--orbit-highlight);
      }
      .orbit-usage .codex-plus-usage-scope button{position:relative;min-width:0;min-height:28px;padding:3px 2px;border:1px solid transparent;border-radius:7px;color:var(--orbit-muted)}
      .orbit-usage .codex-plus-usage-scope button[aria-checked=false]:hover{color:var(--orbit-text);background:var(--orbit-hover)}
      .orbit-usage .codex-plus-usage-scope button[aria-checked=true]{color:light-dark(#134e8a,#deedff);font-weight:500}
      @media(prefers-reduced-motion:no-preference){
        .orbit-usage .codex-plus-usage-scope::before{transition:transform .18s ${orbitEaseOut}}
        .orbit-usage .codex-plus-usage-scope button{transition:color .1s ease-out}
      }
      ${remixViewStyle}
      .orbit-usage .orbit-sheet.orbit-instrument{display:grid;grid-template-columns:30% minmax(0,1fr);padding:0}
      .orbit-usage .orbit-controls{display:flex;flex-direction:column;padding:12px var(--orbit-panel-inset) 10px;min-width:0}
      .orbit-usage .orbit-readout{display:grid;gap:5px}
      .orbit-usage :is(.orbit-readout-head,.orbit-limit){display:flex;align-items:center;gap:6px;min-height:20px;flex-wrap:wrap}
      .orbit-usage :is(.orbit-readout-head,.orbit-limit label){color:var(--orbit-muted);font:inherit}
      .orbit-usage .orbit-readout .codex-plus-usage-title-value{font:550 18px/24px ui-monospace,Menlo,monospace;text-align:left;overflow-wrap:anywhere}
      .orbit-usage .orbit-pending{align-self:flex-end;margin:0 0 6px;font-size:11px}
      .orbit-usage .orbit-gauge{
        display:grid;justify-items:center;align-content:center;min-width:0;overflow:clip;
        border-right:1px solid var(--orbit-line);background:light-dark(#eaf0f9,#ffffff03);
      }
      .orbit-usage .orbit-gauge strong{text-align:center;font-size:16px;line-height:20px;margin-bottom:8px}
      /* Keep Prism's native 96 x 220 coordinate space for both the surface and the ticks. */
      .orbit-usage .orbit-vial{position:relative;width:42px;height:220px;margin:-16px 6px -20px 0}
      .orbit-usage .orbit-glass{position:absolute;inset:0;overflow:clip}
      .orbit-usage .orbit-glass canvas{display:block;position:absolute;left:-27px;top:0;width:96px;max-width:none;height:220px}
      .orbit-usage .orbit-scale{position:absolute;left:100%;top:0;pointer-events:none}
      .orbit-usage .orbit-scale span{
        position:absolute;display:flex;align-items:center;gap:2px;transform:translateY(-50%);
        font-size:9px;line-height:12px;color:color-mix(in srgb,var(--orbit-muted) 80%,transparent);
      }
      .orbit-usage .orbit-scale span::before{content:"";width:4px;border-top:1px solid currentColor;opacity:.65}
      .orbit-usage .orbit-scale span:empty::before{width:2px;opacity:.4}
      .orbit-usage .orbit-scale span[data-reached=true]{color:var(--orbit-text)}
      .orbit-usage .orbit-scale span[data-reached=true]::before{color:var(--orbit-accent);opacity:1;box-shadow:0 0 3px currentColor}
      .orbit-usage .orbit-compress-line{
        position:absolute;left:0;width:100%;height:0;pointer-events:none;
        color:light-dark(#a65200,#ffc15c);font-size:10px;font-weight:550;white-space:nowrap;
      }
      .orbit-usage .orbit-compress-line span{position:absolute;right:calc(100% + 8px);transform:translateY(-50%)}
      .orbit-usage .orbit-compress-line::before{
        content:"";position:absolute;top:-4px;left:-6px;border-block:4px solid transparent;border-left:6px solid currentColor;
      }
      .orbit-usage .orbit-compress-line::after{
        content:"";position:absolute;left:1px;right:1px;border-top:1px dashed currentColor;
        filter:drop-shadow(0 1px 1px light-dark(#fff,#261500)) drop-shadow(0 -1px 1px light-dark(#fff,#261500));
      }
      .orbit-usage .orbit-actions svg{color:var(--orbit-accent)}
      /* 两组操作共用同一格，隐藏的一组仍参与测量，切换时不挤动面板。 */
      .orbit-usage .orbit-actions{display:grid;margin-top:auto;padding-top:10px;border-top:1px solid var(--orbit-line)}
      .orbit-usage .orbit-actions>div{grid-area:1/1;display:grid;align-items:center;gap:6px 8px}
      .orbit-usage .orbit-default-actions{grid-template-columns:repeat(2,minmax(0,1fr))}
      .orbit-usage .orbit-actions>[inert]{visibility:hidden}
      .orbit-usage .orbit-actions button{min-height:30px;padding-inline:3px;white-space:normal}
      .orbit-usage .orbit-actions button:focus-visible{outline-offset:1px}
      .orbit-usage .orbit-actions button svg{width:14px;height:14px}
      .orbit-usage .orbit-compact-prompt{grid-template-columns:minmax(0,1fr) auto auto;font-weight:550}
      .orbit-usage .orbit-compact-prompt button{
        min-width:0;padding-inline:9px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--orbit-edge),var(--orbit-highlight);
        background:light-dark(#edf1f6,#2b2e34);
      }
      .orbit-usage .orbit-compact-prompt button:last-child{background:var(--orbit-accent);color:light-dark(white,#101c2c)}
      .orbit-usage .orbit-compact-prompt button:hover{background:light-dark(#e1e7ee,#383d45)}
      .orbit-usage .orbit-compact-prompt button:last-child:hover{background:light-dark(#08539c,#86c5ff)}
      .orbit-usage .orbit-compact-prompt button:active{filter:brightness(.92)}
      .orbit-usage .codex-plus-usage-auto{display:grid;gap:2px;margin-top:10px;border-top:1px solid var(--orbit-line);padding:10px 0 6px}
      .orbit-usage .codex-plus-usage-auto:has(input:disabled){padding-block:7px 2px}
      #orbit-threshold-note{font-size:11px;line-height:15px;color:var(--orbit-muted);overflow-wrap:anywhere}
      .orbit-usage .orbit-limit output{margin-left:auto;font-weight:550}
      .orbit-usage .orbit-limit button{padding:2px;min-height:20px}
      .orbit-usage .orbit-limit button:disabled,.orbit-usage .orbit-other{display:none}
      [data-codex-plus-ui-slot="composer.below"]:has([data-script-key="user:usage-statusline"] #codex-plus-usage-statusline) .orbit-usage .orbit-other{display:block;color:light-dark(#936200,#ffd05b);cursor:help}
      .orbit-usage .orbit-limit label{cursor:help}
      .orbit-usage .orbit-limit label:hover{text-decoration:underline dotted;text-underline-offset:3px}
      #orbit-threshold{appearance:none;display:block;width:100%;min-width:0;height:24px;margin:0;padding:0;border:0;background:none;cursor:pointer}
      #orbit-threshold::-webkit-slider-runnable-track{height:4px;border-radius:4px;background:linear-gradient(to right,#228cff var(--usage-context-fill),var(--orbit-edge) var(--usage-context-fill));box-shadow:inset 0 1px 1px #ffffff45,0 1px 3px #027fff26}
      #orbit-threshold::-webkit-slider-thumb{appearance:none;width:13px;height:13px;margin-top:-4.5px;border:1px solid #adbdcf;border-radius:50%;background:#edf4fe;box-shadow:inset 0 -2px 3px #7994ad6b,0 1px 4px #0004}
      #orbit-threshold:enabled:is(:hover,:focus-visible)::-webkit-slider-thumb{box-shadow:0 0 0 4px #4398ff36}
      #orbit-threshold:disabled{height:14px;cursor:not-allowed;filter:grayscale(1);opacity:.65}
      #orbit-threshold[data-unknown=true]::-webkit-slider-thumb{visibility:hidden}

      @container orbit (min-width:436px){
        #${codexPlusUsageStatusLineId} button[data-usage=cache]{column-gap:3px}
        .orbit-usage .codex-plus-usage-separator{flex:0 1 10px}
      }
      @container orbit (max-width:435px){
        .orbit-usage .codex-plus-usage-group>.codex-plus-usage-item{padding-inline:2px;gap:4px}
        .orbit-usage .orbit-cache-label>span{display:none}
      }
      @container orbit (max-width:410px){
        #${codexPlusUsageStatusLineId} button[data-usage=cache] svg{display:none}
      }
      @container orbit (max-width:385px){
        .orbit-usage .codex-plus-usage-group>.codex-plus-usage-item{gap:3px;font-size:11px}
        .orbit-usage .orbit-sheet.orbit-instrument{grid-template-columns:86px minmax(0,1fr)}
        .orbit-usage [data-usage=context] .codex-plus-usage-popover{--orbit-panel-inset:12px}
        .orbit-usage .orbit-vial{margin-right:24px}
        .orbit-usage .orbit-compress-line span{display:none}
        .orbit-usage .orbit-scale span{gap:1px;font-size:9px}
        .orbit-usage .orbit-actions button{font-size:11px;gap:3px}
        .orbit-usage .orbit-compact-prompt{font-size:11px}
        .orbit-usage .orbit-compact-prompt button{padding-inline:7px}
        .orbit-usage .orbit-readout .codex-plus-usage-title-value{font-size:16px}
      }
      @container orbit (max-width:355px){
        #${codexPlusUsageStatusLineId} button[data-usage=speed] svg{display:none}
        .orbit-usage .codex-plus-usage-group[data-usage=cache]{margin-inline:-4px;max-width:none}
        #${codexPlusUsageStatusLineId} button[data-usage=cache]{column-gap:2px}
        .orbit-usage .orbit-window{display:none}
        .orbit-usage .orbit-sheet.orbit-instrument{grid-template-columns:62px minmax(0,1fr)}
        .orbit-usage .orbit-vial{margin-right:0}
        .orbit-usage .orbit-gauge strong{font-size:13px;justify-self:center}
        .orbit-usage .orbit-scale{display:none}
      }
      @container orbit (max-width:327px){
        .orbit-usage [data-usage=cache]>.codex-plus-usage-separator,
        .orbit-usage [data-usage=cache]>.codex-plus-usage-value:has(.orbit-cache-label){display:none}
      }
      @container orbit (max-width:295px){
        .orbit-usage .codex-plus-usage-group>.codex-plus-usage-item{flex-wrap:wrap;white-space:normal;row-gap:0}
        .orbit-usage .codex-plus-usage-separator{display:none}
        .orbit-usage .orbit-default-actions{grid-template-columns:minmax(0,1fr)}
        .orbit-usage .orbit-compact-prompt{grid-template-columns:minmax(0,1fr) auto}
        .orbit-usage .orbit-compact-prompt>div{grid-row:span 2}
      }
      @media(prefers-reduced-motion:reduce){
        .orbit-usage .orbit-glass{pointer-events:none}
        #orbit-request [data-phase=idle]>button{animation:none}
        .orbit-usage .codex-plus-usage-group>.codex-plus-usage-item{transition:none}
      }
      .turn-action-controls>[data-orbit-turn-usage]{display:inline-flex;align-items:center;min-height:20px;margin-left:6px;color:var(--color-token-text-secondary,CanvasText);font-size:12px;line-height:17px;font-variant-numeric:tabular-nums;white-space:nowrap;user-select:none}
    `;
    document.head?.appendChild(style);
  }
