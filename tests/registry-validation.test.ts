import test from "node:test";
import assert from "node:assert/strict";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  AcademyUnavailable, executeOperation, loadRegistry, toolsFor, validateToolCall, type Registry,
} from "../src/academy-client.js";

function fixture(value: "string" | "number"): Registry {
  return {operations:[{
    id:"lookup", description:"Synthetic lookup", public:true, rest:[],
    creditEffect:"none", requiredScopes:[],
    mcp:{names:["lookup"], deprecatedAliases:["old_lookup"], annotations:{readOnlyHint:true}},
    inputSchema:{type:"object", $id:"https://example.org/input", additionalProperties:false,
      required:["value"], properties:{value:{$ref:"https://example.org/result#/$defs/item"}}},
    outputSchema:{$id:"https://example.org/result",type:"object",$defs:{item:{type:value}},
      required:["answer"],properties:{answer:{$ref:"#/$defs/item"}}},
  }]};
}

function response(result:unknown) {
  return Response.json({success:true, result, errors:[], messages:[], request_id:"fixture"});
}

test("fresh metadata and permissions, one compilation per unchanged schema and wrapper",async t=>{
  const index=fixture("string");
  const compile=t.mock.method(Ajv2020.prototype,"compile");
  let reads=0, calls=0;
  t.mock.method(globalThis,"fetch",async (url:URL)=>{
    if (url.pathname==="/v1") { reads++; return response(index); }
    calls++;
    return response({answer:"ok"});
  });
  async function roundtrip() {
    const live=await loadRegistry();
    assert.equal(validateToolCall(live,"lookup",{locale:"en",value:"yes"}),null);
    assert.equal(validateToolCall(live,"lookup",{})?.errors[0].slug,"validation_failed");
    assert.equal(validateToolCall(live,"old_lookup",{legacy:true}),null);
    assert.equal((await executeOperation(live,"lookup",{value:"yes"},null)).success,true);
  }
  await roundtrip();
  const first=compile.mock.callCount();
  assert.ok(first>0);
  for (let i=0;i<60;i++) await roundtrip();
  index.operations[0].public=false;
  index.operations[0].requiredScopes=["learn:read"];
  const restricted=await loadRegistry();
  assert.deepEqual(toolsFor(restricted,null),[]);
  assert.equal((await executeOperation(restricted,"lookup",{value:"yes"},null)).errors[0].slug,"auth_required");
  assert.equal(reads,62);
  assert.equal(calls,61);
  assert.equal(compile.mock.callCount(),first);
});

test("in-flight replies use the original schema when the live contract changes under the same ID",async t=>{
  let index=fixture("string");
  let unblock!: (response:Response)=>void;
  const pending=new Promise<Response>(resolve=>{unblock=resolve;});
  let calls=0;
  t.mock.method(globalThis,"fetch",async (url:URL)=>{
    if (url.pathname==="/v1") return response(index);
    return ++calls===1 ? pending : response({answer:42});
  });
  const old=await loadRegistry();
  const previous=executeOperation(old,"lookup",{value:"first"},null);
  index=fixture("number");
  const next=await loadRegistry();
  assert.equal(validateToolCall(next,"lookup",{value:"first"})?.errors[0].slug,"validation_failed");
  assert.equal(validateToolCall(next,"lookup",{value:2}),null);
  assert.equal((await executeOperation(next,"lookup",{value:2},null)).success,true);
  unblock(response({answer:"original"}));
  assert.equal((await previous).success,true);
  assert.equal((await executeOperation(old,"lookup",{value:"first"},null)).success,false);
});

test("reject conflicting IDs and broken registries, then recover without using stale definitions",async t=>{
  let index=fixture("number");
  t.mock.method(globalThis,"fetch",async ()=>response(index));
  await loadRegistry();
  const conflict=fixture("string").operations[0];
  index.operations.push({...conflict,id:"other",mcp:null});
  await assert.rejects(loadRegistry(),AcademyUnavailable);
  index=fixture("string");
  index.operations[0].outputSchema={type:"object",properties:{answer:{$ref:"#/$defs/missing"}}};
  await assert.rejects(loadRegistry(),AcademyUnavailable);
  index=fixture("string");
  const next=await loadRegistry();
  assert.equal(validateToolCall(next,"lookup",{value:"ok"}),null);
});

test("failed wrapper compilation is bounded and a new schema generation can recover",async t=>{
  let index=fixture("number");
  index.operations[0].inputSchema.title="Isolated wrapper failure";
  t.mock.method(globalThis,"fetch",async ()=>response(index));
  const live=await loadRegistry();
  const compile=t.mock.method(Ajv2020.prototype,"compile");
  compile.mock.mockImplementationOnce(()=>{throw new Error("Broken transport schema");});
  assert.throws(()=>validateToolCall(live,"lookup",{value:1}),/Broken transport schema/);
  for (let i=0;i<10;i++) {
    const next=await loadRegistry();
    assert.throws(()=>validateToolCall(next,"lookup",{value:1}),/Invalid Academy schema/);
  }
  assert.equal(compile.mock.callCount(),1);
  index=fixture("string");
  const fresh=await loadRegistry();
  assert.equal(validateToolCall(fresh,"lookup",{value:"restored"}),null);
});
