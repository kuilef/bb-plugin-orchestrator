import {test} from "node:test"
import assert from "node:assert/strict"
import {randomUUID,createHash} from "node:crypto"
import {change} from "../contract.ts"
import {fresh,next,changeState,receive,workNeeded,retryFailure,packet,fail} from "../engine.ts"
import {graph,choices,signals,scorecard,routing} from "../insights.ts"
import {knowledge} from "../policy.ts"
import {terminalFailure} from "../pulse.ts"
function board(){
 const s=fresh("board","project","main","env","host","MICA")
 s.mode="on";s.models=[{id:"gpt-6-astra",levels:["high"]}]
 return s
}
const act=(s,action,text="",target="",other={})=>changeState(s,change.parse({id:randomUUID(),action,target,text,...other}),"main",[])
const add=(s,text,quality="auto",after)=>act(s,"add",text,"",{quality,after})
const agent=(profile,independent=false)=>({task:"check",role:profile,model:"gpt-6-astra",effort:"high",profile,independent})
const reply=(s,j,p,audit=[])=>receive(s,j.id,{value:JSON.stringify(p),input:2,output:1,audit})
const plan=(s,action,extra={},j=next(s)[0])=>reply(s,j,{action,taskId:"01",summary:"Count",files:[],memory:"",ideas:[],options:[],agents:[],...extra})
const report=(s,j,audit=[],extra={})=>reply(s,j,{status:"result",summary:"12",checks:["tested"],files:[],limits:"",...extra},audit)
const csv=n=>[{name:"count.csv",format:"csv",content:"count\n"+n}]
const calc=["ok python exit=0"]
const src="https://example.org/data"
const view=["ok browse "+src]
function pair(kind){
 const s=board();add(s,"Calculate",kind)
 plan(s,"delegate",{agents:[agent(kind==="analysis"?"analyst":"researcher"),agent("critic",true)]})
 for(const j of next(s))report(s,j,kind==="analysis"?calc:j.independent?view:["ok browse https://example.org/source"],{files:csv(12)})
 return s
}
test("Seal · altered CSV (12 to 21) rejected for calculations and research",()=>{
 for(const k of ["analysis","research"]){
   const s=pair(k)
   assert.throws(()=>plan(s,"accept",{summary:"21 "+src,files:csv(21),claims:k==="research"?[{text:"21",sources:[src]}]:[]}),/verify/)
   assert.equal(s.tasks[0].status,"work")
 }
})
test("Seal · independent exact agreement on file and summary needs no extra round",()=>{
 const s=pair("analysis");plan(s,"accept",{summary:"12",files:csv(12)})
 assert.equal(s.spent,4)
 assert.equal(s.tasks[0].proof.mode,"matched")
 assert.equal(s.tasks[0].proof.files[0].sha256,createHash("sha256").update(csv(12)[0].content).digest("hex"))
})
test("Seal · verify, retrieve, then one byte changed or stale version refused; commit exact stored version after restart",()=>{
 let s=pair("analysis")
 const draft={summary:"Total 12",files:csv(12)}
 plan(s,"verify",draft)
 const j=next(s)[0],hash=j.checkId
 const items=knowledge(s,j,[],[])
 assert.match(JSON.parse(items.find(e=>e.id==="proof-"+hash).text).payload.summary,/12/)
 report(s,j,[...calc,"ok memory_get proof-"+hash],{checks:["APPROVE "+hash]})
 s=JSON.parse(JSON.stringify(s))
 const owner=next(s)[0]
 for(const mutation of [{files:csv(21)},{summary:"Total 21"},{memory:"21"}])
   assert.throws(()=>plan(s,"accept",{...draft,...mutation},owner),/изменились/)
 s.guide="updated";assert.throws(()=>plan(s,"accept",{summary:"@"+hash},owner),/изменились/);delete s.guide
 plan(s,"accept",{summary:"@"+hash},owner)
 assert.equal(s.tasks[0].proof.verifier,j.id)
 assert.equal(s.tasks[0].result,"Total 12")
 assert.deepEqual(s.tasks[0].files,csv(12))
})
test("Seal · verbal approval, wrong hash or missing tool events do not count",()=>{
 for(const [read,approve,execute] of [[false,true,true],[true,false,true],[true,true,false]]){
   const s=pair("analysis")
   plan(s,"verify",{summary:"12",files:csv(12)})
   const j=next(s)[0]
   report(s,j,[...(read?["ok memory_get proof-"+j.checkId]:[]),...(execute?calc:[])],{checks:["APPROVE "+(approve?j.checkId:"stale")]})
   assert.throws(()=>plan(s,"accept",{summary:"@"+j.checkId}),/подтверждения|выполнения/)
 }
})
test("Seal · research claims require visited URL, numbers and third-party source check",()=>{
 const s=pair("research"),r=next(s)[0]
 const base={summary:"12 "+src,files:csv(12)}
 assert.throws(()=>plan(s,"verify",base,r),/claims/)
 assert.throws(()=>plan(s,"verify",{...base,claims:[{text:"12",sources:["https://example.org/invented"]}]},r),/реально/)
 assert.throws(()=>plan(s,"verify",{...base,claims:[{text:"21",sources:[src]}]},r),/численные/)
 plan(s,"verify",{...base,claims:[{text:"12",sources:[src]}]},r)
 const j=next(s)[0]
 report(s,j,["ok memory_get proof-"+j.checkId,...view],{checks:["APPROVE "+j.checkId]})
 plan(s,"accept",{summary:"@"+j.checkId})
 assert.equal(s.tasks[0].proof.mode,"reviewed")
 assert.deepEqual(s.tasks[0].proof.claims[0].sources,[src])
})
test("Chains · unique transitive impact, planner priority, a separate ready task and no loop on bad data",()=>{
 const s=board();add(s,"Other");add(s,"Choose");add(s,"A","auto","02");add(s,"B","auto","03");add(s,"C","auto","02")
 assert.equal(graph(s).ready[0].id,"02")
 plan(s,"ask",{taskId:"02",summary:"Period?",options:["Year","Week"]})
 assert.deepEqual(graph(s).behind("02"),["03","05","04"])
 assert.match(s.bulletins.at(-1).note,/зависят 3/)
 const brief=JSON.parse(packet(s,next(s)[0],[],"").split("\n").at(-1))
 assert.equal(brief.pending[0].waiting,3)
 assert.deepEqual(brief.backlog.map(t=>t.id),["01"])
 s.tasks[1].dependencies=["04"];s.tasks[3].dependencies=["05"]
 assert.equal(graph(s).behind("02").length,3)
})
test("Decisions · versioned answers, invalidated output, revision, no stale buttons or double answer",()=>{
 const s=board();add(s,"X");add(s,"Y","auto","01")
 plan(s,"ask",{summary:"Period?",options:["Year","Week"]})
 const c=choices(s)[0]
 assert.throws(()=>act(s,"answer","Week","01",{note:"old"}),/изменился/)
 act(s,"answer","Year","01",{note:c.id})
 assert.throws(()=>act(s,"answer","Week","01"))
 assert.match(s.memory[0].text,/Year/)
 assert.throws(()=>act(s,"removeRule","",c.noteId),/Решения/)
 plan(s,"accept");plan(s,"accept",{taskId:"02"})
 act(s,"reconsider","Week",c.id)
 assert.equal(s.decisions[0].state,"revised")
 assert.equal(s.decisions[1].answer,"Week")
 assert.equal(s.archived[0].version,1)
 assert.ok(s.tasks.every(t=>t.outdated))
 act(s,"reopen","Recount","01")
 assert.equal(s.tasks[0].past.length,1)
 assert.equal(graph(s).ready.length,1)
 assert.ok(!knowledge(s,{owner:true},[],[]).some(x=>x.id==="task-02"))
})
test("Decisions · legacy question withdrawal requires reason, never implies consent",()=>{
 const s=board();add(s,"One")
 plan(s,"ask",{options:["A"]});delete s.decisions
 assert.equal(choices(s)[0].id,"legacy-01")
 assert.throws(()=>act(s,"withdraw","","01"))
 act(s,"withdraw","No longer needed","01")
 assert.equal(s.tasks[0].status,"blocked")
 assert.equal(s.decisions[0].state,"withdrawn")
 assert.equal(s.memory.length,0);assert.equal(workNeeded(s),false)
})
test("Doctor · structured failure only, never a text seen in a tool",()=>{
 const line=(code,type="turn.failed")=>JSON.stringify({type,error:{code}})
 assert.equal(terminalFailure(line("server_error")),"transient")
 assert.equal(terminalFailure(line("context_length_exceeded")),"context")
 assert.equal(terminalFailure(line("insufficient_quota")),"quota")
 for(const invalid of [line("server_error","item.completed"),line("server_error")+"\n{}",line("bad"),"timeout","503"])assert.equal(terminalFailure(invalid),undefined)
})
test("Doctor · silence warns, does not reissue, pulse clears warning, retry delayed, bounded, new id",()=>{
 const s=board();add(s,"Plan")
 const j=next(s)[0]
 assert.ok(signals(s,j.start+301000)[0].warn)
 assert.equal(next(s).length,0)
 j.pulse=j.start+300000
 assert.equal(signals(s,j.start+301000)[0].warn,false)
 assert.ok(retryFailure(s,j.id,"transient"))
 assert.equal(next(s).length,0)
 s.deferred.at=Date.now()-1
 const retry=next(s)[0];assert.notEqual(j.id,retry.id)
 assert.equal(retryFailure(s,retry.id,"transient"),false);assert.equal(s.spent,2)
})
test("Doctor · quota budget covers retry and acceptance, blocked at deadline",()=>{
 const s=board();add(s,"A")
 plan(s,"delegate",{agents:[agent("analyst")]});const j=next(s)[0]
 s.bounds={calls:3}
 assert.equal(retryFailure(s,j.id,"context"),false)
 s.bounds={calls:6,until:Date.now()+2000}
 assert.equal(retryFailure(s,j.id,"transient"),false)
})
test("Doctor · work around deferred retry then restore same role on a new attempt",()=>{
 const s=board();add(s,"A");add(s,"B")
 plan(s,"delegate",{agents:[agent("analyst")]})
 const j=next(s)[0];retryFailure(s,j.id,"context")
 assert.deepEqual(graph(s).ready.map(t=>t.id),["02"])
 plan(s,"accept",{taskId:"02"})
 assert.equal(workNeeded(s),false)
 s.tasks[0].retryAt=Date.now()-1
 const again=next(s)[0];assert.equal(again.compact,true);assert.equal(again.retryOf,j.id)
 report(s,again);plan(s,"accept");assert.equal(workNeeded(s),false)
})
test("Common cause · one reader across three failures, no implicit replay of the affected tasks",()=>{
 const s=board()
 for(const k of ["A","B","C"])add(s,k)
 for(const id of ["01","02","03"])plan(s,"blocked",{taskId:id,summary:"Нет доступа к общему справочнику"})
 const issues=s.tasks.filter(t=>t.incident)
 assert.equal(issues.length,1);assert.equal(issues[0].incident.tasks.length,3)
 const owner=next(s)[0]
 assert.throws(()=>plan(s,"delegate",{taskId:"04",agents:[agent("reader"),agent("reader")]},owner),/один reader/)
 plan(s,"delegate",{taskId:"04",agents:[agent("reader")]},owner)
 report(s,next(s)[0])
 plan(s,"accept",{taskId:"04",summary:"Correct the reference"})
 assert.equal(s.tasks.filter(t=>t.status==="blocked").length,3)
 assert.equal(workNeeded(s),false)
})
test("Performance · compare similar jobs only, 10 completed tasks, not raw attempts",()=>{
 const s=board()
 for(let i=1;i<=10;i++){
  add(s,"Mock "+i);const taskId=s.tasks.at(-1).id
  plan(s,"delegate",{taskId,agents:[agent("reader")]})
  report(s,next(s)[0]);plan(s,"accept",{taskId})
  if(i<10)assert.equal(routing(s).length,0)
 }
 assert.equal(routing(s).length,1);assert.equal(routing(s)[0].input,20)
 const before=scorecard(s).find(x=>x.role==="reader")
 assert.equal(before.done,10);assert.equal(before.first,10)
 act(s,"reopen","Correction","10")
 assert.equal(routing(s).length,0)
 assert.equal(scorecard(s).find(x=>x.role==="reader").reopens,1)
})
test("Mixed manuscript · one URL viewed on the wrong page is not evidence",()=>{
 const s=pair("research")
 assert.throws(()=>plan(s,"verify",{summary:"12 "+src,claims:[{text:"12",sources:[src+"#page=99"]}]}),/реально/)
})
test("Decisions · an obsolete finding no longer enters the next agent's memory",()=>{
 const s=board()
 add(s,"A");plan(s,"ask",{summary:"Year?",options:["One"]})
 act(s,"answer","One","01");plan(s,"accept",{summary:"Old result"})
 act(s,"reconsider","Two",s.decisions[0].id)
 const list=knowledge(s,{owner:true},[],[])
 assert.ok(!list.some(k=>k.text==="Old result"))
 assert.ok(list.some(k=>k.text.includes("Two")))
})
test("No privilege escalation or infinite retries after unknown outcome and stop",()=>{
 const s=board()
 add(s,"X")
 const first=next(s)[0]
 fail(s,first.id,"Исход попытки не подтверждён")
 assert.equal(next(s).length,0)
 assert.equal(retryFailure(s,first.id,"transient"),false)
 assert.equal(s.spent,1)
})
test("One dispatch for an incident, no cluster of unlike failures",()=>{
 const s=board()
 add(s,"A");add(s,"B");add(s,"C")
 for(const id of ["01","02","03"])plan(s,"blocked",{taskId:id,summary:id==="02"?"File not found":"Нет доступа · задача № "+id})
 assert.equal(s.tasks.length,4)
 assert.deepEqual(s.tasks[3].incident.tasks,["01","03"])
 const o=next(s)[0];plan(s,"delegate",{taskId:"04",agents:[agent("reader")]},o)
 const j=next(s)[0]
 assert.match(packet(s,j,[],""),/задача № 03/)
 report(s,j)
 assert.throws(()=>plan(s,"delegate",{taskId:"04",agents:[agent("reader")]}),/один reader/)
})
test("Scorecard · do not count a human preference as a correction",()=>{
 const s=board()
 add(s,"Pick")
 plan(s,"ask",{options:["ok"]});act(s,"answer","ok","01")
 plan(s,"accept")
 assert.equal(scorecard(s)[0].questions,1)
 assert.equal(scorecard(s)[0].first,1)
})
