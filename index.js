import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";

// A single local model, selected explicitly by the operator.
function matches(model) {
  const id = process.env.PI_BUDGET_MODEL;
  if (!id || id !== model?.id || model.api !== "openai-completions") return false;
  try {
    const url = new URL(model.baseUrl);
    return url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      !url.username && !url.password;
  } catch {
    return false;
  }
}

const profiles = {
  batch: 512, quick: 640, build: 4096, deep: 12288, xhigh: 24576,
};

export function classify(prompt) {
  const s = prompt.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replaceAll("ı", "i");
  if (/architecture|root cause|debug|multi.step|complex|refactor|algorithm|deep analysis|mimari|kok neden|hata ayikla|cok adimli|karmasik|refaktor|algoritma|matematik|derin|senkron/.test(s)) return "deep";
  if (/index\.html|build (?:an? )?(?:app|game)|write (?:a )?(?:function|code)|implement|oyun(?:u)? yap|kod yaz|fonksiyon yaz|modulu duzelt|\.py\b.*duzelt|tek html/.test(s)) return "build";
  const dataset = /\.(?:csv|jsonl|tsv|ndjson)\b|batch data|records|rows|toplu veri|kayitlari|satirlari/.test(s);
  if (dataset && /aggregate|summari[sz]e|group|filter|dedup|\b(?:sum|count|total|calculate)\b|hesapla|grupla|filtrele|toplam|sayisini|tekillestir|ozetle/.test(s)) return "batch";
  return prompt.length > 600 || /detailed|comprehensive|detayli|kapsamli|ayrintili|gelistir|analiz et|capraz kontrol|celiskileri coz/.test(s) ? "deep" : "quick";
}

const hint = "Use one local script directly. Skip ls, head, read and raw previews. Infer fields from the request. Never print raw records or IDs. For grouped counts, sum final group counts after filtering to get the total. Verify once.";

export function tune(p, task, level) {
  if (["off", "max"].includes(level) || p.enable_thinking === false ||
      p.chat_template_kwargs?.enable_thinking === false ||
      ["none","off"].includes(p.reasoning_effort) ||
      p.reasoning_budget_tokens === 0 || p.reasoning_budget === 0) return;
  const profile = level === "xhigh" ? "xhigh" :
    ["minimal", "low"].includes(level) && task !== "batch" ? "quick" : task;
  const low = profile === "batch" || profile === "quick";
  const cap = low ? 8192 : 32768;
  const positive = n => Number.isFinite(n) && n > 0 ? n : Infinity;
  const total = Math.min(cap, positive(p.max_completion_tokens), positive(p.max_tokens));
  const out = { ...p };
  if ("max_completion_tokens" in p) out.max_completion_tokens = total;
  if ("max_tokens" in p || !("max_completion_tokens" in p)) out.max_tokens = total;
  out.reasoning_budget_tokens = Math.min(profiles[profile], positive(p.reasoning_budget),
    positive(p.reasoning_budget_tokens), Math.max(1, Math.floor(total * 0.75)));
  delete out.reasoning_budget;
  out.reasoning_effort = low ? "low" : p.reasoning_effort || "high";
  out.temperature = low ? 0.2 : 1;
  out.top_p = low ? 0.9 : 0.95;
  out.top_k = 20;
  out.presence_penalty = 0;
  if (!low) Object.assign(out, { min_p: 0, repetition_penalty: 1 });
  if (task === "batch" && Array.isArray(p.messages)) {
    const i = p.messages.findIndex(m => ["system","developer"].includes(m.role) && typeof m.content === "string");
    if (i >= 0 && !p.messages[i].content.includes(hint)) {
      out.messages = p.messages.slice();
      out.messages[i] = { ...p.messages[i], content: p.messages[i].content + "\n" + hint };
    }
  }
  return out;
}

// A narrow mistake catcher, not a sandbox. Scripts and indirect paths can bypass it.
export function preview(event) {
  const raw = /\.(csv|tsv|jsonl|ndjson)\b/i;
  if (event.toolName === "read") return raw.test(event.input?.path || "");
  const cmd = event.input?.command || "";
  return event.toolName === "bash" && raw.test(cmd) &&
    /(?:^|[;&|\n])\s*(?:\/[^\s]+\/)?(?:head|tail|cat|less|more|cut|sed|awk|grep|rg)\s/.test(cmd);
}

