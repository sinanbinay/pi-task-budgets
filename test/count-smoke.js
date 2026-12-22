import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const home = mkdtempSync(join(tmpdir(), "pi-budget-"));
const received = [];
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const data of req) raw += data;
  received.push(JSON.parse(raw));
  res.writeHead(200, {"Content-Type":"text/event-stream"});
  const chunk = {id:"test",object:"chat.completion.chunk",created:1,model:"demo",
    choices:[{index:0,delta:{role:"assistant",content:"ok"},finish_reason:"stop"}]};
  res.end("data: "+JSON.stringify(chunk)+"\n\ndata: [DONE]\n\n");
});
try {
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const conf = {providers:{localtest:{baseUrl:"http://127.0.0.1:"+server.address().port+"/v1",
    api:"openai-completions",apiKey:"dummy",models:[{id:"demo",name:"demo",reasoning:true,
    contextWindow:65536,maxTokens:32768,input:["text"],compat:{thinkingFormat:"qwen"}}]}}};
  writeFileSync(join(home,"models.json"),JSON.stringify(conf));
  writeFileSync(join(home,"sample.csv"),"market,rank,note\r\nA,1,PRIVATE_ROW\r\nB,,second\r\nA,3,third\r\n");
  const child = spawn("pi",["--print","--mode","json","--tools","read","--no-session","--no-extensions","--no-mcp","--no-skills",
    "--no-context-files","--no-prompt-templates","--provider","localtest","--model","demo",
    "--thinking","high","-e",fileURLToPath(new URL("../index.js",import.meta.url)),
    "--","Count CSV sample.csv by market [A, B] with numeric rank shortlist as JSON."],{cwd:home,timeout:15000,
    env:{PATH:process.env.PATH,HOME:home,PI_SKIP_VERSION_CHECK:"1",PI_CODING_AGENT_DIR:home,
    PI_SAFE_COUNTS:"1",PI_BUDGET_MODEL:"demo",TERM:"dumb",CI:"1"},stdio:["ignore","pipe","inherit"]});
  let events="";
  child.stdout.on("data",chunk=>events+=chunk);
  const code = await new Promise((resolve,reject)=>{child.on("exit",resolve);child.on("error",reject)});
  assert.equal(code,0);
  assert.equal(received.length,1);
  const [body]=received;
  assert.equal(body.reasoning_budget_tokens,512);
  assert.ok(!body.tools?.length);
  assert.ok(!JSON.stringify(body).includes("PRIVATE_ROW"));
  assert.ok(JSON.stringify(body).includes("[2,1,2,0]"));
  assert.ok(!events.includes("PRIVATE_ROW"));
  const final=events.trim().split("\n").map(l=>JSON.parse(l)).find(e=>e.type==="message_end" && e.message.role==="assistant");
  assert.equal(final.message.content[0].text,"[2,1,2,0]");
  console.log("Verified local counts through Pi with a deliberately incorrect model response.");
} finally {
  server.close();
  rmSync(home,{recursive:true,force:true});
}
