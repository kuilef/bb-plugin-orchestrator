import {test} from "node:test"
import assert from "node:assert/strict"
import Database from "better-sqlite3"
import plugin from "../server.ts"
import {change} from "../contract.ts"

function fixture(percent=10){
 const db=new Database(":memory:"), mock={db,sent:[],calls:[],answers:[],controller:new AbortController()}
 let seq=0
 plugin({
  storage:{database:()=>db,migrate:(_,ms)=>ms.forEach(sql=>db.exec(sql))},
  realtime:{publish(){}},events:{on(name,fn){(mock.handlers??={})[name]=fn}},cli:{register(spec){mock.cli=spec.run}},rpc:{register:(_,handlers)=>{mock.rpc=handlers}},
  agents:{registerTool:spec=>mock.tool=spec.execute,configure:fn=>mock.configure=fn},
  hosts:{experimental_client:()=>({call:async (name,args)=>{
   if(name==="release")return true
   if(name==="inspect")return mock.failures?.get(args.id)||{status:"missing"}
   mock.calls.push(args)
   const next=mock.answers.shift();if(!next)throw Error("Unexpected inference")
   if(typeof next==="function")return next(args)
   return {input:10,output:4,value:JSON.stringify(next)}
  }})},
  background:{service:(name,opts)=>mock.start=()=>opts.start(mock.controller.signal)},
  sdk:{
   threads:{get:async({threadId})=>({projectId:threadId==="other"?"project2":"project",title:threadId,providerId:"codex",environmentId:"env"}),
    events:{list:async({threadId,types,order,limit,afterSeq=-1,beforeSeq=Infinity})=>{
     if(mock.eventsFail)throw Error("events unavailable")
     const rows=(mock.events||[]).filter(r=>r.threadId===threadId&&types.includes(r.type)&&r.seq>afterSeq&&r.seq<beforeSeq)
     return (order==="desc"?rows.reverse():rows).slice(0,limit)
    }},
    send:async args=>{if(mock.sendFail)throw Error("busy");mock.sent.push(args)}},
   environments:{get:async()=>({hostId:"host"})},
   providers:{models:async()=>({models:[{id:"gpt-6.3-astra",supportedReasoningEfforts:[{reasoningEffort:"xhigh"}]}]})},
   system:{usageLimits:async()=>({codex:{status:"ok",windows:[{label:"recent",usedPercent:percent,resetsAt:null}]}})}
  }
 })
 mock.read=async(threadId="one")=>JSON.parse(await mock.rpc.read({threadId}))
 mock.update=async(action,text="",extra={})=>mock.rpc.update({threadId:"one",change:change.parse({id:String(++seq),action,text,...extra})})
 mock.ctx={projectId:"project",threadId:"one"}
 mock.active=thread=>mock.configure({project:{id:"project"},thread:{id:thread},provider:{id:"codex"}})
 mock.wait=async pred=>{
   for(let i=0;i<360;i++){if(pred((await mock.read()).state))return;await new Promise(r=>setTimeout(r,40))}
   assert.fail("service timeout")
 }
 mock.close=async p=>{mock.controller.abort();await p;db.close()}
 return mock
}
const response=(action,summary="task",taskId="01")=>({action,summary,taskId,agents:[],options:[],files:[],memory:"",ideas:[]})

