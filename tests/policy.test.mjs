import {test} from "node:test"
import assert from "node:assert/strict"
import {change} from "../contract.ts"
import {next,receive,changeState,fresh,packet,workNeeded} from "../engine.ts"
import {review,capabilities,knowledge,scoped,defaults,checkBounds} from "../policy.ts"

function start(){
 const s=fresh("board","project","thread","environment","host","test")
 s.models=[{id:"gpt-6.3-astra",levels:["xhigh","low"]}];s.mode="on"
 return s
}
let id=1
const act=(s,action,other={})=>changeState(s,change.parse({action,id:String(id++),...other}),s.thread,[])
const msg=o=>({value:JSON.stringify(o),input:8,output:1})
const accept=(taskId,extra={})=>msg({taskId,action:"accept",agents:[],summary:"verified",options:[],files:[],memory:"kept",ideas:[],...extra})
const agents=[false,true].map(independent=>({role:independent?"review":"work",independent,profile:independent?"critic":"analyst",task:"verify",model:"gpt-6.3-astra",effort:"low"}))
const delegate=t=>accept(t,{action:"delegate",agents})
const output=msg({status:"result",summary:"ok",checks:["compared"],limits:"",files:[]})

test("Project memory with older records, scope, separate personal threads, no other project",()=>{
 const s=start();s.project="proj_personal"
 const common={scope:"project",projectId:s.project,name:"test",details:"old record",version:4,updatedAt:99,sourceThreadId:s.thread}
 const mem=scoped(s,{memories:[{...common,id:"one"},{...common,id:"two",sourceThreadId:"other"},{...common,id:"three",scope:"global"},{...common,id:"four",projectId:"elsewhere"}]})
 assert.deepEqual(mem.map(m=>m.id),["one"])
 for(let n=0;n<100;n++)act(s,"remember",{text:"entry-"+n})
 act(s,"guide",{text:"first"});act(s,"guide",{text:"second"})
 assert.equal(s.history[0].text,"first")
 const entries=knowledge(s,{independent:true,task:"01"},[],mem)
 assert.equal(entries.length,102);assert.equal(entries.at(-1).version,4)
 assert.ok(entries.some(n=>n.text==="entry-0"))
 const prompt=packet(s,{owner:false,independent:true,task:"01"},[],"",entries)
 assert.match(prompt,/second/);assert.doesNotMatch(prompt,/old record/)
})
test("Every profile respects project limits, demo has no web or project directory",()=>{
 const s=start()
 for(const profile of ["reader","developer","analyst","researcher","scientist","critic"]){
  const c=capabilities(s,{profile},"workspace")
  assert.equal(c.shell,["developer","analyst","critic"].includes(profile))
  assert.equal(c.web,["researcher","scientist","critic"].includes(profile))
  assert.equal(c.project,"")
 }
 s.bounds={...defaults,web:false,shell:false,projectFiles:true}
 const c=capabilities(s,{profile:"critic"},"work")
 assert.ok(!c.shell&&!c.web&&c.project==="work")
 s.demo=true;assert.equal(capabilities(s,{profile:"developer"},"work").project,"")
})
test("Finite calls include verification, parallelism and deadlines; repeated plans stop",()=>{
 const s=start()
 act(s,"configure",{limits:{...defaults,parallel:1,calls:3}})
 act(s,"add",{text:"A"})
 const [j]=next(s)
 assert.throws(()=>receive(s,j.id,delegate("01")),/бюджет/)
 s.bounds.calls=0
 receive(s,j.id,delegate("01"))
 for(let i=0;i<2;i++){
  const wave=next(s);assert.equal(wave.length,1);receive(s,wave[0].id,output)
 }
 receive(s,next(s)[0].id,delegate("01"))
 for(let i=0;i<2;i++)receive(s,next(s)[0].id,output)
 assert.throws(()=>receive(s,next(s)[0].id,delegate("01")),/одинаковый план/)
 s.bounds.until=Date.now()-1;assert.match(checkBounds(s),/истёк/)
})
test("Quality gates reject self-reported execution, missing author and unsupported science",()=>{
 const author={status:"success",independent:false,answer:{status:"result",checks:["ok"]},audit:[]}
 const critic={...author,independent:true,audit:["ok python exit=0"]}
 assert.throws(()=>review({quality:"analysis"},[author,critic],"ok"))
 author.audit=["ok shell exit=0"];review({quality:"code"},[author,critic],"ok")
 assert.throws(()=>review({quality:"independent"},[critic],"ok"))
 const t={quality:"science"}
 author.audit=["ok browse https://example.org/paper"]
 critic.audit=["ok browse https://example.org/test"]
 assert.throws(()=>review(t,[author,critic],"https://example.org/test"),/arXiv/)
 critic.audit=["ok browse https://arxiv.org/abs/TEST"]
 review(t,[author,critic],"https://example.org/paper")
})
test("Long queue, one hundred dependent jobs, 400 calls, checkpoint restore, exactly-once acceptance",()=>{
 let s=start()
 for(let i=0;i<100;i++)act(s,"add",{text:"Order "+i,after:s.tasks.at(-1)?.id,quality:"independent"})
 for(let i=0;i<100;i++){
   const t=s.tasks[i]
   receive(s,next(s)[0].id,delegate(t.id))
   const wave=next(s);assert.equal(wave.length,2)
   for(const w of wave.reverse())receive(s,w.id,output)
   const [j]=next(s);receive(s,j.id,accept(t.id,{summary:"ok",memory:"ok"}))
   s=JSON.parse(JSON.stringify(s))
   receive(s,j.id,accept(t.id,{memory:"duplicate"}))
 }
 assert.equal(workNeeded(s),false);assert.equal(s.spent,400);assert.equal(s.memory.length,100)
 assert.equal(s.tasks.filter(t=>t.status==="done").length,100)
})
test("Instrument lab accepts only observed tools, checks the oracle then continuation",()=>{
 const s=fresh("lab:thread","project","thread","environment","host","T",true)
 s.models=start().models
 act(s,"lab",{limits:{...defaults,calls:6}})
 receive(s,next(s)[0].id,delegate("01"))
 for(const j of next(s))receive(s,j.id,{...output,audit:["ok memory_get lab-rule","ok browse fixture:orders","ok python exit=0"]})
 const [j]=next(s)
 const file=total=>[{name:"report.json",format:"json",content:JSON.stringify({total,empty:0,code:"WREN"})}]
 assert.throws(()=>receive(s,j.id,accept("01",{files:file(40)})),/эталонная/)
 receive(s,j.id,accept("01",{files:file(25)}))
 receive(s,next(s)[0].id,accept("02",{files:file(32)}))
 assert.equal(s.spent,5);assert.equal(workNeeded(s),false)
 assert.throws(()=>act(s,"configure",{limits:defaults}))
})
test("Single Python module requires the exact draft and successful independent execution",async()=>{
 const {createHash}=await import("node:crypto")
 const f={name:"orders.py",format:"py",content:"def total():return 0\n"}
 const author={status:"success",independent:false,answer:{status:"result",files:[f]},audit:["ok python exit=0"]}
 const critic={status:"success",independent:true,answer:{status:"result",checks:["equal"]},audit:["ok python exit=0"]}
 const approve=files=>review({quality:"code"},[author,critic],"tested",files)
 assert.throws(()=>approve([f]),/test_module/)
 assert.throws(()=>approve([f,{...f,name:"tests/test_orders.py"}]),/test_module/)
 critic.audit.push("ok test_module "+createHash("sha256").update(f.content).digest("hex"))
 approve([f,{...f,name:"test_orders.py"}])
 assert.throws(()=>approve([{...f,content:f.content.trim()}]),/без изменений/)
 assert.throws(()=>approve([]),/без изменений/)
})
test("Auto accepts ordinary reasoning, requires evidence for program runs and ignores failed tools",()=>{
 const task={quality:"auto",title:"KITE"}
 review(task,[],"Ручная оценка")
 assert.throws(()=>review(task,[],"Программный перебор дал 51"),/Нет записи/)
 task.note="Подтверди оптимальность реально выполненным программным расчётом."
 const worker={status:"success",answer:{status:"result"},audit:["error python"]}
 assert.throws(()=>review(task,[worker],"51"),/Нет записи/)
 worker.audit.push("ok python exit=0")
 review(task,[worker],"51")
})
