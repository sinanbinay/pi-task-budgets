import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register, { checkTotals } from "../index.js";

test("independent count check catches input size mistaken for accepted rows", () => {
  const data = {toplam:2400,alanlar:{a:{adet:156},b:{adet:154},c:{adet:156},d:{adet:155}}};
  assert.match(checkTotals(data),/differs/);
  assert.equal(checkTotals({...data,toplam:621}),null);
  assert.equal(checkTotals({total:0,groups:{}}),null);
  assert.equal(checkTotals({total:1,groups:{a:{count:1,seconds:3.5}}}),null);
  assert.equal(checkTotals({unrelated:1}),undefined);
  for (const count of [-1,1.5,"1",false]) {
    assert.match(checkTotals({total:1,groups:{a:{count}}}),/Invalid/);
  }
});

test("tool hook rejects wrong output, accepts correction and never follows links", t => {
  const cwd = mkdtempSync(join(tmpdir(),"budget-check-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const model = {id:"demo",api:"openai-completions",baseUrl:"http://localhost:1234"};
  const h = {};
  process.env.PI_BUDGET_MODEL="demo";
  register({on:(k,v)=>{h[k]=v}});
  const ctx={cwd,model};
  const start=prompt=>h.before_agent_start({prompt},ctx);
  const tool=()=>h.tool_result({toolName:"bash",content:[],isError:false},ctx);
  const out=join(cwd,"ozet.json");
  start("veri.jsonl toplam hesapla. Sadece ozet.json yaz.");
  assert.equal(tool(),undefined);
  writeFileSync(out,'{"toplam":2,"alanlar":{"A":{"adet":1}}}');
  assert.equal(tool().isError,true);
  writeFileSync(out,'{"toplam":1,"alanlar":{"A":{"adet":1}}}');
  assert.equal(tool().isError,false);
  writeFileSync(out,"{");
  assert.equal(tool().isError,true);
  h.agent_end();
  assert.equal(tool(),undefined);
  start("Count rows in events.jsonl. Write ozet.json");
  assert.equal(tool(),undefined);
  start("Count rows in events.jsonl. Write summary.json");
  symlinkSync(out,join(cwd,"summary.json"));
  assert.match(tool().content[0].text,/safely/);
});

test("an internally consistent wrong answer still requires the external reference", () => {
  assert.equal(checkTotals({total:2,groups:{A:{count:2}}}),null);
  assert.match(checkTotals({total:2,groups:{A:{count:1,seconds:-1}}}),/duration/);
});

test("check-only integration leaves sampling alone and respects opt-out", async t => {
  const {registerGroupedCounts} = await import("../index.js");
  const cwd = mkdtempSync(join(tmpdir(),"budget-private-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const h = {};
  registerGroupedCounts({on:(k,v)=>{h[k]=v}}, model=>model.id==="local");
  assert.equal(h.before_provider_request,undefined);
  assert.equal(h.tool_call,undefined);
  const ctx = {cwd, model:{id:"local"}};
  const report = name=>h.before_agent_start({prompt:"Count rows in a.csv. Save "+name},ctx);
  const tool = ()=>h.tool_result({toolName:"write",content:[],isError:false},ctx);
  const prev = process.env.PI_GROUP_CHECK;
  try {
    process.env.PI_GROUP_CHECK="0";
    report("old.json");
    writeFileSync(join(cwd,"old.json"),'{"total":3,"groups":{}}');
    assert.equal(tool(),undefined);
    delete process.env.PI_GROUP_CHECK;
    report("new.json");
    writeFileSync(join(cwd,"new.json"),'{"total":3,"groups":{}}');
    assert.equal(tool().isError,true);
    h.agent_end();
    assert.equal(tool(),undefined);
  } finally {
    if (prev===undefined) delete process.env.PI_GROUP_CHECK;
    else process.env.PI_GROUP_CHECK=prev;
  }
});
