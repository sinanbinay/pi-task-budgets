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

const hint = "For batch work, compute and verify in one local script when possible. Inspect only field names and types. Do not print raw records or identifiers. Avoid repeating successful checks.";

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

export default function taskBudgets(pi) {
  let task;
  const reset = () => { task = undefined; };
  pi.on("session_start", reset);
  pi.on("agent_end", reset);
  pi.on("before_agent_start", (event, ctx) => {
    reset();
    if (matches(ctx.model)) task = classify(event.prompt || "");
  });
  pi.on("before_provider_request", (event, ctx) => {
    if (!task || !matches(ctx.model) || event.payload?.model !== ctx.model.id) return;
    return tune(event.payload, task, pi.getThinkingLevel());
  });
  pi.on("tool_call", (event, ctx) => {
    if (task === "batch" && matches(ctx.model) && preview(event)) {
      return { block: true, reason: "Batch preview blocked. Use a script to inspect keys and types, then verify aggregates without printing raw records." };
    }
  });
}
