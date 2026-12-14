// Offline soak. Real server, on-disk SQLite, real scheduler delays and a deterministic model/transport.
import {mkdtempSync,rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import Database from "better-sqlite3"
import assert from "node:assert/strict"
import plugin from "../server.ts"
import {change} from "../contract.ts"
import {setTimeout as delay} from "node:timers/promises"
import {randomUUID} from "node:crypto"
const dir=mkdtempSync(join(tmpdir(),"orc-test-")),file=join(dir,"project.sqlite")
const result=value=>({value:JSON.stringify(value),input:0,output:0})
let db,controller,service,runner,rpc,count=0,cut=false,restored=0
const receipts=new Map()
const time=Date.now()
function current(){return JSON.parse(db.prepare("SELECT value FROM boards").get().value)}
const model="gpt-6.3-astra"
const agents=[false,true].map(independent=>({independent,profile:independent?"critic":"analyst",role:independent?"critic":"author",task:"sum",effort:"low",model}))
async function handle(name,args){
 if(name==="inspect"){
   if(receipts.has(args.id)){restored++;return {status:"done",result:receipts.get(args.id)}}
   return {status:"missing"}
 }
 if(name==="release"){receipts.delete(args.id);return true}
 assert.equal(name,"infer")
 count++
 const s=current(),j=s.calls.find(j=>j.id===args.id)
 const task=s.tasks.find(t=>t.id===s.active)||s.tasks.find(t=>t.status==="backlog")
 const taskId=task.id
 await delay(65)
 let response
 if(j.owner){
   const reviewing=!!s.active
   const files=reviewing?[{name:"result.json",format:"json",content:JSON.stringify({sum:Number(taskId)*3})}]:[]
   response=result({taskId,action:task.draft?"accept":reviewing?"verify":"delegate",summary:task.draft?"@"+task.draft.seal.hash:"case "+taskId,files:task.draft?[]:files,agents:reviewing?[]:agents,ideas:[],memory:"decision "+taskId,options:[]})
 }else{
   if(task.after)assert.ok(args.entries.find(x=>x.id==="file-"+task.after+"-0"))
   const checks=["verified"]
   if(j.checkId){
     const entry=args.entries.find(x=>x.id==="proof-"+j.checkId)
     assert.equal(JSON.parse(JSON.parse(entry.text).payload.files[0].content).sum,Number(taskId)*3)
     checks.push("APPROVE "+j.checkId)
   }
   response=result({status:"result",summary:"case "+taskId,checks,limits:"",files:[]})
   if(j.checkId)response.audit=["ok memory_get proof-"+j.checkId]
 }
 receipts.set(j.id,response)
 if(count===16&&!cut){cut=true;controller.abort()} // Lost confirmation after host wrote a receipt.
 return response
}
function boot(){
 controller=new AbortController()
 db=new Database(file)
 plugin({
  storage:{database:()=>db,migrate:(_,all)=>{if(!db.prepare("SELECT name FROM sqlite_master WHERE name='boards'").get())all.forEach(sql=>db.exec(sql))}},
  realtime:{publish(){}},events:{on(){}},rpc:{register:(_,r)=>{rpc=r}},agents:{registerTool(){},configure(){}},
  hosts:{experimental_client:()=>({call:handle})},background:{service:(_,s)=>service=s},
  sdk:{threads:{get:async()=>({projectId:"project",environmentId:"env",providerId:"codex"})},
   environments:{get:async()=>({hostId:"host"})},providers:{models:async()=>({models:[{id:model,supportedReasoningEfforts:[{reasoningEffort:"xhigh"},{reasoningEffort:"low"}]}]})},
   system:{usageLimits:async()=>({codex:{status:"ok",windows:[]}})}}
 })
}
async function update(action,extra={}){await rpc.update({threadId:"owner",change:change.parse({action,id:randomUUID(),...extra})})}
async function wait(pred){while(!pred(current())){const s=current();if(s.hold||s.tasks.some(t=>t.status==="blocked")||Date.now()-time>360000)throw Error(s.hold||JSON.stringify(s.events.slice(-2)));await delay(100)}}
async function close(){controller.abort();await runner;db.close()}
try{
 boot()
 for(let i=1;i<=32;i++)await update("add",{text:"batch "+i,quality:"independent",requires:"json",after:i===1?"":String(i-1).padStart(2,"0")})
 await update("enable")
 runner=service.start(controller.signal)
 await wait(()=>cut);await close()
 boot();runner=service.start(controller.signal)
 await wait(s=>s.tasks[8].status==="done")
 await update("pause")
 const n=current().spent;await delay(3000);assert.equal(current().spent,n)
 await update("resume")
 await wait(s=>s.tasks[15].status==="done")
 await close();boot();runner=service.start(controller.signal)
 await wait(s=>s.tasks.every(t=>t.status==="done"))
 const state=current()
 assert.equal(state.memory.length,32);assert.ok(state.tasks.every(t=>t.proof.mode==="reviewed"));assert.equal(state.spent,192);assert.equal(count,192);assert.equal(restored,1)
 assert.equal(receipts.size,0)
 console.log(JSON.stringify({tasks:state.tasks.length,simulatedCalls:count,sqliteReopens:2,recovered:restored,pause:true,elapsedSeconds:(Date.now()-time)/1000}))
}finally{
 if(db?.open)await close()
 rmSync(dir,{recursive:true,force:true})
}
