/** Live Academy operation registry and shared execute contract. No content bundle. */
import { randomUUID } from "node:crypto";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { JsonSchemaType } from "@modelcontextprotocol/sdk/validation";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { SCOPES, hasScopes, MCP_RESOURCE, type Grant } from "./auth/grants.js";

export interface Envelope extends Record<string,unknown> {
  success: boolean; result: unknown;
  errors: Array<{code:number;slug:string;message:string;hint:string;documentation_url:string;details?:Record<string,unknown>}>;
  messages: unknown[]; request_id: string;
}
export interface Operation {
  id: string; description: string; rest: Array<{method:string;path:string}>;
  mcp: {names:string[];deprecatedAliases:string[];annotations:NonNullable<Tool["annotations"]>} | null;
  inputSchema: Tool["inputSchema"]; outputSchema: JsonSchemaType;
  requiredScopes: string[]; creditEffect: unknown; public:boolean;
}
export interface Registry {operations:Operation[]; [key:string]:unknown}
export interface CallIdentity {grant:Grant;accessToken:string; revalidate:()=>Promise<Grant | null>}
export type AcademyLocale="de"|"en"|"es";
// Ajv keeps a strong reference to each compiled object. A fresh /v1 response
// also means fresh objects, even when all schemas are byte-for-byte identical.
function compileSchemas(registry: Registry) {
  // Register service IDs explicitly for cross-references. Derived tools and
  // aliases may extend an input while keeping the service schema's $id.
  const ajv = new Ajv2020({strict:false, allErrors:true, addUsedSchema:false});
  addFormats(ajv);
  const schemas = new Map<string, JsonSchemaType>();
  for (const op of registry.operations) {
    for (const schema of [op.inputSchema, op.outputSchema]) {
      schemas.set(JSON.stringify(schema), schema);
    }
  }
  for (const schema of schemas.values()) {
    if (typeof schema.$id === "string" && schema.$id) ajv.addSchema(schema);
  }

  const compiled = new Map<string, ValidateFunction | null>();
  function validator(schema: JsonSchemaType): ValidateFunction {
    const key = JSON.stringify(schema);
    const cached = compiled.get(key);
    if (cached === null) throw new Error("Invalid Academy schema");
    if (cached) return cached;
    // Ajv can also retain objects when compilation fails. Only attempt each
    // generated shape once per generation, even on repeated invalid input.
    compiled.set(key, null);
    const validate = ajv.compile(schema);
    if ("$async" in validate && validate.$async) throw new Error("Expected synchronous Academy schema");
    compiled.set(key, validate);
    return validate;
  }
  for (const schema of schemas.values()) validator(schema);
  return validator;
}

type Validators = ReturnType<typeof compileSchemas>;
const inFlight = new WeakMap<Registry, Validators>();
let current: {key:string; validators:Validators} | undefined;

function validatorsFor(registry: Registry): Validators {
  const existing = inFlight.get(registry);
  if (existing) return existing;
  // Retain one compiled generation. Each request still fetches live metadata,
  // checks grants and stays on its own schemas while an operation is pending.
  const key = JSON.stringify(registry.operations.map(op => [op.inputSchema, op.outputSchema]));
  if (current?.key !== key) current = {key, validators:compileSchemas(registry)};
  inFlight.set(registry, current.validators);
  return current.validators;
}

