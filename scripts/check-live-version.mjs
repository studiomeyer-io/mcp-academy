#!/usr/bin/env node
/** Read-only: the running MCP server and the Academy must announce the same release (studiomeyer-io/academy#58). */
const agent={headers:{Accept:"application/json","User-Agent":"mcp-academy-version-check"}};
const read=async url=>{const response=await fetch(url,agent);if(!response.ok)throw new Error(`${url}: HTTP ${response.status}`);return response.json();};
const [health,index,discovery]=await Promise.all(["https://mcp.studiomeyer.academy/health","https://studiomeyer.academy/v1","https://studiomeyer.academy/.well-known/mcp.json"].map(read));
const versions={health:health.version,v1:index.result.mcp_version,mcp_json:discovery.version};
console.log(JSON.stringify(versions));
if(new Set(Object.values(versions)).size!==1){console.error("FAIL: raise VERSION here and ACADEMY_MCP_VERSION in the Academy together.");process.exit(1);}
