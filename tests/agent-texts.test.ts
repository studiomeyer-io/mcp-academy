import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { FULL_TEXT_LIMIT, resultText } from "../src/core/result-text.js";
import type { Envelope } from "../src/academy-client.js";
import { toolsFor, type Registry } from "../src/academy-client.js";

const envelope=(result:unknown):Envelope=>({success:true,result,errors:[],messages:[],request_id:"req_text"});
async function client(mode:"full"|"docs") {
  const pair=InMemoryTransport.createLinkedPair(),server=createServer({mode}),connected=new Client({name:"texts",version:"1"});
  await server.connect(pair[0]);await connected.connect(pair[1]);return connected;
}
test("instructions tell the agent what to call and how to explain, without advertising credits",async()=>{
  for(const mode of ["full","docs"] as const) {
    const connected=await client(mode),text=connected.getInstructions() ?? "";
    assert.match(text,/person's language/);assert.match(text,/everyday words/);assert.match(text,/technical term/);assert.match(text,/Do not show ids/);assert.match(text,/retry_after_seconds/);
    assert.doesNotMatch(text,/credit|on request/i);assert.ok(text.length<2600,`${mode}: ${text.length}`);
    const {resources}=await connected.listResources();assert.equal(resources.length,3);
    for(const resource of resources){assert.ok((resource.description ?? "").length>40,resource.uri);assert.match(resource.description!,/English/);assert.ok(resource.title);}
    await connected.close();
  }
  const text=(await client("full")).getInstructions()!;
  for(const name of ["academy_start","academy_path","academy_lesson","academy_teach","academy_search","academy_recipes","academy_concepts","academy_my_access"])assert.ok(text.includes(name),name);
});
test("extra fields are explained in plain words and the retry key only appears where something is saved",()=>{
  const base={description:"x",rest:[],inputSchema:{type:"object" as const,properties:{},additionalProperties:false},outputSchema:{type:"object" as const},requiredScopes:[],creditEffect:"none",public:true};
  const registry:Registry={operations:[{...base,id:"read",mcp:{names:["read"],deprecatedAliases:[],annotations:{readOnlyHint:true}}},{...base,id:"write",mcp:{names:["write"],deprecatedAliases:[],annotations:{readOnlyHint:false}}}]};
  const [read,write]=toolsFor(registry,null) as Array<{inputSchema:{properties:Record<string,{description:string}>}}>;
  assert.deepEqual(Object.keys(read.inputSchema.properties),["locale"]);assert.deepEqual(Object.keys(write.inputSchema.properties),["locale","idempotencyKey"]);
  for(const field of Object.values(write.inputSchema.properties))assert.doesNotMatch(field.description,/transport|forward|header/i);
});
test("small answers and errors stay complete JSON",()=>{
  const small=envelope({items:[{id:"a"}],nextCursor:null});assert.equal(resultText(small),JSON.stringify(small));
  const failed:Envelope={success:false,result:null,errors:[{code:1,slug:"x",message:"m".repeat(FULL_TEXT_LIMIT),hint:"h",documentation_url:"d"}],messages:[],request_id:"r"};
  assert.equal(resultText(failed),JSON.stringify(failed));
});
test("large lists and paths become one line per entry that a text-only client can use",()=>{
  const items=Array.from({length:40},(_,index)=>({id:`playbook:entry-${index}`,title:`Entry ${index}`,description:"About this entry",href:"/x",noise:"n".repeat(400)}));
  const list=resultText(envelope({items,nextCursor:"next-page"}));
  assert.ok(list.length*4<JSON.stringify(items).length);for(const item of items)assert.ok(list.includes(item.id));assert.match(list,/next-page/);assert.doesNotMatch(list,/nnnn/);
  const step=(id:string,extra={})=>({id,title:`Title of ${id}`,noise:"n".repeat(2000),...extra});
  const path={id:"loslegen",title:"Loslegen",description:"KI verstehen",modules:[{id:"m1",title:"Modul",steps:[step("lesson:1:a"),step("playbook:b",{optional:true})]}],capstone:step("lesson:1:c")};
  for(const result of [{path},{paths:[path,path]}]){const text=resultText(envelope(result));for(const id of ["loslegen","m1","lesson:1:a","playbook:b","lesson:1:c"])assert.ok(text.includes(id),id);assert.match(text,/optional/);assert.doesNotMatch(text,/nnnn/);}
});
test("one long text stays readable for text-only clients and names its language",()=>{
  const body="Absatz.\n\n".repeat(1000);
  const text=resultText(envelope({id:"recipe:1.1",content_locale:"en",fallback:true,content:{meta:{title:"Recipe"},body,steps:[{body}]}}));
  assert.ok(text.includes(body));assert.match(text,/^id: recipe:1\.1\ncontent_locale: en \(not available/);assert.equal(text.split("Absatz.").length-1,1000);
  const unknown=envelope({something:"x".repeat(FULL_TEXT_LIMIT)});assert.equal(resultText(unknown),JSON.stringify(unknown));
});

test("lists whose entries fetch cannot read stay complete, glossary ids are fetchable",()=>{
  const notes=envelope({items:Array.from({length:20},(_,i)=>({id:`note${i}`,lesson:{level:1,slug:"a"},locale:"de",body:"Mein Gedanke ".repeat(40),createdAt:"2026-12-26",updatedAt:"2026-12-26"})),nextCursor:null});
  assert.ok(JSON.stringify(notes).length>FULL_TEXT_LIMIT);assert.equal(resultText(notes),JSON.stringify(notes));
  const installs=envelope({items:Array.from({length:80},(_,i)=>({id:`install-${i}`,title:"Paket",state:"planned",note:"x".repeat(80)})),nextCursor:null});assert.equal(resultText(installs),JSON.stringify(installs));
  const glossary=resultText(envelope({items:Array.from({length:40},(_,i)=>({slug:i?`begriff_${i}`:"claude_md",conceptType:"pattern",name:"Begriff",summary:"Kurz",body:"y".repeat(300),tags:[]})),nextCursor:null}));
  assert.match(glossary,/- concept:claude_md \| Begriff \| Kurz/);assert.doesNotMatch(glossary,/yyyy/);
});