export function academyBaseUrl(): string {
  const url=new URL(process.env.ACADEMY_BASE_URL || "https://studiomeyer.academy");
  if(url.protocol!=="https:" && !(url.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname))) throw new Error("Academy base URL must use HTTPS or loopback HTTP");
  if(url.username || url.password || url.search || url.hash || url.pathname!=="/") throw new Error("Academy base URL must be an origin");
  return url.origin;
}
const LOCAL_ERRORS:Record<string,Record<"de"|"es",[string,string]>>={
  auth_required:{de:["Diese Aktion benötigt eine Anmeldung.","Verbinde die Academy mit OAuth oder nutze den freien Eingang."],es:["Esta operación requiere iniciar sesión.","Conecta Academy mediante OAuth o usa el acceso público."]},
  invalid_token:{de:["Die Anmeldung ist ungültig oder abgelaufen.","Verbinde die Academy erneut mit OAuth."],es:["La autorización no es válida o ha caducado.","Vuelve a conectar Academy mediante OAuth."]},
  insufficient_scope:{de:["Für diese Aktion fehlt eine Berechtigung.","Verbinde die Academy erneut und lass die Person die benötigten Berechtigungen auswählen."],es:["Falta un permiso para esta operación.","Vuelve a conectar Academy para que la persona elija los permisos necesarios."]},
  credits_spend_not_granted:{de:["Die KI darf keine Credits ausgeben.","Die Person muss credits:spend bei einer neuen OAuth-Verbindung ausdrücklich auswählen."],es:["La IA no tiene permiso para gastar créditos.","La persona debe seleccionar credits:spend al volver a conectar mediante OAuth."]},
  confirmation_required:{de:["Die ausdrückliche Bestätigung fehlt.","Zeige der Person Inhalt und Preis und hole vor dem Aufruf ihre Zustimmung ein."],es:["Falta la confirmación explícita.","Muestra el contenido y el precio y pide la confirmación antes de continuar."]},
  idempotency_key_required:{de:["Der Schlüssel für diesen Vorgang fehlt.","Sende einen eindeutigen idempotencyKey und verwende ihn bei Wiederholungen desselben Vorgangs erneut."],es:["Falta la clave de esta operación.","Envía una idempotencyKey única y reutilízala al reintentar la misma operación."]},
  locale_not_supported:{de:["Diese Sprache wird nicht unterstützt.","Verwende de, en oder es."],es:["Este idioma no es compatible.","Usa de, en o es."]},
  validation_failed:{de:["Die Eingabe entspricht nicht dem Schema.","Lies tools/list und verwende die dort angegebenen Felder und Typen."],es:["La entrada no coincide con el esquema.","Consulta tools/list y usa los campos y tipos indicados."]},
  temporarily_unavailable:{de:["Der Academy-Dienst ist vorübergehend nicht verfügbar.","Versuche es später erneut. Bei einem unklaren Credit-Ergebnis lies zuerst die Buchungen."],es:["El servicio de Academy no está disponible temporalmente.","Inténtalo más tarde. Si una operación de créditos es incierta, consulta primero el registro."]},
  rate_limited:{de:["Zu viele Anfragen.","Warte die in Retry-After angegebene Zeit ab."],es:["Demasiadas solicitudes.","Espera el tiempo indicado en Retry-After."]},
  not_found:{de:["Diese Funktion wurde nicht gefunden.","Lies tools/list für die aktuell verfügbaren Funktionen."],es:["No se ha encontrado esta función.","Consulta tools/list para ver las funciones disponibles."]},
  account_suspended:{de:["Der Zugang zu diesem Konto ist gesperrt.","Wende dich an den Academy-Support."],es:["El acceso a esta cuenta está suspendido.","Contacta con el soporte de Academy."]},
};
export function failure(slug:string,code:number,message:string,hint:string,locale:AcademyLocale="de"):Envelope {
  const translated=locale!=="en" ? LOCAL_ERRORS[slug]?.[locale] : undefined;
  if(translated)[message,hint]=translated;
  return {success:false,result:null,errors:[{slug,code,message,hint,documentation_url:`https://studiomeyer.academy/v1/errors#${slug}`}],messages:[],request_id:`req_${randomUUID()}`};
}
/** Seconds from a Retry-After header (number or date), bounded; 60 when the server names none. */
function retryAfterSeconds(response:Response):number {
  const raw=response.headers.get("retry-after")?.trim() ?? "";
  const seconds=/^\d+$/.test(raw) ? Number(raw) : Math.ceil((Date.parse(raw)-Date.now())/1000);
  return Number.isFinite(seconds) ? Math.min(3600,Math.max(1,seconds)) : 60;
}
const WAIT:Record<AcademyLocale,(seconds:number)=>string>={
  de:seconds=>`Warte ${seconds} Sekunden und wiederhole den Aufruf dann einmal.`,
  en:seconds=>`Wait ${seconds} seconds, then repeat the call once.`,
  es:seconds=>`Espera ${seconds} segundos y repite la llamada una vez.`,
};
/** The limit is reached, the Academy is not down. Tool results have no headers, so the wait is part of the error. */
export function rateLimited(seconds:number,locale:AcademyLocale="de"):Envelope {
  const envelope=failure("rate_limited",1200,"Too many requests.",WAIT.en(seconds),locale);
  envelope.errors[0]={...envelope.errors[0],hint:WAIT[locale](seconds),details:{retry_after_seconds:seconds}};
  return envelope;
}
function isLimitAnswer(response:Response,envelope:unknown):boolean {
  return response.status===429 || isEnvelope(envelope) && envelope.errors[0]?.slug==="rate_limited";
}
export function isEnvelope(value:unknown):value is Envelope {
  if(!value || typeof value!=="object")return false;
  const row=value as Record<string,unknown>;
  return typeof row.success==="boolean" && "result" in row && Array.isArray(row.errors) && row.errors.every(error=>{
    if(!error || typeof error!=="object")return false;const e=error as Record<string,unknown>;
    return typeof e.code==="number" && ["slug","message","hint","documentation_url"].every(key=>typeof e[key]==="string" && (e[key] as string).length>0);
  }) && Array.isArray(row.messages) && typeof row.request_id==="string" && row.request_id.length>0 && (row.success ? row.errors.length===0 : row.errors.length>0);
}
export class AcademyUnavailable extends Error {
  constructor(readonly envelope:Envelope){super("Academy service unavailable");}
}
async function request(path:string,init:RequestInit={}):Promise<Response> {
  // Names this server to the Academy so its many readers do not share the
  // bucket for unknown callers. It grants no access to personal data.
  const service=process.env.ACADEMY_MCP_SERVICE_TOKEN;
  const headers=new Headers(init.headers);
  if(service)headers.set("X-Academy-Service-Authorization",`Bearer ${service}`);
  return fetch(new URL(path,academyBaseUrl()),{...init,headers,redirect:"error",signal:AbortSignal.timeout(15000)});
}
export async function loadRegistry():Promise<Registry> {
  try {
    const response=await request("/v1",{headers:{Accept:"application/json"}});
    const envelope:unknown=await response.json().catch(()=>null);
    if(isLimitAnswer(response,envelope))throw new AcademyUnavailable(rateLimited(retryAfterSeconds(response)));
    if(!response.ok || !isEnvelope(envelope) || !envelope.success || !envelope.result || typeof envelope.result!=="object")throw new Error("Invalid registry envelope");
    const registry=envelope.result as Registry;
    if(!Array.isArray(registry.operations) || registry.operations.length===0)throw new Error("Missing operations");
    const names=new Set<string>();const ids=new Set<string>();
    for(const operation of registry.operations) {
      if(!operation || typeof operation.id!=="string" || ids.has(operation.id) || typeof operation.description!=="string" || !Array.isArray(operation.requiredScopes) || operation.requiredScopes.some(scope=>!SCOPES.includes(scope as typeof SCOPES[number])) || typeof operation.public!=="boolean" || operation.inputSchema?.type!=="object" || !operation.outputSchema || typeof operation.outputSchema!=="object")throw new Error("Invalid registry operation");
      ids.add(operation.id);
      if(operation.mcp) {
        if(!Array.isArray(operation.mcp.names) || !Array.isArray(operation.mcp.deprecatedAliases) || !operation.mcp.annotations || typeof operation.mcp.annotations.readOnlyHint!=="boolean")throw new Error("Invalid tool metadata");
        for(const name of [...operation.mcp.names,...operation.mcp.deprecatedAliases]) {
          if(typeof name!=="string" || !/^[A-Za-z0-9_-]{1,128}$/.test(name) || names.has(name))throw new Error("Duplicate or invalid tool name");names.add(name);
        }
      }
    }
    validatorsFor(registry);
    return registry;
  } catch(error) {
    if(error instanceof AcademyUnavailable)throw error;
    throw new AcademyUnavailable(failure("temporarily_unavailable",9002,"Academy registry is unavailable.","Retry later; the MCP requires the live Academy registry."));
  }
}
const REGISTRY_CACHE_MS=30_000, REGISTRY_STALE_MS=600_000;
let cached:{base:string;registry:Registry;at:number}|undefined;
let loading:{base:string;promise:Promise<Registry>}|undefined;
/**
 * Registry for serving requests. Without this every tool call cost the Academy
 * two requests. Rights are not cached: grants are revalidated per call and the
 * Academy checks every personal operation again.
 * ACADEMY_REGISTRY_CACHE_SECONDS=0 reads live every time.
 */