test("Project boundaries, tool activation and thread ownership in real SQLite",async()=>{
 const f=fixture()
 assert.deepEqual(f.active("one").tools,[])
 await f.update("guide","goal");assert.equal((await f.read()).state.guide,"goal")
 assert.equal(await f.rpc.badge({threadId:"one"}),"")
 await f.update("remember","A");await f.update("share","rule")
 await f.update("enable");assert.deepEqual(f.active("one").tools,["orchestrator_queue"])
 assert.match(await f.rpc.badge({threadId:"one"}),/принято/)
 assert.deepEqual(f.active("two").tools,[])
 const board=await f.read("other")
 assert.equal(board.state.memory.length,0);assert.equal(board.shared[0].text,"rule")
 await assert.rejects(f.tool({action:"add",text:"x"},{...f.ctx,threadId:"two"}))
 await assert.rejects(f.tool({action:"add",text:"x"},f.ctx),/status/)
 await f.tool({action:"status"},f.ctx)
 await f.tool({action:"add",text:"x"},f.ctx)
 assert.equal((await f.read()).state.tasks.length,1)
 await f.update("disable");assert.deepEqual(f.active("one").tools,[])
 f.db.close()
})
test("At 100% quota the service waits without inference",async()=>{
 const f=fixture(100)
 await f.update("enable");await f.update("add","One")
 const p=f.start()
 try{await f.wait(s=>s.quota.length);assert.equal(f.calls.length,0);assert.equal((await f.read()).state.spent,0)}
 finally{await f.close(p)}
})
test("A missing CSV blocks only that task. The service continues",async()=>{
 const f=fixture()
 await f.update("enable");await f.update("add","One",{requires:"csv"});await f.update("add","Two")
 f.answers.push(response("accept"),response("accept","ok","02"))
 const p=f.start()
 try{await f.wait(s=>s.tasks[1].status==="done");const {state}=await f.read()
    assert.equal(state.tasks[0].status,"blocked");assert.equal(state.hold,"");assert.equal(f.calls.length,2)}
 finally{await f.close(p)}
})
test("Workspace request only in original BB chat, claim once, review after deliver",async()=>{
 const f=fixture()
 await f.update("enable");await f.update("bridge");await f.update("add","A");await f.update("grant","local")
 f.answers.push(response("workspace","untrusted model output"),response("accept"))
 const p=f.start()
 try{
   await f.wait(s=>s.tasks[0].handoff?.stage==="pending")
   assert.equal(f.sent.length,0)
   assert.equal((await f.read()).connection.needsLink,true)
   await f.tool({action:"status"},f.ctx)
   await f.wait(()=>f.sent.length)
   assert.equal(f.sent[0].threadId,"one");assert.doesNotMatch(f.sent[0].input[0].text,/untrusted/)
   const obj={action:"claim",target:"01",note:(await f.read()).state.tasks[0].handoff.key}
   const claimed=JSON.parse(await f.tool(obj,f.ctx))
   assert.equal(claimed.permissions[0].text,"local")
   await assert.rejects(f.tool(obj,f.ctx))
   await f.tool({...obj,action:"deliver",text:"checked input"},f.ctx)
   await f.wait(s=>s.tasks[0].status==="done")
   assert.match(f.calls[1].prompt,/checked input/)
   assert.equal(f.sent.length,1)
 }finally{await f.close(p)}
})
test("Review rejects missing author. Retained critical report survives automatic targeted revision",async()=>{
 const f=fixture()
 await f.update("enable");await f.update("add","Analysis",{quality:"independent"})
 const worker={profile:"analyst",role:"author",independent:false,model:"gpt-6.3-astra",effort:"xhigh",task:"count"}
 const both={...response("delegate"),agents:[worker,{...worker,profile:"critic",role:"review",independent:true}]}
 const report={status:"result",summary:"ok",checks:["measured"],limits:"",files:[]}
 f.answers.push(both,{...report,status:"blocked"},report,response("accept"),{...response("delegate"),agents:[worker]},report,response("accept","ok"))
 const p=f.start()
 try{
   await f.wait(s=>s.tasks[0].status==="done")
   const {state}=await f.read()
   assert.equal(state.tasks[0].corrections,1)
   assert.equal(state.calls.filter(j=>j.independent).length,1)
   assert.equal(state.calls.filter(j=>j.profile==="analyst").length,2)
   assert.match(f.calls[4].prompt,/Приёмка отклонена/)
 }finally{await f.close(p)}
})
test("Unavailable host, late response or empty output never marks a job done",async()=>{
 const f=fixture()
 await f.update("enable");await f.update("add","A")
 f.answers.push(response("accept",""))
 const p=f.start()
 try{await f.wait(s=>!!s.hold);assert.notEqual((await f.read()).state.tasks[0].status,"done")}
 finally{await f.close(p)}
})
test("An unsupported execution claim on the first plan goes back to Astra before accepting",async()=>{
 const f=fixture()
 await f.update("enable");await f.update("add","KITE",{note:"Подтверди оптимальность реально выполненным программным расчётом.",quality:"auto"})
 f.answers.push(response("accept","Программный перебор дал 51"),response("blocked","Инструменты недоступны"))
 const p=f.start()
 try{
   await f.wait(s=>s.tasks[0].status==="blocked")
   const {state}=await f.read()
   assert.match(f.calls[1].prompt,/Нет записи об успешном выполнении кода/)
   assert.equal(state.tasks[0].corrections,1)
   assert.equal(state.tasks[0].result,"")
   assert.equal(state.spent,2)
   assert.equal(state.calls[0].status,"error")
 }finally{await f.close(p)}
})
test("Scheduler · terminal context failure leads to one compact call and a new id",async()=>{
 const f=fixture()
 f.failures=new Map()
 await f.update("enable");await f.update("add","Compact")
 f.answers.push(args=>{f.failures.set(args.id,{status:"failed",failure:"context"});throw Error("host failure")},response("accept"))
 const runner=f.start()
 try{
  await f.wait(s=>s.tasks[0].status==="done")
  const {state}=await f.read()
  assert.equal(state.spent,2)
  assert.notEqual(f.calls[0].id,f.calls[1].id)
  assert.equal(state.calls[1].retryOf,f.calls[0].id)
  assert.match(f.calls[1].prompt,/Контекст предыдущей попытки переполнен/)
 }finally{await f.close(runner)}
})
test("Scheduler · unanswered choice becomes project memory via the real board RPC",async()=>{
 const f=fixture()
 await f.update("enable");await f.update("add","Selection")
 f.answers.push({...response("ask","Which scope?"),options:["All","Just one"]})
 const runner=f.start()
 try{
  await f.wait(s=>s.tasks[0].status==="ask")
  const {state}=await f.read()
  await f.update("pause")
  await f.update("answer","All",{target:"01",note:state.decisions[0].id})
  const saved=(await f.read()).state
  assert.equal(saved.decisions[0].state,"answered")
  assert.equal(saved.memory[0].user,true)
  assert.match(saved.memory[0].text,/Which scope.*All/)
  assert.equal(saved.spent,1)
 }finally{await f.close(runner)}
})

