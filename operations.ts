import type {runResult} from "./contract.ts"
import type {z} from "zod"

type Denied=NonNullable<z.infer<typeof runResult>["rejected"]>

// Only the CLI event envelope is authoritative. Never log command lines,
// tool arguments, server names, search terms, or model-generated output.
export function inspectOperations(output:string,web:boolean,allowed:readonly string[]){
 let input=0,outputTokens=0,rejected:Denied|undefined
 const audit:string[]=[]
 const denials=new Set<Denied>()
 for(const line of output.split(/\r?\n/)){
   if(!line.startsWith("{"))continue
   const evt=JSON.parse(line)
   if(evt.type==="turn.completed"){
     input+=Number(evt.usage?.input_tokens||0)
     outputTokens+=Number(evt.usage?.output_tokens||0)
   }
   const item=evt.item
   switch(item?.type){
     case "command_execution":case "file_change":case "collab_tool_call":
       denials.add(item.type);break
     case "mcp_tool_call":
       if(item.server!=="orchestrator")denials.add("external_mcp")
       else if(!allowed.includes(item.tool))denials.add("ungranted_mcp")
       break
     case "web_search":
       if(!web)denials.add("web_search")
       else if(evt.type==="item.completed")audit.push("web_search")
   }
 }
 for(const kind of denials){
   rejected??=kind
   audit.push("denied "+kind)
 }
 return {input,output:outputTokens,audit,rejected}
}