export async function currentRegistry():Promise<Registry> {
  const configured=process.env.ACADEMY_REGISTRY_CACHE_SECONDS;
  const maxAge=configured!==undefined && /^\d+$/.test(configured) ? Number(configured)*1000 : REGISTRY_CACHE_MS;
  const base=academyBaseUrl();
  if(maxAge>0 && cached?.base===base && Date.now()-cached.at<maxAge)return cached.registry;
  if(loading?.base!==base) {
    const promise=loadRegistry().then(registry=>{cached={base,registry,at:Date.now()};return registry;}).finally(()=>{if(loading?.promise===promise)loading=undefined;});
    loading={base,promise};
  }
  try {return await loading.promise;}
  catch(error) {
    // A reached limit is no reason to forget a registry read minutes ago. A real outage is reported.
    const limited=error instanceof AcademyUnavailable && error.envelope.errors[0]?.slug==="rate_limited";
    if(maxAge>0 && limited && cached?.base===base && Date.now()-cached.at<REGISTRY_STALE_MS)return cached.registry;
    throw error;
  }
}
function canAccess(operation:Operation,grant:Grant|null):boolean {
  return operation.public || !!grant && grant.resource===MCP_RESOURCE && hasScopes(grant,operation.requiredScopes);
}
const errorSchema={type:"object",required:["code","slug","message","hint","documentation_url"],properties:{code:{type:"number"},slug:{type:"string",minLength:1},message:{type:"string",minLength:1},hint:{type:"string",minLength:1},documentation_url:{type:"string",minLength:1}},additionalProperties:true};
/** Rebase local JSON pointers because the service schema moves inside the envelope. */
function nestedSchema(schema:unknown,pointer:string):unknown {
  if (schema && typeof schema === "object" && "$id" in schema && schema.$id) return schema;
  if(Array.isArray(schema))return schema.map(item=>nestedSchema(item,pointer));
  if(!schema || typeof schema!=="object")return schema;
  return Object.fromEntries(Object.entries(schema).filter(([key])=>key!=="$schema").map(([key,value])=>[key,(key==="$ref" || key==="$dynamicRef") && typeof value==="string" && value.startsWith("#/") ? `${pointer}${value.slice(1)}` : nestedSchema(value,pointer)]));
}
export function envelopeOutputSchema(resultSchema:JsonSchemaType):NonNullable<Tool["outputSchema"]> {
  return {type:"object",required:["success","result","errors","messages","request_id"],properties:{success:{type:"boolean"},result:{},errors:{type:"array",items:errorSchema},messages:{type:"array"},request_id:{type:"string",minLength:1}},oneOf:[
    {properties:{success:{const:true},result:nestedSchema(resultSchema,"#/oneOf/0/properties/result"),errors:{maxItems:0}}},
    {properties:{success:{const:false},result:{type:"null"},errors:{minItems:1}}},
  ]};
}
const LOCALE_PROPERTY={locale:{type:"string" as const,enum:["de","en","es"],default:"de",description:"Language of the response: de, en or es. Default de."}};
const RETRY_PROPERTY={idempotencyKey:{type:"string" as const,minLength:1,maxLength:200,description:"Optional key that makes a retry safe: send the same key again when repeating the same action, a new key for a new action."}};
type ExtraProperties=typeof LOCALE_PROPERTY & Partial<typeof RETRY_PROPERTY>;
const isReadOnly=(operation:Operation)=>operation.mcp!.annotations.readOnlyHint===true;
/** Reading needs no retry key, so it is only offered where something is saved. */
function extraProperties(operation:Operation):ExtraProperties {return isReadOnly(operation) ? LOCALE_PROPERTY : {...LOCALE_PROPERTY,...RETRY_PROPERTY};}
/** Strict object-union branches must explicitly admit the same extra fields. */
function withExtraProperties(schema:JsonSchemaType,extra:ExtraProperties):JsonSchemaType {
  const extended:JsonSchemaType={...schema,properties:{...schema.properties,...extra}};
  for(const keyword of ["oneOf","anyOf","allOf"] as const) {
    const branches=schema[keyword];
    if(Array.isArray(branches))extended[keyword]=branches.map(branch=>typeof branch==="object" ? withExtraProperties(branch,extra) : branch);
  }
  return extended;
}
function toolInputSchema(operation:Operation):Tool["inputSchema"] {
  const extra=extraProperties(operation);
  return {...withExtraProperties(operation.inputSchema,extra),type:"object",properties:{...operation.inputSchema.properties,...extra},required:operation.inputSchema.required};
}
/**
 * Tools for tools/list. Old names are left out since 0.7.0: they doubled the
 * list and agents picked them by chance. Calls with an old name still work, see
 * findOperation. `includeAliases` shows them with the schema of the original.
 */