test("Native and CLI preflight require the same turn, board, channel and active generation",async()=>{
 const f=fixture(),cli=(...argv)=>f.cli(argv,f.ctx)
 const add=JSON.stringify({action:"add",text:"One",quality:"research",requires:"md"})
 try{
  assert.equal((await cli("status")).exitCode,1)
  await f.update("enable")
  assert.equal((await f.read()).connection.connected,false)
  assert.equal((await f.cli(["status"],{})).exitCode,1)
  assert.equal((await f.cli(["status"],{...f.ctx,threadId:"two"})).exitCode,1)
  assert.equal((await f.cli(["status"],{...f.ctx,projectId:"unrelated"})).exitCode,1)
  assert.equal((await cli("request","--payload",add)).exitCode,1)
  assert.equal((await cli("request","--payload",'{"action":"enable"}')).exitCode,1)
  assert.equal((await cli("request","--payload",'{"action":"status","threadId":"two"}')).exitCode,1)
  const probe=JSON.parse((await cli("status")).stdout)
  assert.equal(probe.connection.channel,"cli")
  assert.equal(probe.connection.connected,true)
  assert.equal(probe.tasks.length,0)
  assert.deepEqual(JSON.parse((await cli("check","--payload",add)).stdout),{valid:true,saved:false,mode:"on",channel:"cli"})
  assert.equal((await f.read()).state.tasks.length,0)
  assert.equal((await cli("check","--payload",'{"action":"pause"}')).exitCode,1)
  assert.equal((await cli("request","--payload","invalid")).exitCode,1)
  assert.equal((await cli("request")).exitCode,1)
  await assert.rejects(f.tool({action:"add",text:"native"},f.ctx),/status/)
  assert.equal((await cli("request","--payload",add)).exitCode,0)
  assert.equal((await cli("request","--payload",add)).exitCode,1)
  const s=(await f.read()).state
  assert.equal(s.tasks.length,1);assert.equal(s.tasks[0].quality,"research");assert.equal(s.tasks[0].requires,"md")
  f.events=[{threadId:"one",seq:9,type:"client/turn/requested",createdAt:Date.now()}]
  const next=JSON.stringify({action:"add",text:"Another"})
  assert.equal((await cli("request","--payload",next)).exitCode,1)
  assert.equal((await f.read()).connection.connected,false)
  await f.tool({action:"status"},f.ctx)
  assert.equal((await f.read()).connection.channel,"tool")
  await f.update("disable");await f.update("enable")
  await assert.rejects(f.tool({action:"add",text:"no"},f.ctx),/status/)
  assert.equal((await f.read()).state.tasks.length,1)
  f.eventsFail=true
  await assert.rejects(f.tool({action:"status"},f.ctx),/BB/)
  assert.equal((await f.read()).connection.connected,false)
  assert.equal((await cli("request","--payload",'{"action":"pause"}')).exitCode,0)
 }finally{f.db.close()}
})

