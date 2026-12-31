import { DatabaseSync } from "node:sqlite";
import { open } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = process.env.CODEX_HOME || join(homedir(), ".codex");
const cache = new Map();

function readRows(file, sql, id) {
  const path = join(home, file);
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, {readOnly:true});
  try { return db.prepare(sql).all(id); }
  finally { db.close(); }
}

// 只保留计数。用户发出新消息后，上一轮推理才进入历史估算。
function item(state, q) {
  if (!q || typeof q !== "object") return;
  if (q.type === "message" && q.role === "user") state.history = state.reasoning;
  if (q.type === "reasoning" && typeof q.encrypted_content === "string") {
    state.reasoning += Math.ceil(Math.max(0, Math.floor(q.encrypted_content.length * 3 / 4) - 650) / 4);
  }
  if (q.type === "function_call_output" && typeof q.output === "string") {
    // 部分工具输出没有 call_id，仍要计入输出正文。
    const idLength = typeof q.call_id === "string" ? q.call_id.length : 0;
    state.extra += Math.ceil((Buffer.byteLength(q.output) + idLength) / 4);
  }
}

function consume(state, line) {
  if (!/"type"\s*:\s*"(?:response_item|compacted|token_usage_record|event_msg)"/.test(line)) return;
  let row;
  try {
    row = JSON.parse(line);
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  const {type, payload:q, timestamp} = row;
  if (!q || typeof q !== "object") return;
  if (type === "compacted") {
    state.history = state.reasoning = 0;
    if (Array.isArray(q.replacement_history)) {
      for (const entry of q.replacement_history) item(state,entry);
    }
    state.extra = 0;
  } else if (type === "response_item") item(state,q);
  else if (type === "token_usage_record") {
    state.turn = q.turn_id;
    state.extra = 0;
  } else if (type === "event_msg" && q.type === "item_completed" && q.item?.type === "ContextCompaction") {
    // 只传明确的起止时间，不传压缩摘要，也不从用量回落推断压缩。
    const {started_at_ms:start, completed_at_ms:end} = q;
    if (Number.isSafeInteger(start) && start > 0 && Number.isSafeInteger(end) && end > start) {
      state.compactions.push({start,end});
      if (state.compactions.length > 100) state.compactions.shift();
    }
  } else if (type === "event_msg" && ["task_started", "task_complete", "turn_aborted"].includes(q.type)) {
    if (typeof q.turn_id !== "string" || !q.turn_id || !Number.isFinite(Date.parse(timestamp))) return;
    const start = q.type === "task_started";
    if (start) state.turn = q.turn_id;
    // 只返回最近的轮次边界，不能把 task_complete 内的回复正文传给界面。
    const data = { turn: q.turn_id };
    if (!start && Number.isFinite(q.duration_ms) && q.duration_ms >= 0) data.durationMs = q.duration_ms;
    state.turnEvents.push({
      type: start ? "turn/start" : q.type === "task_complete" ? "turn/complete" : "turn/aborted",
      time: timestamp, data,
    });
    if (state.turnEvents.length > 2) state.turnEvents.shift();
  } else if (type === "event_msg" && q.type === "token_count" && q.info) {
    const at = Date.parse(timestamp);
    if (!Number.isFinite(at)) return;
    // 分段会话的累计值独立于压缩估算。只保留核对所需的计数，不传递对话内容。
    const total = q.info.total_token_usage;
    if (total && total.cached_input_tokens_known !== false && total.cached_known !== false) {
      const { input_tokens, cached_input_tokens, output_tokens, total_tokens } = total;
      if ([input_tokens, cached_input_tokens, output_tokens, total_tokens].every(Number.isSafeInteger)) {
        state.usageEvents.push({ type: "token/usage", time: timestamp, data: {
          total: { input_tokens, cached_input_tokens, output_tokens, total_tokens },
        } });
        if (state.usageEvents.length > 8) state.usageEvents.shift();
      }
    }
    const native = q.info.last_token_usage?.total_tokens;
    if (!Number.isSafeInteger(native) || native < 0) return;
    const reasoning = q.info.last_usage_includes_reasoning ? 0 : state.history;
    // 压缩完成后的 token_count 是新窗口的直接读数，不是一次模型调用。
    const usage = q.info.last_token_usage;
    const reset = q.info.last_usage_includes_reasoning === true && usage.input_tokens === 0 && usage.output_tokens === 0;
    state.rows.push({at,turn:state.turn,native,window:q.info.model_context_window,reasoning,extra:state.extra,reset});
    if (state.rows.length > 160) state.rows.shift();
  }
}

async function update(id) {
  const path = readRows("state_5.sqlite", "SELECT rollout_path FROM threads WHERE id=?", id)[0]?.rollout_path;
  if (!path) return { rows: [], usageEvents: [], turnEvents: [], compactions: [] };
  const fd = await open(path,"r");
  let state = cache.get(id);
  try {
    const {size,ino} = await fd.stat();
    if (state?.path !== path || state.ino !== ino || size < state.offset) {
      state = {path,ino,offset:0,reasoning:0,history:0,extra:0,rows:[],usageEvents:[],turnEvents:[],compactions:[]};
    } else state = {...state,rows:state.rows.slice(),usageEvents:state.usageEvents.slice(),
      turnEvents:state.turnEvents.slice(),compactions:state.compactions.slice()};
    // 固定读取边界，写到一半的最后一行留给下次增量读取。
    if (size > state.offset) {
      const stream = fd.createReadStream({start:state.offset,end:size-1,autoClose:false,highWaterMark:262144});
      // 用原始字节定位换行，坏掉的 UTF-8 和跨块汉字都不会使下次读取错位。
      const parts = [];
      for await (const chunk of stream) {
        let start = 0;
        for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
          const last = chunk.subarray(start, end);
          const line = parts.length ? Buffer.concat([...parts, last]) : last;
          parts.length = 0;
          state.offset += line.length + 1;
          consume(state, line.toString("utf8"));
          start = end + 1;
        }
        if (start < chunk.length) parts.push(chunk.subarray(start));
      }
    }
    cache.delete(id);
    cache.set(id,state);
    if (cache.size > 4) cache.delete(cache.keys().next().value);
  } finally { await fd.close(); }
  return state;
}

