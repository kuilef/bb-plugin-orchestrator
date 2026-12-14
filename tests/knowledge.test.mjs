import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {fresh,changeState,next,receive,packet,workNeeded,fail,maintain} from "../engine.ts"
import {availableMemory,syncCopies,record,retrieval,preview,bulletin} from "../knowledge.ts"
import {knowledge,defaults,review,scoped} from "../policy.ts"
import {change} from "../contract.ts"
import {workerInstructions} from "../worker.ts"
let serial=0
function init(){
 const s=fresh("project:one","one","main","env","host","Training")
 s.mode="on";s.models=[{id:"gpt-6.3-astra",levels:["xhigh","low"]}]
 return s
}
const act=(s,action,extra={})=>changeState(s,change.parse({action,id:"x"+(++serial),...extra}),"main",[])
const call=(s,j,x,audit=[])=>receive(s,j.id,{value:JSON.stringify(x),input:1,output:1,audit})
const plan=(taskId,over={})=>({action:"accept",taskId,summary:"ok",agents:[],options:[],files:[],memory:"",ideas:[],...over})
const agent=(independent,task="verify",profile=independent?"critic":"analyst")=>({role:"tester",model:"gpt-6.3-astra",effort:"low",independent,profile,task})
const result=(fields={})=>({status:"result",summary:"checked",checks:["test"],limits:"",files:[],...fields})
const note=(key,text,replaces=[])=>({kind:"fact",key,text,source:"local test",replaces})
test("1000 records: relevant newest and older entries are previewed across roles, context stays bounded",()=>{
 const s=init()
 s.memory=Array.from({length:1000},(_,i)=>({id:"r"+i,source:"test",at:i,text:"unrelated log "+i}))
 s.memory[11].text="MICA редкое правило Вектор"
 s.memory[702].text="MICA Вектор важное уточнение"
 s.memory[999].text="MICA Вектор новая редакция"
 act(s,"guide",{text:"inspect context"})
 act(s,"add",{text:"Вектор MICA"})
 s.active="01"
 for(const profile of ["analyst","scientist","researcher","critic","reader","developer","owner"]){
  const j={profile,owner:profile==="owner",task:"01",brief:"MICA",independent:profile==="critic"}
  const entries=retrieval(s,j,knowledge(s,j,[],[]))
  const top=preview(entries)
  assert.equal(top.length,32)
  for(const k of ["r11","r702","r999"])assert.ok(top.slice(0,6).some(e=>e.id===k))
  assert.equal(entries.length,1001)
  const p=packet(s,j,[],workerInstructions,entries)
  assert.match(p,/memory_search/);assert.match(p,/memoryUsed/);assert.doesNotMatch(p,/unrelated log 510/)
 }
})
test("A cached BB record survives outage, follows edits, never revives a deleted record",()=>{
 const s=init()
 const n=record(s,note("alpha","initial"),"№ 01");n.bbId="bb1"
 const e={id:"bb1",source:"BB Memory",at:200,name:"alpha",text:"edited",version:3}
 syncCopies(s,[e])
 const saved=JSON.parse(JSON.stringify(s))
 assert.equal(availableMemory(saved,null)[0].text,"edited")
 assert.match(availableMemory(saved,null)[0].source,/Локальная копия/)
 syncCopies(saved,[])
 assert.deepEqual(availableMemory(saved,null),[])
 assert.equal(knowledge(saved,{task:"01"},[],[]).length,0)
 assert.equal(availableMemory(init(),null).length,0)
})
test("Conflicting values quarantined until versioned correction, no auto-edit of owner records",()=>{
 const s=init()
 const a=record(s,note("Reserve","MICA +3"),"№ 01")
 const b=record(s,note("reserve","MICA -3"),"№ 02")
 assert.equal(record(s,note("reserve","MICA -3"),"№ 03"),undefined)
 assert.ok(a.contested&&b.contested);assert.equal(knowledge(s,{},[],[]).length,0)
 maintain(s,"clash");maintain(s,"double")
 assert.equal(s.tasks.length,1)
 assert.equal(knowledge(s,{task:"01"},[],[]).length,2)
 const c=record(s,note("reserve","MICA -3",[a.id,b.id]),"№ 04")
 assert.equal(c.version,2);assert.equal(s.archived.length,2);assert.equal(s.memory.length,1)
 assert.throws(()=>record(s,note("reserve","stale",[a.id]),"№ 05"))
 act(s,"remember",{text:"user rule",subject:"my-rule"})
 const u=s.memory.at(-1)
 assert.throws(()=>record(s,note("my-rule","automatic",[u.id]),"№ 06"))
 act(s,"revise",{text:"my update",target:u.id})
 assert.equal(s.memory.at(-1).version,2)
})
test("Conflicts require a new wave and resolution, peers share reports only after submission",()=>{
 const s=init()
 act(s,"add",{text:"MICA",quality:"independent"})
 call(s,next(s)[0],plan("01",{action:"delegate",agents:[agent(false),agent(true)]}))
 const [a,b]=next(s)
 call(s,a,result({summary:"first answer"}))
 assert.ok(knowledge(s,{...b,independent:false},[],[]).some(e=>e.text.includes("first answer")))
 assert.ok(!knowledge(s,b,[],[]).some(e=>e.text.includes("first answer")))
 call(s,b,result({objection:"contradiction"}))
 const [j]=next(s)
 assert.throws(()=>call(s,j,plan("01",{resolution:"invented"})),/возражение/)
 call(s,j,plan("01",{action:"delegate",agents:[agent(true,"new test")]}))
 call(s,next(s)[0],result())
 call(s,next(s)[0],plan("01",{action:"verify",resolution:"new test"}))
 const final=next(s)[0]
 receive(s,final.id,{value:JSON.stringify(result({checks:["APPROVE "+final.checkId]})),input:1,output:1,audit:["ok memory_get proof-"+final.checkId]})
 call(s,next(s)[0],plan("01",{summary:"@"+final.checkId}))
 assert.equal(s.tasks[0].status,"done");assert.equal(s.tasks[0].resolution,"new test")
})
test("Goal closes after child work, next directions remain proposals, identical work suppressed",()=>{
 const s=init()
 act(s,"auto");act(s,"add",{text:"Aggregate"})
 const part={title:"Child A",note:"input",quality:"auto"}
 call(s,next(s)[0],plan("01",{action:"split",subtasks:[part,part,{...part,title:"Child B"}]}))
 assert.equal(s.tasks.length,3)
 const j=next(s)[0];assert.throws(()=>call(s,j,plan("01")),/решение/)
 call(s,j,plan("02"));call(s,next(s)[0],plan("03"))
 call(s,next(s)[0],plan("01",{goalReached:true,ideas:["Aggregate","new direction"]}))
 assert.equal(s.ideas.length,1);assert.equal(s.tasks.length,3);assert.equal(workNeeded(s),false)
 assert.throws(()=>act(s,"add",{text:"Aggregate"}),/совпадающая/)
 for(let i=0;i<20;i++)assert.equal(next(s).length,0)
})
test("Mandatory receipt and worker escalation never become direct user actions",()=>{
 const s=init()
 act(s,"add",{text:"check"})
 const [planner]=next(s)
 assert.throws(()=>call(s,planner,plan("01"),["missing memory_receipt"]),/памяти/)
 call(s,planner,plan("01",{action:"delegate",agents:[agent(false)]}))
 const j=next(s)[0];call(s,j,result(),["missing memory_receipt"])
 assert.equal(j.answer.status,"blocked");assert.equal(s.tasks[0].status,"work")
 const host=readFileSync(new URL("../host.ts",import.meta.url),"utf8")
 assert.match(host,/approval_policy=/);assert.match(host,/--ephemeral/)
 assert.doesNotMatch(host,/threads\.send|ask_user|user_input/)
})
test("Hourly reports and significant events are local, no model needed, retain only latest hundred",()=>{
 const s=init();act(s,"add",{text:"later"})
 s.tasks[0].created-=3600001
 bulletin(s);bulletin(s)
 assert.equal(s.bulletins.length,1);assert.equal(s.spent,0)
 for(let i=0;i<111;i++)bulletin(s,true)
 assert.equal(s.bulletins.length,100)
})
test("Stopping a split task cancels its waiting parts and active agent",()=>{
 const s=init()
 act(s,"add",{text:"Root"})
 call(s,next(s)[0],plan("01",{action:"split",subtasks:["A","B"].map(title=>({title,note:"",quality:"auto"}))}))
 call(s,next(s)[0],plan("02",{action:"delegate",agents:[agent(false)]}))
 const work=next(s)[0]
 act(s,"stop",{target:"01"})
 assert.equal(work.status,"cancelled")
 assert.ok(s.tasks.every(t=>t.status==="stopped"))
 call(s,work,result());assert.equal(workNeeded(s),false)
})
test("Aging schedules one memory steward on incoming work, and conflicting records are withheld",()=>{
 const s=init();act(s,"remember",{text:"past",subject:"age"})
 s.memory[0].at-=31*86400000
 act(s,"add",{text:"new work"})
 act(s,"remember",{text:"today",subject:"age"})
 assert.equal(s.tasks.filter(t=>t.maintenance).length,1)
 assert.equal(knowledge(s,{task:"01"},[],[]).length,0)
 const p=next(s)[0];assert.throws(()=>call(s,p,plan("02")),/reader/)
})
test("A repeated objection does not require an infinite sequence of critics",()=>{
 const s=init();act(s,"add",{text:"conflict"})
 call(s,next(s)[0],plan("01",{action:"delegate",agents:[agent(false),agent(true)]}))
 const [a,b]=next(s);call(s,a,result());call(s,b,result({objection:"abstract differs"}))
 call(s,next(s)[0],plan("01",{action:"delegate",agents:[agent(true,"compare full text independently")]}))
 call(s,next(s)[0],result({objection:"same mismatch"}))
 call(s,next(s)[0],plan("01",{resolution:"Full text table confirmed by second critic"}))
 assert.equal(workNeeded(s),false)
})
test("Two page numbers on one document cannot masquerade as two sources",()=>{
 const j={status:"success",answer:result(),audit:["ok browse https://arxiv.org/html/paper#page=4"]}
 const c={...j,independent:true,audit:["ok browse https://arxiv.org/html/paper#page=7"]}
 assert.throws(()=>review({quality:"science"},[j,c],"https://arxiv.org/html/paper"),/источника/)
})
test("A normal agent cannot ask the owner or change project authority even with a hostile output",()=>{
 const s=init();act(s,"add",{text:"test"});call(s,next(s)[0],plan("01",{action:"delegate",agents:[agent(false)]}))
 const j=next(s)[0]
 for(const status of ["ask","workspace","enable","grant","delegate","accept"]){
   assert.throws(()=>call(s,j,{...result(),status,options:["Yes"],to:"user"}))
 }
 call(s,j,{...result(),status:"request",options:["Yes"],to:"user",permissions:{web:true}})
 assert.equal(s.tasks[0].status,"work")
 assert.equal(s.rules.length,0);assert.equal(s.tasks[0].handoff,undefined)
 assert.ok(next(s)[0].owner)
})
test("Project methods are versioned and delivered to workers, BB backup is flagged and excluded after reconnect",()=>{
 const s=init()
 const m=record(s,{...note("validation","use primary"),kind:"method"},"№ 01")
 m.bbId="bb-method"
 const b=record(s,{...note("validation","check dates",["bb-method"]),kind:"method"},"№ 02")
 const old={id:"bb-method",name:"rule",text:"use primary",source:"BB Memory",at:100,version:1}
 const ext={...old,id:"other",text:"manual"}
 assert.equal(availableMemory(s,null,[old,ext]).length,1)
 assert.match(availableMemory(s,null,[old,ext])[0].source,/копия/)
 assert.equal(availableMemory(s,[],[old,ext]).length,0)
 const worker={task:"03",owner:false}
 const prompt=packet(s,worker,[],workerInstructions,knowledge(s,worker,[],availableMemory(s,[old])))
 assert.match(prompt,/playbook.*check dates/);assert.doesNotMatch(prompt,/use primary/)
 assert.equal(b.version,2)
})
