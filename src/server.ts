/** MCP metadata and execution are generated from the live Academy registry. */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema,ListToolsRequestSchema,ListResourcesRequestSchema,ReadResourceRequestSchema,type CallToolResult,McpError,ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { accessFailure,currentRegistry,toolsFor,executeOperation,readDocumentation,DOCUMENTS,type AcademyLocale,type CallIdentity,AcademyUnavailable,failure,validateToolCall } from "./academy-client.js";
import { DOCS_INSTRUCTIONS,FULL_INSTRUCTIONS } from "./core/instructions.js";
import { resultText } from "./core/result-text.js";
import { isDocsTool } from "./core/docs-tools.js";
export const VERSION="0.7.0";
/** Limit reached and service down are different messages to the agent (#66). */
function unavailable(error:unknown,message:string,fallback:ReturnType<typeof failure>):McpError {
  const envelope=error instanceof AcademyUnavailable ? error.envelope : fallback;
  return new McpError(ErrorCode.InternalError,envelope.errors[0]?.slug==="rate_limited" ? "Academy request limit reached" : message,envelope);
}
export interface ServerOptions {identity?:CallIdentity|null; mode?:"full"|"docs"}
export function createServer(options:ServerOptions={}):Server {
  const docs=options.mode==="docs";
  const identity=docs ? null : options.identity ?? null;
  const instructions=docs ? DOCS_INSTRUCTIONS : FULL_INSTRUCTIONS;
  const server=new Server({name:"mcp-academy",version:VERSION},{capabilities:{tools:{},resources:{}},instructions});
  server.setRequestHandler(ListToolsRequestSchema,async()=>{
    try {
      const grant=identity?.revalidate ? await identity.revalidate() : identity?.grant ?? null;
      const tools=toolsFor(await currentRegistry(),grant);
      return {tools:docs ? tools.filter(tool=>isDocsTool(tool.name)) : tools};
    } catch(error) {
      throw unavailable(error,"Academy registry unavailable",failure("temporarily_unavailable",9002,"Authorization is unavailable.","Retry later."));
    }
  });
  server.setRequestHandler(CallToolRequestSchema,async(request):Promise<CallToolResult>=>{
    let envelope;
    try {
      if(docs && !isDocsTool(request.params.name)) {
        const input=request.params.arguments ?? {};
        const locale=input.locale==="en" || input.locale==="es" ? input.locale : "de";
        throw new McpError(ErrorCode.InvalidParams,"Unknown tool",failure("not_found",1101,"Unknown tool.","Use search and fetch on the documentation endpoint.",locale));
      }
      const registry=await currentRegistry(),input=request.params.arguments ?? {};
      const locale:AcademyLocale=input.locale==="en" || input.locale==="es" ? input.locale : "de";
      const denied=accessFailure(registry,request.params.name,identity?.grant ?? null,locale);
      if(denied)return {content:[{type:"text",text:JSON.stringify(denied)}],structuredContent:denied,isError:true};
      const invalid=validateToolCall(registry,request.params.name,input);
      if(invalid)throw new McpError(ErrorCode.InvalidParams,invalid.errors[0].slug==="not_found"?"Unknown tool":"Invalid tool arguments",invalid);
      envelope=await executeOperation(registry,request.params.name,input,identity);
    }
    catch(error) {if(error instanceof McpError)throw error;envelope=error instanceof AcademyUnavailable ? error.envelope : failure("temporarily_unavailable",9002,"Academy service is unavailable.","Retry later.");}
    return {content:[{type:"text",text:resultText(envelope)}],structuredContent:envelope,isError:!envelope.success};
  });
  server.setRequestHandler(ListResourcesRequestSchema,async()=>({resources:DOCUMENTS}));
  server.setRequestHandler(ReadResourceRequestSchema,async request=>{
    try {return {contents:[{uri:request.params.uri,mimeType:"text/markdown",text:await readDocumentation(request.params.uri)}]};}
    catch(error) {throw unavailable(error,"Academy documentation unavailable",failure("temporarily_unavailable",9002,"Live documentation is unavailable.","Retry later."));}
  });
  return server;
}