test("Connection button uses fixed input in the owner thread, never invents a card or confirms dispatch as success",async()=>{
 const f=fixture(),owner={threadId:"one"}
 try{
  await f.update("enable")
  await assert.rejects(f.rpc.connect({threadId:"two"}))
  f.sendFail=true
  await assert.rejects(f.rpc.connect(owner))
  assert.match((await f.read()).connection.problem,/свободного/)
  f.sendFail=false
  await f.rpc.connect(owner)
  assert.equal(f.sent[0].mode,"start");assert.equal(f.sent[0].threadId,"one")
  assert.match(f.sent[0].input[0].text,/bb orchestrator status/)
  assert.equal((await f.read()).connection.waiting,true)
  await assert.rejects(f.rpc.connect(owner))
  assert.equal(f.sent.length,1)
  assert.equal((await f.read()).connection.connected,false)
  await f.tool({action:"status"},f.ctx)
  const {state,connection}=await f.read()
  assert.equal(connection.connected,true);assert.equal(connection.waiting,false)
  assert.equal(state.tasks.length,0);assert.equal(state.calls.length,0)
  assert.match(await f.rpc.badge(owner),/инструмент/)
 }finally{f.db.close()}
})

test("Old board replays only post-enable starts across pages, survives reload, stale ack, duplicate events, failures",async()=>{
 const f=fixture(),owner={threadId:"one"}
 const signal=async()=>{f.handlers["experimental_thread.events"]({thread:{id:"one",projectId:"project"}});await new Promise(r=>setImmediate(r))}
 const start=(seq,time)=>({seq,type:"item/started",createdAt:time,threadId:"one",data:{item:{type:"delegation",label:"private"}}})
 try{
  await f.update("enable")
  const s=(await f.read()).state,at=s.watch.since
  delete s.watch
  s.events=[{text:"Включён режим оркестрации",at,task:""}]
  f.db.prepare("UPDATE boards SET value=? WHERE id=?").run(JSON.stringify(s),s.key)
  f.events=[start(1,at-1),{...start(2,at),threadId:"two"},{...start(3,at),type:"item/completed"},
    {...start(4,at),data:{item:{type:"agentMessage"}}},...Array.from({length:108},(_,i)=>start(5+i,at+i))]
  f.eventsFail=true;await signal()
  assert.ok((await f.read()).connection.watchError)
  f.eventsFail=false;await signal();await signal()
  const observed=await f.read()
  assert.equal(observed.connection.unseen,108)
  assert.equal(observed.state.watch.count,108)
  assert.equal(observed.state.tasks.length,0)
  assert.equal(JSON.stringify(observed).includes("private"),false)
  assert.match(await f.rpc.badge(owner),/Вне очереди 108/)
  f.events.push(start(120,at+120))
  await signal()
  await assert.rejects(f.rpc.acknowledge({...owner,sequence:112}))
  await f.rpc.acknowledge({...owner,sequence:120})
  assert.equal((await f.read()).connection.unseen,0)
  await signal()
  assert.equal((await f.read()).state.watch.count,109)
  f.events.push(start(121,at+121));await signal()
  assert.equal((await f.read()).connection.unseen,1)
  await f.update("disable");await signal()
  assert.equal(await f.rpc.badge(owner),"")
 }finally{f.db.close()}
})
