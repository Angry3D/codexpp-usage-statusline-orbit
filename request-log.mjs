import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const tailBytes = 2 * 1024 * 1024;

// 只补查固定路径的日志尾部。跳过被截断的行，绝不向渲染层返回网关原文。
export async function requestHistory(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_.-]{8,128}$/.test(id)) return [];
  const dir = process.env.CODEX_PLUS_STATE_DIR || join(homedir(), ".codex-session-delete");
  const file = await open(join(dir, "request-log.jsonl"), "r").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!file) return [];
  try {
    const {size} = await file.stat();
    const offset = Math.max(0,size-tailBytes);
    const data = Buffer.alloc(size-offset);
    const {bytesRead} = await file.read(data,0,data.length,offset);
    const lines = data.toString("utf8",0,bytesRead).split("\n");
    const rows = new Map();
    for (let i = lines.length-2; i >= (offset ? 1 : 0) && rows.size < 30; --i) {
      if (!lines[i].includes(id)) continue;
      let r;
      try { r = JSON.parse(lines[i]); } catch { continue; }
      if (r?.threadId !== id && r?.threadId !== `local:${id}`) continue;
      if (typeof r.id !== "string" || !r.id || r.id.length > 128 || rows.has(r.id) ||
          r.state === "running" || typeof r.success !== "boolean" ||
          !Number.isSafeInteger(r.timestampMs) || r.timestampMs <= 0) continue;
      const number = value => Number.isFinite(value) && value >= 0 ? value : undefined;
      const usage = r.usage;
      rows.set(r.id,{
        threadId:id, id:r.id, timestampMs:r.timestampMs, startedAtMs:number(r.startedAtMs),
        durationMs:number(r.durationMs), firstTokenMs:number(r.firstTokenMs),
        model:typeof r.model === "string" && r.model.length <= 256 ? r.model : undefined,
        success:r.success && r.state !== "failed", stream:r.stream === true,
        statusCode:number(r.statusCode), attempts:number(r.attempts), autoRetries:number(r.autoRetries),
        usage:usage ? {
          inputTokens:number(usage.inputTokens), outputTokens:number(usage.outputTokens),
          cachedTokens:number(usage.cachedTokens), cachedTokensKnown:usage.cachedTokensKnown !== false && usage.cachedKnown !== false,
        } : undefined,
      });
    }
    return [...rows.values()].sort((a,b) => b.timestampMs-a.timestampMs);
  } finally {
    await file.close();
  }
}
