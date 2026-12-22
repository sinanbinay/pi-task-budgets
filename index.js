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

function verifyFile(path, expected) {
  const st = lstatSync(path, {throwIfNoEntry:false});
  if (!st) return;
  if (!st.isFile() || st.nlink !== 1 || st.size > 1048576) return "Cannot verify this output safely.";
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const now = fstatSync(fd);
    if (now.dev !== st.dev || now.ino !== st.ino || now.size !== st.size) return "Output changed during verification.";
    const buf = Buffer.alloc(st.size);
    if (readSync(fd, buf, 0, buf.length, 0) !== buf.length) return "Incomplete output.";
    const data=JSON.parse(buf.toString("utf8"));
    if(expected && !isDeepStrictEqual(data,expected))return "Incorrect breakdown.";
    return checkTotals(data);
  } finally {
    closeSync(fd);
  }
}

export default function taskBudgets(pi) {
  register(pi, matches, false);
  if (pi.getActiveTools && process.env.PI_SAFE_COUNTS==="1") registerSafeCounts(pi,matches);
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

// Opt in only where local reads of explicitly named cwd CSVs are permitted.
// No model-generated code. The CSV is piped to a fixed isolated stdlib parser.
import { execFileSync } from "node:child_process";
const countCsv = String.raw`
import csv,io,json,re,sys
p=json.loads(sys.argv[1])
rows=csv.reader(io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8-sig",newline=""),strict=True)
header=[s.strip().lower() for s in next(rows)]
if len(set(header))!=len(header): raise ValueError()
a,b=header.index("market"),header.index("rank")
total={k:0 for k in p["keys"]}
short=total.copy()
for row in rows:
 if not row: continue
 if len(row)!=len(header): raise ValueError()
 key=row[a].strip().upper()
 rank=row[b].strip()
 total[key]+=1
 if re.fullmatch("[0-9]+",rank) and (not p["range"] or p["range"][0]<=int(rank)<=p["range"][1]):
  short[key]+=1
print(json.dumps([total[k] if mode=="toplam" else short[k] for k,mode in p["cols"]] if p["cols"] else dict(total=sum(short.values()),groups={k:dict(count=v) for k,v in short.items()})))
`;

export function countPlan(s) {
  if (typeof s!=="string" || s.length>1200 || /[\r\n]|okuma\b|hesaplama\b|hariç|dışla|istenmiyor|örnek|yapma\b|do not|ignore|(?:\.csv).*\.csv/i.test(s)) return;
  const request=s.match(/^Count CSV ([\w-]+\.csv) by market \[([A-Z]{1,12}(?:, [A-Z]{1,12}){0,15})\] with numeric rank shortlist as JSON\.$/);
  if(request) {
    const keys=request[2].split(", ");
    if(new Set(keys).size!==keys.length)return;
    const cols=["toplam","kısa liste"].flatMap(mode=>keys.map(k=>[k,mode]));
    return {file:request[1],keys,cols,range:null};
  }
  const files = [...s.matchAll(/(?:^|\s)([\w-]+\.csv)(?=\s|$)/gi)];
  if (files.length!==1 || !/rank/i.test(s) || !/json/i.test(s) || !/hesapla|filtrele/i.test(s)) return;
  const file=files[0][1];
  const layout=s.match(/\[([^\[\]]+)\]\s*JSON\s+sayı dizisi/iu);
  if (layout && !/filtrele|sadece ilk|\d+\s*[-–]\s*\d+/iu.test(s) && /sayısal rank/iu.test(s) && /dosyaya yazma/iu.test(s)) {
    const cols=layout[1].split(",").map(part=>part.trim().match(/^([A-Za-z]{1,12})\s+(toplam|kısa liste)$/u));
    if (!cols.length || cols.length>32 || cols.some(x=>!x)) return;
    const fields=cols.map(([,k,v])=>[k.toUpperCase()==="GLOBAL"?"G":k.toUpperCase(),v]);
    return {file,keys:[...new Set(fields.map(x=>x[0]))],cols:fields,range:null};
  }
  const range=s.match(/rank\s+(\d+)\s*[-–]\s*(\d+)\s+dahil/iu);
  const output=s.match(/\s([\w-]+\.json)\s+dosyasına/iu);
  if (range && output && /market.*grupla/iu.test(s) && /"groups"/.test(s) && /\byaz\b/i.test(s)) {
    const keys=[...s.matchAll(/"([A-Z]{1,12})"\s*:\s*\{\s*"count"/g)].map(x=>x[1]);
    if(keys.length && new Set(keys).size===keys.length && +range[1]<=+range[2] && Number.isSafeInteger(+range[2]))
      return {file,keys,cols:[],range:range.slice(1).map(Number),output:output[1]};
  }
}

export function countLocal(cwd,plan) {
  if(!/^[\w-]+\.csv$/i.test(plan.file)) throw Error("Invalid input");
  const path=join(cwd,plan.file);
  const st=lstatSync(path);
  if(!st.isFile()||st.nlink!==1||st.size>8388608) throw Error("Unsafe input");
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const now=fstatSync(fd),buf=Buffer.alloc(st.size);
    if(st.dev!==now.dev||st.ino!==now.ino||st.size!==now.size||now.nlink!==1||
      readSync(fd,buf,0,buf.length,0)!==buf.length||fstatSync(fd).ctimeMs!==st.ctimeMs) throw Error();
    return JSON.parse(execFileSync("/usr/bin/python3",["-ISB","-c",countCsv,JSON.stringify(plan)],
      {input:buf,timeout:3000,env:{},stdio:["pipe","pipe","pipe"]}));
  } catch { throw Error("Cannot safely count input"); } finally {closeSync(fd);}
}

import { isDeepStrictEqual } from "node:util";
export function registerSafeCounts(pi,accepts) {
  let job;
  const reset=()=>{job=undefined};
  for(const name of ["agent_end","session_start","session_switch"]) pi.on(name,reset);
  pi.on("before_agent_start",(e,c)=>{
    reset();
    if(!accepts(c.model)||process.env.PI_SAFE_COUNTS==="0")return;
    const plan=countPlan(e.prompt||"");
    if(!plan) {
      if(/^Count CSV\b/i.test(e.prompt||""))job={plan:{}};
      return;
    }
    job={plan};
    const tools=pi.getActiveTools();
    try {
      if(!tools.includes("read") || (plan.output && (!tools.includes("write") || lstatSync(join(c.cwd,plan.output),{throwIfNoEntry:false}))))return;
      job.result=countLocal(c.cwd,plan);
    } catch { /* deny tools and deliver an explicit error */ }
  });
  pi.on("before_provider_request",(e,c)=>{
    if(!job)return;
    const p={...e.payload};
    const file=job.plan.output;
    if(!accepts(c.model)||p.model!==c.model.id)job.result=undefined;
    const write=job.result && file && !job.saved;
    p.tools=write?p.tools?.filter(t=>t.function?.name==="write"):[];
    if(!p.tools?.length){delete p.tools;delete p.tool_choice;}
    const instruction=!job.result?'Return only {"error":"count_unavailable"}.' :
      write ? 'Use write once to save this verified JSON to '+file+': '+JSON.stringify(job.result):
      file?'Return only OK.':'Return only this locally verified JSON array without commentary: '+JSON.stringify(job.result);
    p.messages=p.messages.map(m=>m.role==="system"&&typeof m.content==="string"?
      {...m,content:m.content.replace(hint,"")+"\n"+instruction}:m);
    return p;
  });
  pi.on("tool_call",(e,c)=>{
    if(!job)return;
    const name=job.plan.output;
    try {
      if(accepts(c.model)&&job.result && name && !job.saved && e.toolName==="write" && e.input.path===name &&
        !lstatSync(join(c.cwd,name),{throwIfNoEntry:false}) &&
        isDeepStrictEqual(JSON.parse(e.input.content),job.result)) return;
    } catch {}
    return {block:true,reason:"Protected counts allow only the verified report."};
  });
  pi.on("tool_result",(e,c)=>{
    if(!job?.plan.output||e.toolName!=="write"||e.isError)return;
    try {
      const path=join(c.cwd,job.plan.output);
      job.saved=verifyFile(path,job.result)===null;
    } catch {job.saved=false;}
  });
  pi.on("message_end",({message:m})=>{
    if(!job||m.role!=="assistant"||m.stopReason!=="stop"||m.content.some(x=>x.type==="toolCall"))return;
    const text=!job.result?'{"error":"count_unavailable"}':job.plan.output?
      (job.saved?"OK":'{"error":"report_not_saved"}'):JSON.stringify(job.result);
    return {message:{...m,content:[{type:"text",text}]}};
  });
}
