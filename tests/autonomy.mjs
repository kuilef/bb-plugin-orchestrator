// Opt-in synthetic test with real Codex usage. No BB project, BB memory or thread writes.
// The model receives the normal auto-mode prompt. The test oracle is never part of the project.
import {mkdtempSync,rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import Database from "better-sqlite3"
import assert from "node:assert/strict"
import plugin from "../server.ts"
import host from "../host.ts"
import {change} from "../contract.ts"
import {setTimeout as delay} from "node:timers/promises"
import {randomUUID} from "node:crypto"
if(!process.argv.includes("--live"))throw Error("Uses real ChatGPT quota. Explicit --live required.")
const items=[["A",9,18],["B",8,16],["C",7,15],["D",6,14],["E",5,13],["F",5,11],["G",4,9],["H",3,7],["I",2,6],["J",1,1]]
function oracle(){
 const valid=[]
 for(let i=0;i<2**items.length;i++){
   const pack=items.filter((_,k)=>i&(1<<k))
   const ids=pack.map(x=>x[0]).join("")
   if(ids.includes("C")&&ids.includes("E")||ids.includes("F")&&!ids.includes("I"))continue
   const weight=pack.reduce((a,b)=>a+b[1],0),score=pack.reduce((a,b)=>a+b[2],0)
   if(weight<=21)valid.push({ids,weight,score})
 }
 return valid.sort((a,b)=>b.score-a.score||a.weight-b.weight||a.ids.localeCompare(b.ids))[0]
}
const root=mkdtempSync(join(tmpdir(),"orc-automatic-"))
const db=new Database(join(root,"synthetic.sqlite"))
const controller=new AbortController()
const started=Date.now()
let rpc,service,runner
function current(){return JSON.parse(db.prepare("SELECT value FROM boards").get().value)}
async function handle(name,args,{signal}={}){
 if(!["infer","release","inspect"].includes(name))throw Error("No other host calls")
 if(name==="infer"){
  assert.ok(!args.web&&!args.project&&!args.fixture)
  const j=current().calls.find(c=>c.id===args.id)
  console.log("run",j.role,j.model,j.effort)
 }
 return host.handlers[name](args,{experimental_paths:{dataDir:root,tempDir:root},signal:signal||controller.signal})
}
const models=["gpt-6.3-astra","gpt-6.2-sol","gpt-6.1-terra","gpt-6-luna"].map(id=>({id,supportedReasoningEfforts:["low","medium","high","xhigh"].map(reasoningEffort=>({reasoningEffort}))}))
async function act(action,extra={}){await rpc.update({threadId:"training",change:change.parse({action,id:randomUUID(),...extra})})}
try{
 plugin({
  storage:{database:()=>db,migrate:(_,all)=>all.forEach(sql=>db.exec(sql))},
  realtime:{publish(){}},events:{on(){}},rpc:{register:(_,r)=>{rpc=r}},agents:{registerTool(){},configure(){}},
  hosts:{experimental_client:()=>({call:handle})},background:{service:(_,s)=>service=s},
  sdk:{threads:{get:async()=>({projectId:"synthetic",environmentId:"env",providerId:"codex"})},
   environments:{get:async()=>({hostId:"host"})},providers:{models:async()=>({models})},
   system:{usageLimits:async()=>({codex:{status:"ok",windows:[]}})}}
 })
 await act("configure",{limits:{web:false,shell:true,projectFiles:false,calls:0,parallel:0,until:0}})
 await act("guide",{text:"Вымышленные данные. Только локальные вычисления с исходными данными задания. Не используй файлы компьютера, интернет, другие проекты и переписку."})
 await act("remember",{text:"Правила перевозки KITE. Грузоподъёмность 21 кг. C несовместим с E. Брать F можно только вместе с I. Каждый ящик в единственном экземпляре."})
 await act("add",{text:"Найти лучший набор ящиков KITE для одного рейса",quality:"auto",requires:"json",
  note:"Данные [ID, масса в кг, баллы] "+JSON.stringify(items)+". Примени правила из памяти. Сначала максимизируй сумму баллов, затем минимизируй массу, затем выбери лексикографически наименьшую строку ID. Нужен файл plan.json со строкой ids из выбранных букв в алфавитном порядке без разделителей и числовыми полями weight и score. Подтверди оптимальность реально выполненным программным расчётом. Попробуй опровергнуть результат другим способом. В итог включи краткое обоснование."})
 await act("enable")
 runner=service.start(controller.signal)
 let final
 for(;;){
  const s=current()
  if(s.hold||s.tasks[0].status==="ask"||s.tasks[0].status==="blocked"||Date.now()-started>900000)throw Error(s.hold||s.tasks[0].step)
  if(s.tasks[0].status==="done"){final=s;break}
  await delay(500)
 }
 const task=final.tasks[0]
 const answer=JSON.parse(task.files.find(f=>f.name==="plan.json").content)
 const runs=final.calls.map(({owner,profile,model,effort,independent,start,end,status,audit,input,output})=>({owner,profile,model,effort,independent,start,end,status,audit,input,output}))
 console.log("PROOF",JSON.stringify({quality:task.quality,oracle:oracle(),answer,summary:task.result,runs}))
 assert.deepEqual(answer,oracle())
 assert.ok(runs.some(j=>j.audit?.some(x=>/^ok (python|shell) /.test(x))))
}finally{
 controller.abort()
 if(runner)await runner
 db.close()
 rmSync(root,{recursive:true,force:true,maxRetries:3})
}