const pending = new Map();
function readRollout(id) {
  if (typeof id !== "string" || !id) throw new TypeError("缺少会话 ID");
  if (!pending.has(id)) pending.set(id,update(id).finally(()=>pending.delete(id)));
  return pending.get(id);
}

export async function rolloutUsageEvents(id) {
  return (await readRollout(id)).usageEvents;
}

export async function rolloutTurnEvents(id) {
  return (await readRollout(id)).turnEvents;
}

export async function rolloutCompactions(id) {
  return (await readRollout(id)).compactions;
}

export async function compactUsage(id) {
  const state = await readRollout(id);
  if (!state.rows.length) return [];
  let logs;
  try {
    logs = readRows("logs_2.sqlite", `SELECT ts*1000+ts_nanos/1000000 AS at, substr(feedback_log_body,-1024) AS body
      FROM logs WHERE thread_id=? AND target='codex_core::session::turn'
      AND feedback_log_body LIKE '%post sampling token usage%' ORDER BY ts DESC,ts_nanos DESC LIMIT 160`,id);
  } catch (error) {
    // 日志表升级不应阻断会话记录的估算；锁冲突等暂时性失败仍交给上层重试。
    if (!/no such (table|column):/i.test(error.message)) throw error;
    logs = [];
  }
  const samples = logs.flatMap(({at,body}) => {
    // 字段次序可变，只接受 Total 口径的完整采样。
    const sample = body.match(/post sampling token usage\s+(.+)/)?.[1];
    if (!sample || !/(?:^|\s)auto_compact_limit_scope=Total(?:\s|$)/.test(sample)) return [];
    const turn = sample.match(/(?:^|\s)turn_id=(\S+)/)?.[1];
    const total = Number(sample.match(/(?:^|\s)auto_compact_scope_tokens=(\d+)(?:\s|$)/)?.[1]);
    const window = Number(sample.match(/(?:^|\s)full_context_window_limit=Some\((\d+)\)(?:\s|$)/)?.[1]);
    if (!turn || !Number.isSafeInteger(total) || !Number.isSafeInteger(window) || window <= 0) return [];
    const limit = Number(sample.match(/(?:^|\s)auto_compact_scope_limit=Some\((\d+)\)(?:\s|$)/)?.[1]);
    return [{at,turn,total,window,...(Number.isSafeInteger(limit) && limit > 0 && limit <= window ? {limit} : {})}];
  });
  return state.rows.map(row => {
    const {at,turn,native,window,reasoning,extra,reset} = row;
    const match = !reset && samples.find(s=>s.turn===turn && s.window===window && Math.abs(s.at-at)<=500 &&
      !state.rows.some(r=>r!==row && r.turn===turn && r.window===window && Math.abs(s.at-r.at)<=Math.abs(s.at-at)));
    // 压缩回落没有对应的采样日志。只沿用同轮、同窗口最近确认的阈值，不沿用已用量。
    const limit = match ? match.limit : samples.find(s=>s.turn===turn && s.window===window && s.at<=at)?.limit;
    const point = {at,native,window,...(limit ? {limit} : {})};
    if (reset) return {...point,total:native,actual:true};
    return {...point,reasoning,extra,total:match?.total ?? native+reasoning+extra,actual:!!match};
  });
}
