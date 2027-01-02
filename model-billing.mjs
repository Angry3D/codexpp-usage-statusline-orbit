import { readFile } from "node:fs/promises";
import { querySupplier, readGateway, supplierInventory } from "./suppliers.mjs";

const creditLinks = new Map([
  ["proProject", "https://github.com/130040167/codexpp-usage-statusline-remix"],
  ["proAuthor", "https://github.com/130040167"],
  ["prismProject", "https://github.com/RMvdesi/obsidian-prism"],
  ["prismAuthor", "https://github.com/RMvdesi"],
]);

// 只允许读取安装包随附的原文，不把页面参数拼进文件路径。
const noticeFiles = new Map([
  ["prismCredits", "vendor/prism/THIRD_PARTY_NOTICES.md"],
  ["prismNotice", "vendor/prism/NOTICE"],
  ["prismLicense", "vendor/prism/LICENSE"],
  ["statuslineLicense", "LICENSE"],
  ["iconLicense", "assets/lucide-LICENSE.txt"],
]);

// 管理器的设置页不允许弹窗。仅在点击署名时打开固定地址，不接收页面传入的 URL 或命令。
async function openInBrowser(url) {
  const app = process.platform === "darwin" ? "/usr/bin/open"
    : process.platform === "win32" ? `${process.env.SystemRoot}\\explorer.exe` : "/usr/bin/xdg-open";
  const { execFile } = await import("node:child_process");
  return new Promise(resolve => {
    execFile(app, [url], { windowsHide: true, timeout: 10000 }, error => resolve(!error));
  });
}

export default function modelBilling({ loadGateway = readGateway, query = querySupplier, openBrowser = openInBrowser } = {}) {
  const cache = new Map();
  const pending = new Map();

  return {
    async openCredit({ target } = {}) {
      const url = creditLinks.get(target);
      return url ? openBrowser(url) : false;
    },
    async readNotice({ id } = {}) {
      const file = noticeFiles.get(id);
      return file ? readFile(new URL(file, import.meta.url), "utf8") : null;
    },
    async rolloutTurnEvents({ id }) {
      const { rolloutTurnEvents } = await import("./compact-usage.mjs");
      return rolloutTurnEvents(id);
    },
    async rolloutCompactions({ id }) {
      const { rolloutCompactions } = await import("./compact-usage.mjs");
      return rolloutCompactions(id);
    },
    async requestHistory({ id }) {
      const { requestHistory } = await import("./request-log.mjs");
      return requestHistory(id);
    },
    async rolloutUsageEvents({ id }) {
      const { rolloutUsageEvents } = await import("./compact-usage.mjs");
      return rolloutUsageEvents(id);
    },
    async compactUsage({ id }) {
      const { compactUsage } = await import("./compact-usage.mjs");
      return compactUsage(id);
    },
    async billing({ id } = {}) {
      if (typeof id !== "string" || !id || id.length > 128) return null;
      const cached = cache.get(id);
      if (cached && Date.now() - cached.at < (cached.value ? 60_000 : 15_000)) return cached.value;
      if (pending.has(id)) return pending.get(id);

      const task = (async () => {
        const gateway = await loadGateway();
        const provider = gateway.providers?.find((item) =>
          item.enabled !== false && (item.id === id || item.relay?.id === id));
        if (!provider?.relay?.id) return null;
        const [entry] = supplierInventory(gateway, [{ id: "billing", providerId: provider.relay.id }]);
        if (!entry?.queryable) return null;
        const result = await query(gateway, entry);
        const amount = result?.balance?.amount;
        const unit = result?.balance?.unit;
        const ratio = Number.isFinite(result?.ratio) && result.ratio >= 0 ? result.ratio : null;
        const balance = Number.isFinite(amount) && typeof unit === "string" && unit.length <= 16 ? { amount, unit } : null;
        return ratio !== null || balance ? { ratio, balance } : null;
      })().catch(() => null).then((value) => {
        cache.delete(id);
        cache.set(id, { at: Date.now(), value });
        if (cache.size > 32) cache.delete(cache.keys().next().value);
        return value;
      }).finally(() => pending.delete(id));
      pending.set(id, task);
      return task;
    },
  };
}