// Check the delivered JSON, independently of the script that produced it.
const schemas = [
  ["total", "groups", "count", "seconds"],
  ["toplam", "alanlar", "adet", "saniye"],
];
const record = x => x !== null && typeof x === "object" && !Array.isArray(x);
const count = x => Number.isSafeInteger(x) && x >= 0;

export function checkTotals(data) {
  if (!record(data)) return;
  const schema = schemas.find(([total, groups]) => Object.hasOwn(data, groups) &&
    (Object.hasOwn(data, total) || Object.keys(data).length === 1));
  if (!schema) return;
  const [total, groups, field, duration] = schema;
  if (!record(data[groups]) || !count(data[total])) return "Invalid total or group map.";
  let sum = 0;
  for (const group of Object.values(data[groups])) {
    if (!record(group) || !count(group[field])) return "Invalid group count.";
    if (Object.hasOwn(group, duration) && (!Number.isFinite(group[duration]) || group[duration] < 0))
      return "Invalid group duration.";
    sum += group[field];
  }
  if (sum !== data[total]) return "Total differs from the sum of group counts. Count accepted records only.";
  return null;
}

function newReport(prompt, cwd) {
  if (!cwd || !/\b(?:write|save|yaz|kaydet)\b/i.test(prompt)) return;
  // Only one simple, explicitly named JSON output in the working directory.
  const files = new Set([...prompt.matchAll(/(?:^|[\s`"'])([\p{L}\p{N}_-]+\.json)(?=$|[\s`"',;:]|\.(?=\s|$))/giu)].map(m => m[1]));
  if (files.size !== 1) return;
  const path = join(cwd, [...files][0]);
  return lstatSync(path, {throwIfNoEntry:false}) ? undefined : path;
}

function verifyFile(path) {
  const st = lstatSync(path, {throwIfNoEntry:false});
  if (!st) return;
  if (!st.isFile() || st.nlink !== 1 || st.size > 1048576) return "Cannot verify this output safely.";
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const now = fstatSync(fd);
    if (now.dev !== st.dev || now.ino !== st.ino || now.size !== st.size) return "Output changed during verification.";
    const buf = Buffer.alloc(st.size);
    if (readSync(fd, buf, 0, buf.length, 0) !== buf.length) return "Incomplete output.";
    return checkTotals(JSON.parse(buf.toString("utf8")));
  } finally {
    closeSync(fd);
  }
}

export default function taskBudgets(pi) {
  register(pi, matches, false);
}

// Use only the report check when the host already sets its own budgets.
export function registerGroupedCounts(pi, accepts) {
  register(pi, accepts, true);
}

function register(pi, accepts, checksOnly) {
  let task, report;
  const reset = () => { task = report = undefined; };
  pi.on("session_start", reset);
  pi.on("agent_end", reset);
  pi.on("before_agent_start", (event, ctx) => {
    reset();
    if (!accepts(ctx.model)) return;
    task = classify(event.prompt || "");
    if (task === "batch" && process.env.PI_GROUP_CHECK !== "0") {
      try { report = newReport(event.prompt, ctx.cwd); }
      catch { report = undefined; }
    }
  });
  pi.on("tool_result", (event, ctx) => {
    if (!report || !accepts(ctx.model) || event.isError ||
        !["bash", "write", "edit"].includes(event.toolName)) return;
    let problem;
    try {
      problem = verifyFile(report);
    } catch {
      problem = "Cannot read a complete JSON output.";
    }
    if (problem === undefined) return;
    const text = problem ? "Batch check failed. " + problem + " Fix and verify before reporting success."
      : "Batch check passed: group counts add up to the total.";
    return { content: [...event.content, { type: "text", text }], isError: !!problem };
  });
  if (checksOnly) return;
  pi.on("before_provider_request", (event, ctx) => {
    if (!task || !accepts(ctx.model) || event.payload?.model !== ctx.model.id) return;
    return tune(event.payload, task, pi.getThinkingLevel());
  });
  pi.on("tool_call", (event, ctx) => {
    if (task === "batch" && accepts(ctx.model) && preview(event)) {
      return { block: true, reason: "Batch preview blocked. Use a script to inspect keys and types, then verify aggregates without printing raw records." };
    }
  });
}
