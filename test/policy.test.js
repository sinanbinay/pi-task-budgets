import test from "node:test";
import assert from "node:assert/strict";
import register, { classify, tune, preview } from "../index.js";

const p = {model:"demo",messages:[{role:"system",content:"Base"}]};
for (const [q, task, cap] of [
  ["Count rows in events.jsonl","batch",512],
  ["veri.csv dosyasındaki toplam tutarı hesapla","batch",512],
  ["Hello","quick",640],["Build a game in index.html","build",4096],
  ["Debug the total in records.csv","deep",12288],
]) test(q, () => {
  assert.equal(classify(q),task);
  const out=tune(p,task,"high");
  assert.equal(out.reasoning_budget_tokens,cap);
  assert.equal(out.temperature,cap<1000?0.2:1);
  assert.equal(out.max_tokens,cap<1000?8192:32768);
});
test("manual levels, lower caps and legacy field",()=>{
  assert.equal(tune(p,"batch","off"),undefined);
  assert.equal(tune(p,"batch","max"),undefined);
  assert.equal(tune({...p,enable_thinking:false},"deep","high"),undefined);
  assert.equal(tune({...p,reasoning_budget_tokens:0},"deep","high"),undefined);
  assert.equal(tune(p,"batch","xhigh").reasoning_budget_tokens,24576);
  assert.equal(tune(p,"build","low").reasoning_budget_tokens,640);
  const a=tune({...p,max_completion_tokens:200,reasoning_budget:175},"batch","high");
  assert.equal(a.reasoning_budget_tokens,150);
  assert.equal(a.max_tokens,undefined);
  assert.equal(a.reasoning_budget,undefined);
  assert.equal(tune({...p,reasoning_budget_tokens:99},"deep","high").reasoning_budget_tokens,99);
});
test("batch hint is idempotent and leaves input intact",()=>{
  const a=tune(p,"batch","high");
  assert.match(a.messages[0].content,/one local script/);
  assert.deepEqual(a,tune(a,"batch","high"));
  assert.equal(p.messages[0].content,"Base");
});
test("preview patterns",()=>{
  assert.ok(preview({toolName:"read",input:{path:"sample.tsv"}}));
  for(const command of ["ls && head -c 600 file.jsonl","/bin/cat rows.csv"]) assert.ok(preview({toolName:"bash",input:{command}}));
  assert.ok(!preview({toolName:"bash",input:{command:"python3 summary.py rows.csv"}}));
});
test("model scope, lifecycle and guard",()=>{
  const h={};
  register({on:(k,v)=>{h[k]=v},getThinkingLevel:()=>"high"});
  const ctx={model:{id:"demo",baseUrl:"http://127.0.0.1:8080/v1",api:"openai-completions"}};
  const start=()=>h.before_agent_start({prompt:"Count rows in t.csv"},ctx);
  const request=()=>h.before_provider_request({payload:p},ctx);
  const tool=()=>h.tool_call({toolName:"read",input:{path:"t.csv"}},ctx);
  delete process.env.PI_BUDGET_MODEL;
  start(); assert.equal(request(),undefined);
  process.env.PI_BUDGET_MODEL="demo";
  start(); assert.equal(request().reasoning_budget_tokens,512); assert.ok(tool().block);
  h.agent_end(); assert.equal(request(),undefined); assert.equal(tool(),undefined);
  for(const baseUrl of ["https://example.org","http://localhost.example.org","http://localhost@evil.example","bad"]) {
    ctx.model.baseUrl=baseUrl;start();assert.equal(request(),undefined);assert.equal(tool(),undefined);
  }
  ctx.model.baseUrl="http://localhost:8080";ctx.model.id="other";start();assert.equal(request(),undefined);
});
