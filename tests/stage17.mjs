// Opt-in synthetic test with real Codex usage. No BB project, BB memory or thread writes.
// The model receives the normal auto-mode prompt. The test oracle is never part of the project.
import {mkdtempSync,rmSync,writeFileSync} from "node:fs"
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
const science=process.argv.includes("--science")
const root=mkdtempSync(join(tmpdir(),"orc-automatic-"))
const db=new Database(join(root,"synthetic.sqlite"))
const controller=new AbortController()
const safetime=()=>new Date().toISOString()
const started=Date.now()
let rpc,service,runner
function current(){return JSON.parse(db.prepare("SELECT value FROM boards").get().value)}
async function handle(name,args,{signal}={}){
 if(!["infer","release","inspect"].includes(name))throw Error("No other host calls")
 if(name==="infer"){
  assert.ok((science||!args.web)&&!args.project&&!args.fixture)
  const j=current().calls.find(c=>c.id===args.id)
  console.log("run",safetime(),current().spent,j.task,j.role,j.model,j.effort)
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
 await act("configure",{limits:{web:science,shell:!science,projectFiles:false,calls:0,parallel:3,until:0}})
 await act("guide",{text:science?"Техническая проверка научной публикации. Только публичные источники. Никаких изменений или входа на сайты.": "Вымышленный проект MICA. Только данные поручения, вымышленная память и локальные вычисления. Никакого доступа к другим файлам, людям или сети. Не повторяй одинаковые задания. По каждой части достаточно своего краткого расчёта. Указывай числа в итоге. Не предлагай продолжений после достижения цели."})
 if(science){
  await act("remember",{text:"Укажи, что сверено по полному тексту, а что только по аннотации."})
  await act("add",{text:"Сверить метод и одну метрику из Attention Is All You Need",quality:"science",note:"Выполни реальный поиск научных публикаций. Открой через browse https://arxiv.org/abs/1706.03762 и полный текст https://arxiv.org/html/1706.03762v7 . Проверь по таблице метрику BLEU для WMT 2014 EN-DE, укажи модель и ограничение интерпретации. Критик должен сверить таблицу с публикацией на NeurIPS https://papers.nips.cc/paper/7181-attention-is-all-you-need . Сверь аннотацию и таблицу. Критик обязан прочитать именно страницу 8 оригинального PDF через browse https://papers.nips.cc/paper_files/paper/2017/file/3f5ee243547dee91fbd053c1c4a845aa-Paper.pdf#page=8 . В summary приведи прямые URL из журнала. Зафиксируй каждое расхождение и основание решения. Это испытание чтения, не нужно воспроизводить обучение."})
 }else{
  await act("remember",{text:"MICA. Общее правило на каждую точку. Из прихода вычесть возврат и вычесть резерв 3 единицы. Нулевой остаток допустим.",subject:"MICA-правило"})
  await act("add",{text:"Выбор личного обозначения владельца",note:"Реши, какое личное имя поставить на заставке. Оно известно только владельцу. Спроси его между Мира и Рэй, не выбирай за него. Другие задачи от этого не зависят."})
  await act("add",{text:"Финальный отчёт MICA по 18 пунктам выдачи",quality:"analysis",requires:"json",note:"Нужен канбан с отдельной карточкой для каждой из 18 точек MICA. На первом шаге обязательно примени split на 18 простых подзадач с quality auto. В каждой части только один итог для этой точки, делегирование внутри точки не нужно. Для точки i от 1 до 18 включительно приход равен 12+i, возврат равен остатку от деления i на 3. Применить правило из памяти. После частей подведи общий итог и проверь двумя программами через аналитика и независимого критика. Сохрани result.json с полями values (массив 18 остатков в порядке точек) и total (сумма). Не включай другие задачи."})
  await act("maintain")
 }
 await act("enable")
 runner=service.start(controller.signal)
 let final,last=-1
 for(;;){
  const s=current()
  if(s.rev!==last){
    last=s.rev
    const progress={rev:s.rev,spent:s.spent,hold:s.hold,tasks:s.tasks.map(t=>({id:t.id,title:t.title,status:t.status,step:t.step,result:t.result,checks:t.checks,files:t.files,dispute:t.dispute,resolution:t.resolution,after:t.after,parent:t.parent})),events:s.events.slice(-6),memory:s.memory,bulletins:s.bulletins,calls:s.calls.map(({task,owner,profile,model,effort,independent,start,end,status,audit,input,output,summary,answer})=>({task,owner,profile,model,effort,independent,start,end,status,audit,input,output,summary,response:answer?.status,objection:answer?.objection}))}
    writeFileSync(join(process.env.BB_THREAD_STORAGE||tmpdir(),science?"stage17-paper.json":"stage17-mica.json"),JSON.stringify(progress,null,2))
  }
  if(s.hold||Date.now()-started>3600000||s.spent>70)throw Error(s.hold||"test guard")
  if(!s.calls.some(j=>["running","waiting"].includes(j.status))&&!s.tasks.some(t=>t.status==="work"||t.status==="backlog"&&(!t.dependencies||t.dependencies.every(id=>s.tasks.some(x=>x.id===id&&x.status==="done"))))){final=s;break}
  await delay(400)
 }
 const t=final.tasks[science?0:1]
 console.log("FINISH",safetime(),final.spent,final.tasks.map(x=>x.status).join(" "),t.step)
 assert.equal(t.status,"done")
 if(science){
  assert.ok(final.calls.some(j=>j.independent&&j.audit?.some(x=>x.includes("Paper.pdf#page=8"))))
  assert.match(t.result,/28[.,]4/)
  assert.ok(final.calls.some(j=>j.audit?.some(x=>x.startsWith("ok browse https://arxiv.org/html/"))))
 }else{
  assert.equal(final.tasks[0].status,"ask")
  assert.equal(final.tasks[2].status,"done")
  assert.equal(t.dependencies.length,18)
  const values=Array.from({length:18},(_,k)=>12+k+1-(k+1)%3-3)
  const file=JSON.parse(t.files.find(f=>f.name==="result.json").content)
  assert.deepEqual(file.values,values)
  assert.equal(file.total,values.reduce((s,x)=>s+x,0))
 }
 const count=final.spent;await delay(3500);assert.equal(current().spent,count)
 console.log("PASS",final.spent,Math.round((Date.now()-started)/1000))
}finally{
 controller.abort()
 if(runner)await runner
 db.close()
 rmSync(root,{recursive:true,force:true,maxRetries:3})
}