export function toolsFor(registry:Registry,grant:Grant|null,options:{includeAliases?:boolean}={}):Tool[] {
  return registry.operations.filter(operation=>operation.mcp && canAccess(operation,grant)).flatMap(operation=>{
    const metadata=operation.mcp!, base={inputSchema:toolInputSchema(operation),outputSchema:envelopeOutputSchema(operation.outputSchema),annotations:metadata.annotations};
    return [...metadata.names.map(name=>({name,description:operation.description,...base})),
      ...(options.includeAliases ? metadata.deprecatedAliases.map(name=>({name,description:`Old name of ${metadata.names[0]}, use that instead. ${operation.description}`,...base,_meta:{deprecated:true,canonicalName:metadata.names[0]}})) : [])];
  });
}
function findOperation(registry:Registry,name:string):Operation|undefined {
  return registry.operations.find(op=>op.mcp && [...op.mcp.names,...op.mcp.deprecatedAliases].includes(name));
}
/** Missing rights, before the input is checked: "invalid input" would send the agent looking in the wrong place. */
export function accessFailure(registry:Registry,name:string,grant:Grant|null,locale:AcademyLocale="de"):Envelope|null {
  const operation=findOperation(registry,name);
  if(!operation || operation.public || grant && grant.resource!==MCP_RESOURCE || canAccess(operation,grant))return null;
  if(!grant)return failure("auth_required",1000,"This operation needs a signed-in person.","Connect with OAuth and let the person select the required permissions.",locale);
  const missing=operation.requiredScopes.filter(scope=>!grant.scopes.some(granted=>granted===scope));
  const spending=missing.includes("credits:spend");
  const envelope=failure(spending ? "credits_spend_not_granted" : "insufficient_scope",spending ? 1003 : 1002,"This operation needs additional permissions.",`Reconnect with OAuth and let the person grant ${missing.join(" and ")}.`,locale);
  envelope.errors[0]={...envelope.errors[0],details:{missing_scopes:missing}};
  return envelope;
}
/** Protocol errors are separate from operation execution/business errors. */
export function validateToolCall(registry:Registry,name:string,input:Record<string,unknown>):Envelope|null {
  const locale:AcademyLocale=input.locale==="en"||input.locale==="es"?input.locale:"de";
  const operation=findOperation(registry,name);
  if(!operation)return failure("not_found",1101,"Unknown tool.","Read tools/list for available tools.",locale);
  // Old names accept old field names; the Academy normalizes and checks them.
  if(operation.mcp!.deprecatedAliases.includes(name))return null;
  // A retry key on a read has no effect and is no reason to refuse the call.
  const {idempotencyKey:_unused,...withoutKey}=input;
  const validate = validatorsFor(registry)(toolInputSchema(operation));
  if(!validate(isReadOnly(operation) ? withoutKey : input))return failure("validation_failed",1100,"Invalid tool arguments.","Read tools/list and use the declared fields and types.",locale);
  return null;
}
export async function executeOperation(registry:Registry,name:string,input:Record<string,unknown>,identity:CallIdentity|null):Promise<Envelope> {
  const errorLocale:AcademyLocale=input.locale==="en" || input.locale==="es" ? input.locale : "de";
  const fail=(slug:string,code:number,message:string,hint:string)=>failure(slug,code,message,hint,errorLocale);
  const operation=findOperation(registry,name);
  if(!operation)return fail("not_found",1101,"Unknown tool.","Read tools/list for the current operation registry.");
  let grant=identity?.grant ?? null;
  if(!operation.public && identity) {
    try {grant=await identity.revalidate();} catch {return fail("temporarily_unavailable",9002,"Authorization cannot be verified.","Retry later.");}
  }
  if(!operation.public && grant && grant.resource!==MCP_RESOURCE)return fail("invalid_token",1001,"This token is for another resource.","Use an OAuth token issued for the MCP resource.");
  const denied=accessFailure(registry,name,identity ? grant : null,errorLocale);
  if(denied)return denied;
  const {locale="de",idempotencyKey,...serviceInput}=input;
  if(!["de","en","es"].includes(locale as string))return fail("locale_not_supported",1107,"Unsupported locale.","Use de, en or es.");
  if(idempotencyKey!==undefined && (typeof idempotencyKey!=="string" || !/^[\x21-\x7e]{1,200}$/.test(idempotencyKey)))return fail("validation_failed",1100,"Invalid idempotency key.","Use a nonempty ASCII idempotencyKey of at most 200 characters.");
  const alias=operation.mcp!.deprecatedAliases.includes(name);
  // Only declared legacy aliases defer normalization to Academy. Canonical inputs stay strict.
  const validator = validatorsFor(registry);
  if(!alias && !validator(operation.inputSchema)(serviceInput))return fail("validation_failed",1100,"The tool input does not match its schema.","Read tools/list and supply the declared fields and types.");
  const payment=serviceInput.payment;
  const paid=operation.creditEffect==="spend" || operation.creditEffect==="conditional" && payment && typeof payment==="object" && (payment as Record<string,unknown>).kind==="credits";
  if(paid && !grant?.scopes.includes("credits:spend"))return fail("credits_spend_not_granted",1003,"This grant cannot spend credits.","Reconnect with explicit credits:spend consent.");
  if(paid && idempotencyKey===undefined)return fail("idempotency_key_required",1104,"Credit spending needs an idempotency key.","Reuse one unique idempotencyKey for retries of this confirmed action.");
  // Quote consent and stored spending approvals remain authoritative Academy business rules.
  const headers:Record<string,string>={"Content-Type":"application/json",Accept:"application/json"};
  if(typeof idempotencyKey==="string")headers["Idempotency-Key"]=idempotencyKey;
  if(!operation.public) {
    const service=process.env.ACADEMY_MCP_SERVICE_TOKEN;
    if(!identity || !service)return fail("temporarily_unavailable",9002,"Personal Academy operations are unavailable.","The service operator must configure the Academy service authorization.");
    headers.Authorization=`Bearer ${identity.accessToken}`;
  }
  try {
    const response=await request("/api/academy/execute",{method:"POST",headers,body:JSON.stringify({operation:operation.id,input:serviceInput,locale})});
    const envelope:unknown=await response.json().catch(()=>null);
    if(isLimitAnswer(response,envelope))return rateLimited(retryAfterSeconds(response),errorLocale);
    if(!isEnvelope(envelope))throw new Error("Invalid service envelope");
    if(!response.ok && envelope.success)throw new Error("Inconsistent service status");
    if(envelope.success && !validator(operation.outputSchema)(envelope.result))throw new Error("Service result does not match declared result schema");
    if(!validator(envelopeOutputSchema(operation.outputSchema))(envelope))throw new Error("Service envelope does not match MCP output schema");
    return envelope;
  } catch {return fail("temporarily_unavailable",9002,"Academy service is unavailable.","Retry later. For an uncertain credit outcome, inspect the credit ledger before retrying.");}
}

