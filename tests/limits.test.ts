import test from "node:test";
import assert from "node:assert/strict";
import { createServer as httpServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { accessFailure, currentRegistry, AcademyUnavailable, executeOperation, toolsFor, validateToolCall, type Registry } from "../src/academy-client.js";
import { MCP_RESOURCE, type Grant } from "../src/auth/grants.js";
import { isOriginAllowed, isPublicDocument } from "../src/core/origins.js";

const operation=(id:string,name:string,extra:Partial<Registry["operations"][number]>={}):Registry["operations"][number]=>({
  id,description:id,rest:[],mcp:{names:[name],deprecatedAliases:[],annotations:{readOnlyHint:true}},
  inputSchema:{type:"object",properties:{level:{type:"integer"}},required:["level"],additionalProperties:false},
  outputSchema:{type:"object"},requiredScopes:[],creditEffect:"none",public:true,...extra});
const registry:Registry={operations:[
  operation("lesson","academy_lesson",{mcp:{names:["academy_lesson"],deprecatedAliases:["academy_old_lesson"],annotations:{readOnlyHint:true}}}),
  operation("save","academy_note_save",{public:false,requiredScopes:["learn:write"],mcp:{names:["academy_note_save"],deprecatedAliases:[],annotations:{readOnlyHint:false}}}),
  operation("tutor","academy_tutor",{public:false,requiredScopes:["learn:write","credits:spend"],creditEffect:"spend",mcp:{names:["academy_tutor"],deprecatedAliases:[],annotations:{readOnlyHint:false}}}),
]};
const ok=(result:unknown)=>JSON.stringify({success:true,result,errors:[],messages:[],request_id:"req_limits"});
const limited=JSON.stringify({success:false,result:null,errors:[{code:1200,slug:"rate_limited",message:"Zu viele Anfragen.",hint:"Warte.",documentation_url:"https://studiomeyer.academy/v1/errors#rate_limited"}],messages:[],request_id:"req_limited"});

type Answer=(req:IncomingMessage,res:ServerResponse)=>void;
/** A real local Academy whose two answers can be switched during the test. */
async function academy(t:{after:(fn:()=>unknown)=>void},cacheSeconds:string) {
  const state={reads:0,registry:((_req,res)=>res.end(ok(registry))) as Answer,execute:((_req,res)=>res.end(ok({}))) as Answer,headers:[] as Array<IncomingMessage["headers"]>};
  const api=httpServer((req,res)=>{res.setHeader("Content-Type","application/json");state.headers.push(req.headers);if(req.url==="/v1"){state.reads++;state.registry(req,res);}else state.execute(req,res);});
  await new Promise<void>(resolve=>api.listen(0,"127.0.0.1",resolve));
  const before={base:process.env.ACADEMY_BASE_URL,cache:process.env.ACADEMY_REGISTRY_CACHE_SECONDS};
  process.env.ACADEMY_BASE_URL=`http://127.0.0.1:${(api.address() as AddressInfo).port}`;process.env.ACADEMY_REGISTRY_CACHE_SECONDS=cacheSeconds;
  t.after(async()=>{
    for(const [name,value] of [["ACADEMY_BASE_URL",before.base],["ACADEMY_REGISTRY_CACHE_SECONDS",before.cache]] as const){if(value===undefined)delete process.env[name];else process.env[name]=value;}
    await new Promise<void>(resolve=>api.close(()=>resolve()));
  });
  return state;
}
const tooMany=(retryAfter?:string):Answer=>(_req,res)=>{res.writeHead(429,retryAfter ? {"Retry-After":retryAfter} : {});res.end(limited);};
async function connect(t:{after:(fn:()=>unknown)=>void}) {
  const pair=InMemoryTransport.createLinkedPair(),server=createServer(),client=new Client({name:"limits",version:"1"});
  await server.connect(pair[0]);await client.connect(pair[1]);t.after(async()=>{await client.close();await server.close();});return client;
}
type Failed={errors:Array<{slug:string;hint:string;details?:{retry_after_seconds?:number}}>};

test("a reached limit stays rate_limited with the wait, wherever it happens",async t=>{
  const state=await academy(t,"0"),client=await connect(t);
  state.registry=tooMany("17");
  const viaRegistry=await client.callTool({name:"academy_lesson",arguments:{level:1,locale:"en"}});
  assert.equal(viaRegistry.isError,true);assert.equal((viaRegistry.structuredContent as Failed).errors[0].slug,"rate_limited");assert.equal((viaRegistry.structuredContent as Failed).errors[0].details?.retry_after_seconds,17);
  await assert.rejects(client.listTools(),error=>{const failure=error as {message:string;data:Failed};return /limit reached/.test(failure.message) && failure.data.errors[0].slug==="rate_limited";});
  state.registry=(_req,res)=>res.end(ok(registry));state.execute=tooMany("42");
  const viaExecute=(await client.callTool({name:"academy_lesson",arguments:{level:1,locale:"de"}})).structuredContent as Failed;
  assert.equal(viaExecute.errors[0].slug,"rate_limited");assert.match(viaExecute.errors[0].hint,/42 Sekunden/);
  // Proxies answer 429 with HTML and without a wait.
  state.execute=(_req,res)=>{res.writeHead(429,{"Content-Type":"text/html"});res.end("<html>");};
  const viaProxy=(await client.callTool({name:"academy_lesson",arguments:{level:1}})).structuredContent as Failed;
  assert.equal(viaProxy.errors[0].slug,"rate_limited");assert.equal(viaProxy.errors[0].details?.retry_after_seconds,60);
});

test("temporarily_unavailable is left for real outages",async t=>{
  const state=await academy(t,"0"),client=await connect(t);
  state.execute=(_req,res)=>{res.writeHead(502);res.end("bad gateway");};
  assert.equal(((await client.callTool({name:"academy_lesson",arguments:{level:1}})).structuredContent as Failed).errors[0].slug,"temporarily_unavailable");
  state.registry=(_req,res)=>{res.writeHead(500);res.end("{}");};
  assert.equal(((await client.callTool({name:"academy_lesson",arguments:{level:1}})).structuredContent as Failed).errors[0].slug,"temporarily_unavailable");
});

test("the registry is read once for many calls, survives a limit and not an outage",async t=>{
  const state=await academy(t,"1"),client=await connect(t);
  await Promise.all(Array.from({length:12},()=>client.callTool({name:"academy_lesson",arguments:{level:1}})));
  assert.equal(state.reads,1);
  await new Promise(resolve=>setTimeout(resolve,1100));
  state.registry=tooMany("5");
  assert.equal((await client.callTool({name:"academy_lesson",arguments:{level:1}})).isError,false);assert.equal(state.reads,2);
  state.registry=(_req,res)=>{res.writeHead(500);res.end("{}");};
  await assert.rejects(currentRegistry(),AcademyUnavailable);
});

test("the service names itself, and only to the Academy",async t=>{
  const state=await academy(t,"0"),before=process.env.ACADEMY_MCP_SERVICE_TOKEN;
  t.after(()=>{if(before===undefined)delete process.env.ACADEMY_MCP_SERVICE_TOKEN;else process.env.ACADEMY_MCP_SERVICE_TOKEN=before;});
  process.env.ACADEMY_MCP_SERVICE_TOKEN="synthetic-service";
  await executeOperation(await currentRegistry(),"academy_lesson",{level:1},null);
  assert.equal(state.headers.length,2);
  for(const headers of state.headers){assert.equal(headers["x-academy-service-authorization"],"Bearer synthetic-service");assert.equal(headers.authorization,undefined);}
});

test("missing rights are reported before invalid input, with the missing scope",async t=>{
  const state=await academy(t,"0"),client=await connect(t);
  assert.equal(((await client.callTool({name:"academy_tutor",arguments:{wrong:true}})).structuredContent as Failed).errors[0].slug,"auth_required");
  const grant:Grant={scopes:["learn:read"],resource:MCP_RESOURCE,grant_version:2,consented_at:new Date()};
  assert.deepEqual(accessFailure(registry,"academy_note_save",grant)?.errors[0].details,{missing_scopes:["learn:write"]});
  assert.equal(accessFailure(registry,"academy_note_save",grant)?.errors[0].slug,"insufficient_scope");
  assert.equal(accessFailure(registry,"academy_tutor",{...grant,scopes:["learn:write"]})?.errors[0].slug,"credits_spend_not_granted");
  assert.equal(accessFailure(registry,"academy_lesson",null),null);assert.equal(state.headers.some(headers=>headers["content-length"]),false);
});

test("old names are hidden, keep the required fields and still work",()=>{
  const grant:Grant={scopes:["learn:write"],resource:MCP_RESOURCE,grant_version:2,consented_at:new Date()};
  assert.deepEqual(toolsFor(registry,grant).map(tool=>tool.name),["academy_lesson","academy_note_save"]);
  const [original,alias]=toolsFor(registry,null,{includeAliases:true});
  assert.equal(alias.name,"academy_old_lesson");assert.deepEqual(alias.inputSchema,original.inputSchema);assert.deepEqual(original.inputSchema.required,["level"]);
  assert.equal(validateToolCall(registry,"academy_old_lesson",{lessonSlug:"old-field"}),null);
  assert.equal(validateToolCall(registry,"academy_lesson",{level:1,idempotencyKey:"harmless"}),null);
  assert.equal(validateToolCall(registry,"academy_lesson",{level:1,extra:true})?.errors[0].slug,"validation_failed");
});

test("browser clients in use are allowed, lookalikes are not",()=>{
  for(const origin of [undefined,"https://claude.ai","https://claude.com","https://chatgpt.com","https://grok.com","https://cursor.com","https://www.cursor.com","https://vscode.dev","https://insiders.vscode.dev","https://studiomeyer.academy","http://localhost:6274"])assert.equal(isOriginAllowed(origin),true,String(origin));
  for(const origin of ["null","http://grok.com","https://grok.com.evil.example","https://evilgrok.com","https://a.b.cursor.com","https://claude.com:8443","https://claude.com/","https://notvscode.dev","https://studiomeyer.academy.example","file://"])assert.equal(isOriginAllowed(origin),false,origin);
  assert.equal(isPublicDocument("/.well-known/oauth-protected-resource/mcp"),true);assert.equal(isPublicDocument("/mcp"),false);assert.equal(isPublicDocument("/token"),false);
});
