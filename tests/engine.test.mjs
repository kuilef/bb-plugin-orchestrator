import test from "node:test"
import assert from "node:assert/strict"
import {fresh,changeState,next,receive,workNeeded,recover,fail,packet,handoff} from "../engine.ts"
import {change} from "../contract.ts"
import {workerInstructions} from "../worker.ts"
import {readFileSync} from "node:fs"

const models=["gpt-6.2-astra","gpt-6.3-astra","gpt-6.2-sol"].map(id=>({id,levels:["low","high","xhigh"]}))
const make=(demo=false)=>({...fresh("board","project","thread","env","host","Test",demo),models})
let seq=0
function doIt(s,action,text="",target="",opt={},shared=[]){
 changeState(s,change.parse({id:String(seq++),action,text,target,...opt}),s.thread,shared)
}
function working(extra={}){
 const s=make();doIt(s,"enable");doIt(s,"add","A","",extra);return s
}
const wrap=o=>({value:JSON.stringify(o),input:1,output:2})
const plan=(action,extra={})=>wrap({action,summary:"reviewed",taskId:"01",options:[],agents:[],files:[],memory:"",ideas:[],...extra})
const job=independent=>({profile:independent?"critic":"reader",independent,role:independent?"check":"work",model:models[2].id,effort:"low",task:"count"})
const report=wrap({status:"result",summary:"secret draft",limits:"",files:[],checks:["verified"]})
const csv={format:"csv",name:"records.csv",content:"id,num\nA,1"}
test("The installed worker rules match the source template",()=>{
 assert.equal(workerInstructions.trim(),readFileSync(new URL("../templates/worker/AGENTS.md",import.meta.url),"utf8").replaceAll("\r\n","\n").trim())
})
test("Off by default, idempotent inbox, coordinator selects latest Astra",()=>{
 const s=make()
 doIt(s,"add","A","",{id:"same"});doIt(s,"add","A","",{id:"same"})
 assert.equal(s.tasks.length,1);assert.equal(workNeeded(s),false)
 doIt(s,"enable");const [j]=next(s);assert.equal(j.model,"gpt-6.3-astra")
 doIt(s,"add","B");assert.equal(next(s).length,0)
 assert.equal(s.calls[0].status,"running")
 doIt(s,"pause");receive(s,j.id,plan("accept"));assert.equal(next(s).length,0)
 doIt(s,"resume");assert.equal(next(s).length,1)
})
test("A blind reviewer gets neither prior answer nor other projects, only Astra accepts",()=>{
 const s=working()
 receive(s,next(s)[0].id,plan("delegate",{agents:[job(false),job(true)]}))
 const agreed=wrap({...JSON.parse(report.value),files:[csv]})
 const [a,b]=next(s);receive(s,a.id,agreed)
 const input=packet(s,b,[{text:"SECRET"}],workerInstructions)
 assert.doesNotMatch(input,/secret draft|SECRET/);assert.equal(next(s).length,0)
 receive(s,b.id,agreed);assert.equal(s.tasks[0].status,"work")
 const review=next(s)[0];assert.match(packet(s,review,[],""),/secret draft/)
 receive(s,review.id,plan("accept",{summary:"secret draft",files:[csv],memory:"secret draft",ideas:["next"]}))
 receive(s,review.id,plan("blocked"));assert.equal(s.tasks[0].status,"done")
 assert.deepEqual(s.tasks[0].files,[csv]);assert.equal(s.memory.length,1)
 assert.equal(s.ideas.length,1);assert.equal(workNeeded(s),false)
 doIt(s,"promote","",s.ideas[0].id);assert.equal(s.tasks.length,2)
})
test("Stop cancels both pending jobs and late output cannot reopen the task",()=>{
 const s=working()
 receive(s,next(s)[0].id,plan("delegate",{agents:[job(false),job(true)]}))
 const [a,b]=next(s);doIt(s,"stop","","01")
 receive(s,a.id,report);fail(s,b.id,"late")
 assert.ok([a,b].every(c=>c.status==="cancelled"));assert.equal(workNeeded(s),false)
})
test("Recovery never reuses an interrupted attempt ID or discounts its spend",()=>{
 const s=working(), first=next(s)[0];const boot=JSON.parse(JSON.stringify(s));recover(boot)
 const retry=next(boot)[0];assert.notEqual(first.id,retry.id);assert.equal(boot.spent,2)
 receive(boot,first.id,plan("accept"));assert.equal(boot.tasks[0].status,"backlog")
 receive(boot,retry.id,plan("accept"));assert.equal(boot.tasks[0].status,"done")
})
test("Open question permits unrelated work, answer reaches the planner",()=>{
 const s=working();doIt(s,"add","B")
 receive(s,next(s)[0].id,plan("ask",{options:["First","Second"]}))
 assert.throws(()=>doIt(s,"retry","","01"))
 const [j]=next(s);assert.doesNotMatch(packet(s,j,[],""),/"title":"A"/)
 receive(s,j.id,plan("accept",{taskId:"02"}));doIt(s,"answer","First","01")
 assert.match(packet(s,next(s)[0],[],""),/First/)
})
test("Required artifact format, safe names, dependencies, failure and retry",()=>{
 const s=working({requires:"csv"});doIt(s,"add","B","",{after:"01"})
 const [j]=next(s)
 assert.doesNotMatch(packet(s,j,[],""),/"title":"B"/)
 assert.throws(()=>receive(s,j.id,plan("accept",{taskId:"02"})))
 assert.throws(()=>receive(s,j.id,plan("accept",{files:[{...csv,name:"../bad.csv"}]})))
 assert.throws(()=>receive(s,j.id,plan("accept")),/CSV/)
 fail(s,j.id,"missing");assert.equal(next(s).length,0)
 doIt(s,"retry","","01");receive(s,next(s)[0].id,plan("accept",{files:[csv]}))
 assert.match(packet(s,next(s)[0],[],""),/records.csv/)
})
test("Only explicit shared notes cross scope. Auto continuation is optional",()=>{
 const s=working(),shared=[]
 doIt(s,"remember","private","",{},shared);doIt(s,"share","method","",{},shared)
 const other=working();const prompt=packet(other,next(other)[0],shared,"")
 assert.match(prompt,/method/);assert.doesNotMatch(prompt,/private/)
 doIt(s,"auto");receive(s,next(s)[0].id,plan("accept",{ideas:["next","next"]}))
 assert.equal(s.tasks.length,2);assert.equal(s.tasks[1].origin,"Astra")
})
test("No unsupported model, blank worker or incomplete demo acceptance",()=>{
 const s=make(true);doIt(s,"demo");const [j]=next(s)
 assert.throws(()=>receive(s,j.id,plan("delegate",{agents:[{...job(false),model:"paid-api"}]})))
 assert.throws(()=>receive(s,j.id,plan("accept",{files:[csv]})))
 assert.throws(()=>doIt(s,"demoNext"));assert.throws(()=>doIt(s,"bridge"));assert.throws(()=>doIt(s,"add","unauthorized"))
 assert.throws(()=>doIt(s,"demo"));assert.equal(s.tasks.length,1)
})
test("Demo budget persists even under repeated restart; real queues have no such cap",()=>{
 const s=make(true);doIt(s,"demo")
 for(let i=0;i<8;i++){assert.equal(next(s).length,1);recover(s)}
 assert.equal(next(s).length,0);assert.equal(s.spent,8)
 const n=working();n.spent=999;assert.equal(next(n).length,1)
})
test("Scope, switch, assignment ID and single-use claim guard BB handoff",()=>{
 const s=working();const j=next(s)[0]
 assert.throws(()=>receive(s,j.id,plan("workspace")))
 doIt(s,"bridge");receive(s,j.id,plan("workspace"))
 const h=s.tasks[0].handoff;h.stage="sent"
 assert.throws(()=>handoff(s,"claim","01","wrong",""))
 handoff(s,"claim","01",h.key,"")
 assert.throws(()=>handoff(s,"claim","01",h.key,""))
 handoff(s,"deliver","01",h.key,"outcome")
 assert.match(packet(s,next(s)[0],[],""),/outcome/)
 assert.throws(()=>handoff(s,"deliver","01",h.key,"repeat"))
})
