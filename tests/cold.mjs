// Cold process exercise on a disposable database. No shutdown or power changes on the host.
import {spawnSync} from "node:child_process"
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {fileURLToPath} from "node:url"
import {setTimeout as delay} from "node:timers/promises"
import {randomUUID} from "node:crypto"
import assert from "node:assert/strict"
import Database from "better-sqlite3"
import plugin from "../server.ts"
import host from "../host.ts"
import {change} from "../contract.ts"

const [, ,operation,dir,scenario]=process.argv
if(!operation){
 const sample=mkdtempSync(join(tmpdir(),"orc-restart-"))
 try{
  for(const kind of ["saved","claimed","missing","waiting"]){
   const folder=join(sample,kind);mkdirSync(folder)
   for(const action of ["interrupt","wake"]){
    const r=spawnSync(process.execPath,["--experimental-strip-types",fileURLToPath(import.meta.url),action,folder,kind],{encoding:"utf8",timeout:20000,windowsHide:true})
    assert.equal(r.status,action==="interrupt"?41:0,r.stderr+r.stdout)
    if(r.stdout)console.log(r.stdout.trim())
   }
  }
 }finally{rmSync(sample,{recursive:true,force:true,maxRetries:3})}
}else{
 const now=Date.now
 if(operation==="wake")Date.now=()=>now()+12*3600000
 let rpc,service,runs=0
 const ctl=new AbortController()
 const db=new Database(join(dir,"data.sqlite"))
 const read=()=>JSON.parse(db.prepare("SELECT value FROM boards").get().value)
 function output(id){return {value:JSON.stringify({action:"accept",summary:"verified",files:[],taskId:id,options:[],agents:[],ideas:[],memory:"ok"}),input:1,output:1}}
 async function handle(name,args){
   if(name!=="infer")return host.handlers[name](args,{experimental_paths:{dataDir:dir,tempDir:dir},signal:ctl.signal})
   runs++
   if(operation==="interrupt"){
     if(scenario==="waiting")return {value:JSON.stringify({action:"ask",summary:"Choice?",files:[],taskId:"01",options:["A","B"],agents:[],ideas:[],memory:""}),input:1,output:1}
     const folder=join(dir,"attempts",args.id)
     if(scenario!=="missing"){
       mkdirSync(folder,{recursive:true})
       writeFileSync(join(folder,"claim"),"test")
       if(scenario==="saved")writeFileSync(join(folder,"result.json"),JSON.stringify(output("01")))
     }
     process.exit(41)
   }
   return output(scenario==="waiting"?"02":"01")
 }
 plugin({
  storage:{database:()=>db,migrate:(_,all)=>{if(!db.prepare("SELECT name FROM sqlite_master WHERE name='boards'").get())all.forEach(sql=>db.exec(sql))}},
  realtime:{publish(){}},events:{on(){}},rpc:{register:(_,r)=>{rpc=r}},agents:{registerTool(){},configure(){}},
  hosts:{experimental_client:()=>({call:handle})},background:{service:(_,s)=>service=s},
  sdk:{threads:{get:async()=>({projectId:"project",environmentId:"env",providerId:"codex"})},
   environments:{get:async()=>({hostId:"host"})},providers:{models:async()=>({models:[{id:"gpt-6.3-astra",supportedReasoningEfforts:[{reasoningEffort:"xhigh"}]}]})},
   system:{usageLimits:async()=>({codex:{status:"ok",windows:[]}})}}
 })
 async function act(action,text){await rpc.update({threadId:"owner",change:change.parse({id:randomUUID(),action,text})})}
 if(operation==="interrupt"){
    await act("add","A")
    if(scenario==="waiting")await act("add","B")
    await act("enable")
 }
 const runner=service.start(ctl.signal)
 try{
  for(let i=0;i<100;i++){
    const s=read()
    if(operation==="interrupt"&&s.tasks[0].status==="ask")process.exit(41)
    if(operation==="wake"&&(s.hold||s.tasks.at(-1).status==="done"))break
    await delay(100)
  }
  const state=read()
  if(scenario==="claimed"){
   assert.ok(state.hold);assert.equal(state.spent,1);assert.equal(runs,0)
  }else{
   assert.equal(state.tasks.at(-1).status,"done")
   assert.equal(state.spent,scenario==="saved"?1:2)
   assert.equal(runs,scenario==="saved"?0:1)
   if(scenario==="waiting")assert.equal(state.tasks[0].status,"ask")
   if(scenario==="missing")assert.notEqual(state.calls[0].id,state.calls[1].id)
  }
  console.log("PASS",scenario,"+12h simulated",state.tasks.map(t=>t.status),state.spent)
 }finally{ctl.abort();await runner;db.close()}
}
