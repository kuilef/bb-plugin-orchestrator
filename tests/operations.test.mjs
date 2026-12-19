import {test} from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {mkdtemp,mkdir,writeFile,rm} from "node:fs/promises"
import {tmpdir} from "node:os"
import {join} from "node:path"
import host,{recordExecution} from "../host.ts"
import {inspectOperations} from "../operations.ts"
import {runResult} from "../contract.ts"

const trace=(...items)=>[...items.flatMap(item=>["item.started","item.completed"].map(type=>({type,item}))),
 {type:"turn.completed",usage:{input_tokens:9,output_tokens:7}}].map(x=>JSON.stringify(x)).join("\r\n")
const own={type:"mcp_tool_call",server:"orchestrator",tool:"browse"}
test("Allowed operations, search and text mentioning a forbidden operation",()=>{
 const log=trace(own,{type:"web_search"},{type:"agent_message",text:trace({type:"file_change"})})
 const result=inspectOperations(log,true,["browse"])
 assert.deepEqual(result,{input:9,output:7,audit:["web_search"],rejected:undefined})
})
test("Every forbidden event remains denied, even if only the start was emitted",()=>{
 for(const [kind,item] of [
   ["external_mcp",{...own,server:"other"}],["ungranted_mcp",{...own,tool:"shell"}],
   ...["web_search","command_execution","file_change","collab_tool_call"].map(type=>[type,{type}])
 ]){
   const raw=trace({...item,arguments:"not-for-logs"})
   for(const log of [raw,raw.split("\r\n")[0]]){
     const meta=inspectOperations(log,false,["browse"])
     assert.equal(meta.rejected,kind)
     assert.deepEqual(meta.audit,["denied "+kind])
     assert.doesNotMatch(JSON.stringify(meta),/not-for-logs/)
   }
 }
})
test("Rejected outcome is durable across inspect, quarantines payload and never promotes a claim alone",async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),"orchestrator-receipt-"))
 t.after(()=>rm(dataDir,{recursive:true,force:true}))
 const id=randomUUID(),dir=join(dataDir,"attempts",id)
 const inspect=()=>host.handlers.inspect({id},{experimental_paths:{dataDir}})
 await mkdir(dir,{recursive:true})
 await writeFile(join(dir,"claim"),"1")
 await writeFile(join(dir,"response.json"),"private answer")
 assert.equal((await inspect()).status,"uncertain")
 const receipt=await recordExecution(dir,trace({type:"web_search"},{...own,server:"private"}),true,["browse"],[])
 const stored=await inspect()
 assert.equal(stored.status,"done")
 assert.deepEqual(stored.result,runResult.parse(receipt))
 assert.equal(stored.result.value,"")
 assert.equal(stored.result.rejected,"external_mcp")
 assert.equal(stored.result.input,9)
 assert.doesNotMatch(JSON.stringify(stored),/private/)
})
