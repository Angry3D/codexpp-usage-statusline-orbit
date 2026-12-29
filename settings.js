// 应用内设置沿用宿主的开关样式与逐项保存行为。停用时由宿主回退到清单表单。
function orbitRenderSettings({ container, config, saveConfig }, backend) {
  const fields = [
    ["showBottom", "显示底部栏", "在输入框下方显示会话统计、用量和上下文。"],
    ["showRequest", "显示请求状态栏", "在输入框右上方显示请求进度、耗时和请求详情入口。"],
  ];
  const panel = document.createElement("div");
  panel.className = "codex-plus-ext-config";
  panel.innerHTML = fields.map(([key, title, description]) => `
    <div class="codex-plus-ext-config-row">
      <div class="codex-plus-ext-config-label">
        <label for="orbit-setting-${key}">${title}</label>
        <div class="codex-plus-ext-config-description">${description}</div>
      </div>
      <div class="codex-plus-ext-config-control">
        <button id="orbit-setting-${key}" type="button" role="switch" class="codex-plus-toggle"><span></span></button>
      </div>
    </div>`).join("") + `
    <div class="codex-plus-ext-config-description" style="padding-top:12px;line-height:1.8">
      <div>
        基于 <a href="https://github.com/130040167/codexpp-usage-statusline-remix" target="_blank" rel="noopener noreferrer">用量状态栏 Pro</a>
        ·&nbsp;<a href="https://github.com/130040167" target="_blank" rel="noopener noreferrer">@130040167</a>
      </div>
      <div>
        试管组件源自 <a href="https://github.com/RMvdesi/obsidian-prism" target="_blank" rel="noopener noreferrer">Obsidian Prism</a>
        ·&nbsp;<a href="https://github.com/RMvdesi" target="_blank" rel="noopener noreferrer">@RMvdesi</a>
      </div>
      <style>
        .orbit-notices { overflow-wrap: anywhere; user-select: text; }
        .orbit-notices summary { cursor: pointer; width: fit-content; color: var(--codex-plus-success, LinkText);
          text-decoration: underline; text-underline-offset: 3px; }
        .orbit-notices summary:hover { text-decoration-thickness: 2px; }
        .orbit-notices dl { margin: 8px 0 12px; border-top: 1px solid var(--codex-plus-border, #80808038); line-height: 1.6; }
        .orbit-notices dt { margin-top: 10px; font-weight: 550; color: var(--codex-plus-text, inherit); }
        .orbit-notices dd { margin: 2px 0 0; }
        .orbit-notices select { font: inherit; max-width: 100%; color: var(--codex-plus-text, inherit); padding: 5px 8px;
          border: 1px solid var(--codex-plus-border, #80808038); border-radius: 5px; background: transparent; }
        .orbit-notices pre { margin: 10px 0 0; max-height: 220px; overflow: auto; white-space: pre-wrap;
          font: inherit; line-height: 1.6; color: var(--codex-plus-text, inherit); padding-right: 6px; }
      </style>
      <details class="orbit-notices">
        <summary>第三方开源声明</summary>
        <dl>
          <dt>用量状态栏 Pro · AGPL-3.0</dt>
          <dd>130040167、sueenthear、BigPizzaV3（Codex++）</dd>
          <dt>Obsidian Prism · GPL-3.0-only</dt>
          <dd>试管组件：RMvdesi</dd>
          <dd>上游贡献：0DNANCY、ATtacK030130（AG Pulse）、LLYSH-HANNARI（月上寒）、yiheng8023、Apollyonin</dd>
          <dd>设计参考：Nwflower、Microqian2th、mobius、claudenoshujin（lulu）、wp3171216237（chimney）</dd>
          <dt>Lucide · ISC / Feather · MIT</dt>
          <dd>Lucide Icons and Contributors、Cole Bemis</dd>
        </dl>
        <select aria-label="许可与声明原文">
          <option value="">查看许可与声明原文</option>
          <option value="prismCredits">Prism 上游贡献者与第三方许可</option>
          <option value="prismNotice">Prism 原作者声明</option>
          <option value="prismLicense">Prism 许可 · GPL-3.0-only</option>
          <option value="statuslineLicense">用量状态栏许可 · AGPL-3.0</option>
          <option value="iconLicense">Lucide 与 Feather 许可 · ISC / MIT</option>
        </select>
        <pre hidden tabindex="0" aria-label="声明原文"></pre>
      </details>
    </div>
    <div role="status" class="codex-plus-ext-config-status"></div>`;
  const status = panel.querySelector('[role="status"]');
  const notice = panel.querySelector(".orbit-notices select");
  const original = panel.querySelector(".orbit-notices pre");
  notice.onchange = async () => {
    const id = notice.value;
    original.hidden = !id;
    original.scrollTop = 0;
    original.textContent = id ? "正在读取…" : "";
    if (!id) return;
    try {
      const text = await backend.call("readNotice", { id });
      if (!text) throw new Error();
      if (notice.value === id) original.textContent = text;
    } catch {
      if (notice.value === id) original.textContent = "无法读取原文，请确认插件已启用，或查看安装包内的许可文件。";
    }
  };
  const switches = [...panel.querySelectorAll('[role="switch"]')];
  switches.forEach((button, index) => {
    const [key] = fields[index];
    function show(checked) {
      button.dataset.enabled = String(checked);
      button.setAttribute("aria-checked", String(checked));
    }
    show(config[key] !== false);
    button.onclick = async () => {
      const next = button.dataset.enabled !== "true";
      for (const item of switches) item.disabled = true;
      status.textContent = "";
      show(next);
      try {
        const saved = await saveConfig({ [key]: next });
        show(saved?.[key] ?? next);
      } catch {
        show(!next);
        status.textContent = "未能保存，请重试。";
      } finally {
        for (const item of switches) item.disabled = false;
      }
    };
  });
  container.append(panel);
  return () => panel.remove();
}