/** Written for agents, therefore all in English and described in resources/list. */
const DOCS={
  quickstart:{path:"/quickstart.md",title:"Quickstart for agents",description:"First requests against the REST API and MCP server: read the index, find content, connect. English."},
  errors:{path:"/v1/errors?locale=en",title:"Error codes",description:"Every error slug with its meaning and what to do next. Read it when a call fails and the hint is not enough. English."},
  "package-format":{path:"/en/developers/paketformat.md",title:"Package format",description:"How installation plans, lockfiles and file hashes work. Only needed for academy_install and academy_check_updates. English."},
} as const;
export const DOCUMENTS=Object.entries(DOCS).map(([id,{title,description}])=>({uri:`academy://docs/${id}`,name:id,title,description,mimeType:"text/markdown"}));
export async function readDocumentation(uri:string):Promise<string> {
  const document=Object.entries(DOCS).find(([id])=>uri===`academy://docs/${id}`)?.[1];
  if(!document)throw new Error("Unknown documentation resource");
  const response=await request(document.path,{headers:{Accept:"text/markdown","Accept-Language":"en"}});
  if(response.status===429)throw new AcademyUnavailable(rateLimited(retryAfterSeconds(response),"en"));
  if(!response.ok || !(response.headers.get("content-type") ?? "").match(/text\/(markdown|plain)/))throw new Error("Live documentation unavailable");
  return response.text();
}
