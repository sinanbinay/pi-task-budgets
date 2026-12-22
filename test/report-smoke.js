import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";

const home=mkdtempSync(join(tmpdir(),"pi-counts-"));
const calls=[];
const server=createServer(async(req,res)=>{
  let raw="";
  for await(const data of req) raw+=data;
  calls.push(JSON.parse(raw));
  const i=calls.length;
  const write={name:"write",arguments:JSON.stringify({
    path:"summary.json",content:JSON.stringify({total:i===1?2400:621,groups:{A:{count:621}}})
  })};
  const delta=i<=2?{role:"assistant",tool_calls:[{index:0,id:"call_"+i,type:"function",function:write}]}:{role:"assistant",content:"done"};
  res.writeHead(200,{"Content-Type":"text/event-stream"});
  const chunk={id:"chatcmpl-"+i,object:"chat.completion.chunk",created:1,model:"demo",
    choices:[{index:0,delta,finish_reason:i<=2?"tool_calls":"stop"}]};
  res.end("data: "+JSON.stringify(chunk)+"\n\ndata: [DONE]\n\n");
});
try {
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const conf={providers:{localtest:{baseUrl:"http://127.0.0.1:"+server.address().port+"/v1",
    api:"openai-completions",apiKey:"dummy",models:[{id:"demo",name:"demo",reasoning:true,
    contextWindow:65536,maxTokens:32768,input:["text"],compat:{thinkingFormat:"qwen"}}]}}};
  writeFileSync(join(home,"models.json"),JSON.stringify(conf));
  const child=spawn("pi",["--print","--no-session","--no-extensions","--no-mcp","--no-skills",
    "--no-context-files","--no-prompt-templates","--provider","localtest","--model","demo",
    "--tools","write","--thinking","high","-e",fileURLToPath(new URL("../index.js",import.meta.url)),
    "--","Count rows in events.jsonl and write summary.json"],{cwd:home,timeout:15000,
    env:{PATH:process.env.PATH,HOME:home,PI_SKIP_VERSION_CHECK:"1",PI_CODING_AGENT_DIR:home,
    PI_BUDGET_MODEL:"demo",TERM:"dumb",CI:"1"},stdio:["ignore","ignore","inherit"]});
  assert.equal(await new Promise((resolve,reject)=>{child.on("exit",resolve);child.on("error",reject)}),0);
  assert.equal(calls.length,3);
  assert.match(JSON.stringify(calls[1].messages.at(-1)),/Batch check failed/);
  assert.match(JSON.stringify(calls[2].messages.at(-1)),/Batch check passed/);
  assert.equal(JSON.parse(readFileSync(join(home,"summary.json"))).total,621);
  console.log("Pi tool feedback verified with scripted responses: mismatch, correction, success");
} finally {
  server.close();
  rmSync(home,{recursive:true,force:true});
}
