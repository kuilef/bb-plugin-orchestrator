import {createHash} from "node:crypto"
import {z} from "zod"
import type {Call,Task,State,Note} from "./engine.ts"
import type {item,limits,runResult} from "./contract.ts"

export type Entry=z.infer<typeof item>
export type Bounds=z.infer<typeof limits>
export type Report=z.infer<typeof runResult>
export const defaults:Bounds={calls:0,cards:3,parallel:6,until:0,web:true,shell:true,projectFiles:false}
export const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex")
export const memoryName=(s:State,id:string)=>"orc-"+digest(s.key).slice(0,14)+"-"+digest(id).slice(0,22)
const row=z.object({id:z.string(),scope:z.string(),projectId:z.string().nullable(),name:z.string(),details:z.string(),version:z.number(),updatedAt:z.number(),sourceThreadId:z.string().nullable().optional()})
export const directory=z.object({memories:z.array(row)})
export function scoped(s:State,data:z.infer<typeof directory>):Entry[]{
 if(s.demo&&!s.fixtureMemory)return []
 if(s.demo){
  const fixture=data.memories.find(n=>n.id===s.fixtureMemory&&n.scope==="project"&&n.projectId===s.project&&n.sourceThreadId===s.thread&&n.name.startsWith("orc-lab-"))
  if(!fixture)throw Error("Тестовая запись BB Memory недоступна")
  return [{id:"lab-rule",name:"Правило теста",source:"BB Memory · "+fixture.id,at:fixture.updatedAt,version:fixture.version,text:fixture.details}]
 }
 const prefix=memoryName(s,"").slice(0,19)
 return data.memories.filter(m=>m.scope==="project"&&m.projectId===s.project&&
   (s.project!=="proj_personal"||m.name.startsWith(prefix)||m.sourceThreadId===s.thread))
   .map(m=>({id:m.id,name:m.name,source:"BB Memory",at:m.updatedAt,version:m.version,text:m.details}))
}
export function knowledge(s:State,j:Call,shared:Note[],external:Entry[]):Entry[]{
 const bound=(n:Note):Entry=>({id:n.id,name:[n.kind,n.key,n.text.slice(0,90)].filter(Boolean).join(" · "),source:n.kind==="method"?"Методика · "+n.source:n.source,at:n.at,version:n.version||1,text:n.text+(n.evidence?"\nОснование: "+n.evidence:"")})
   const invalid=new Set(s.tasks.filter(t=>t.outdated).map(t=>"№ "+t.id))
  const list:Entry[]=[...shared.map(bound),...s.memory.filter(n=>!n.bbId&&!n.contested&&!invalid.has(n.source)).map(bound),...external.filter(e=>!invalid.has(e.source.split(" · ")[0]))]
 if(s.guide)list.unshift({id:"guide",name:"Руководство",source:"Проект",at:s.guideAt||0,version:(s.history?.length||0)+1,text:s.guide})
 const task=s.tasks.find(t=>t.id===j.task)
 if(j.checkId&&task?.draft?.seal.hash===j.checkId){
   const plan=j.reviewPlan
   const review=plan&&{required:plan.required,carried:plan.carried.map(r=>r.id),added:plan.added,removed:plan.removed,changed:plan.changed,affected:plan.affected,reason:plan.reason}
   const cited=new Set(task.draft.seal.claims.flatMap(c=>c.sources))
   const versions=new Map<string,{sha256:string;fetchedAt:number}>()
   for(const a of s.calls)if(task.draft.seal.authors.includes(a.id)||task.draft.seal.critics.includes(a.id)){
     for(const r of a.reads||[])if(r.stored&&cited.has(r.url)&&r.fetchedAt>(versions.get(r.url)?.fetchedAt||0))
       versions.set(r.url,{sha256:r.sha256,fetchedAt:r.fetchedAt})
   }
   list.unshift({id:"proof-"+j.checkId,name:"Версия для сверки",source:"Итог для проверки",at:task.draft.at,version:1,
    text:JSON.stringify({review,versions:Object.fromEntries(versions),...task.draft})})
 }
 if(task?.maintenance)for(const n of s.memory.filter(x=>x.contested))list.unshift({...bound(n),source:"Противоречие · "+n.source})
 if(!j.owner&&!j.independent&&task)for(const a of s.calls.filter(a=>!a.owner&&a.id!==j.id&&a.task===task.id&&a.answer?.status==="result"&&(a.revision||0)===(task.revision||0)))list.push({id:"report-"+a.id,name:a.role,source:"Предварительный отчёт № "+task.id,version:1,at:a.end||0,text:JSON.stringify(a.answer)})
 if(j.profile==="critic"&&task?.quality==="code"){
   const author=s.calls.filter(a=>a.task===task.id&&!a.owner&&!a.independent&&a.answer?.status==="result"&&(a.revision||0)===(task.revision||0)).at(-1)
   if(author)for(const [index,f] of (author.answer?.files||[]).entries()){
     list.unshift({id:"draft-"+author.id+"-"+index,name:f.name,source:"Код для проверки",at:author.end||0,version:1,text:f.content})
   }
 }
 for(const t of s.tasks){
   if(t.outdated||t.status!=="done"||(!j.owner&&j.independent&&task?.after!==t.id))continue
   list.push({id:"task-"+t.id,name:t.title,source:"№ "+t.id,at:t.updated,version:1,text:t.result})
   for(const [index,f] of t.files.entries())list.push({id:"file-"+t.id+"-"+index,name:f.name,source:"№ "+t.id,at:t.updated,version:1,text:f.content})
 }
 if(j.independent)return list.filter(n=>n.source!=="№ "+j.task)
 return list
}
export function capabilities(s:State,j:Call,root:string){
 const opts=s.bounds||defaults
 const profile=j.owner?"reader":j.profile||"reader"
 const enabled=!s.demo||s.lab!==undefined
 const web=enabled&&!s.demo&&opts.web&&["scientist","researcher","critic"].includes(profile)
 const shell=enabled&&opts.shell&&["analyst","developer","critic"].includes(profile)
 const project=enabled&&!s.demo&&opts.projectFiles&&profile!=="reader"?root:""
 const library=web?digest([s.project,s.project==="proj_personal"?s.key:""]):undefined
 return {id:j.id,profile,web,shell,project,library,fixture:s.lab!==undefined}
}
export function checkBounds(s:State,count=1){
 const b=s.bounds||defaults
 if(b.until&&Date.now()>=b.until)return "Срок проекта истёк. Новые вызовы остановлены."
 const cap=s.demo?(s.lab??8):b.calls
 if(cap&&s.spent+count>cap)return "Достигнут лимит вызовов. Дополнительных запусков не будет."
 return ""
}
// Language hints catch common execution requirements even in auto mode. For guaranteed
// two-party verification use the explicit quality modes, independent of the task wording.
export class EvidenceMissing extends Error {}
export function needsExecution(t:Task){
 const request=[t.title,t.note].filter(Boolean).join("\n")
 return /(?:реально|фактически|действительно)\s+выполн[а-яё]*\s+(?:программ|вычисл|расч|тест|код)|(?:^|\s)(?:запусти(?:те)?|выполни(?:те)?|прогони(?:те)?)\s+(?:все\s+)?(?:код|программ|скрипт|тест|python|pytest|powershell)|\b(?:execute|run)\s+(?:the\s+)?(?:tests?|python|script|code|pytest)\b/iu.test(request)
}
export function review(t:Task,jobs:Call[],summary:string,files:Task["files"]=[]){
 const relevant=jobs.filter(j=>j.status==="success"&&j.answer?.status==="result")
 const critical=relevant.filter(j=>j.independent&&j.answer?.checks.some(x=>x.trim()))
 const mode=t.quality||"auto"
 if((mode!=="auto"||t.review)&&(!critical.length||!relevant.some(c=>!c.independent)))throw new EvidenceMissing("Нет результата автора и отдельной независимой проверки")
 const ran=(j:Call)=>j.audit?.some(x=>/^ok (python|shell|test_module)\b/.test(x))
 if(mode==="auto"){
   const claimed=/(?:программн[а-яё]*\s+(?:перебор|расч[её]т)|(?:запустил|выполнил|прогнал)[аи]?\s+(?:код|программ|скрипт|тест|python)|тест[а-яё]*\s+(?:пройдены|прошли)|\b(?:ran|executed)\s+(?:the\s+)?(?:tests?|python|script|code|pytest)\b)/iu.test(summary)
   if((claimed||needsExecution(t))&&!relevant.some(ran))throw new EvidenceMissing("Нет записи об успешном выполнении кода. Делегируй расчёт с python или shell, при запрете сообщи о препятствии.")
 }
 if(mode==="code"||mode==="analysis"){
   if(!relevant.some(j=>!j.independent&&ran(j))||!critical.some(ran))throw new EvidenceMissing("Для приёмки нужны успешные вычисления автора и проверяющего")
 }
 // One standalone Python module can be verified byte-for-byte, without copying the author's tests.
 if(mode==="code"){
   const modules=(fs:Task["files"])=>fs.filter(f=>f.format==="py"&&!/^(test_|conftest\.py$)|_test\.py$/i.test(f.name.split("/").at(-1)!))
   const author=relevant.filter(j=>!j.independent&&modules(j.answer?.files||[]).length).at(-1)
   const original=modules(author?.answer?.files||[])
   const delivered=modules(files)
   if(original.length===1||delivered.length===1){
     const f=delivered[0]
     if(original.length!==1||delivered.length!==1||original[0].content!==f.content||original[0].name!==f.name)throw new EvidenceMissing("Для приёмки верни исходный модуль Python автора без изменений, включая переносы строк")
     const sha=createHash("sha256").update(f.content).digest("hex")
     if(!critical.some(j=>j.audit?.includes("ok test_module "+sha)))throw new EvidenceMissing("Для приёмки назначь критика после автора. Нужен успешный test_module для этой версии Python.")
   }
 }
 if(mode==="research"||mode==="science"){
   const refs=new Set<string>()
   for(const j of relevant)for(const a of j.audit||[])if(a.startsWith("ok browse https://"))refs.add(a.slice(10).split("#")[0])
   if(!relevant.some(c=>!c.independent&&c.audit?.some(a=>a.startsWith("ok browse https://")))||!critical.some(c=>c.audit?.some(a=>a.startsWith("ok browse https://")))||refs.size<2)throw new EvidenceMissing("Нужны два прочитанных HTTPS-источника с независимой проверкой")
   if(mode==="science"&&![...refs].some(u=>/^https:\/\/(www\.)?arxiv\.org\/(abs|html)\//i.test(u)))throw new EvidenceMissing("Не подтверждено чтение статьи arXiv")
   if(![...refs].some(u=>summary.includes(u)))throw new EvidenceMissing("В итог не включена ссылка на прочитанный источник")
 }
}
export function criteria(t:Task){
 return ({
  auto:needsExecution(t)?"Требуется реально выполненный код. Нужен успешный python или shell в журнале исполнителя. Способ и состав группы выбери сам.":"Выбери способ проверки сам.",
  independent:"Обязательны автор и отдельная независимая проверка с checks.",
  code:"Разработчик выполняет тесты и возвращает модуль. Затем отдельному критику выдается последняя версия файлов без выводов. Для одиночного модуля Python обязательно верни неизменённый файл автора. Попроси критика прочитать код и запустить test_module с независимыми тестами, включая отрицательные примеры. Приложи воспроизводимые команды, тест и результаты.",
  analysis:"Аналитик и независимый критик должны каждый вызвать python или shell. Проверь на эталоне, отложенных данных и граничных случаях. Запиши проверенные значения и расхождения.",
  research:"Исследователь и независимый критик. Поиск по научным публикациям и arXiv, проверка первичных источников. Открой минимум два различных HTTPS-источника через browse, в том числе один критиком. Включи прочитанный URL в итог. Укажи даты, выборку, знаменатель, реальное использование и опровержения.",
  science:"Научный исследователь и независимый критик. Используй поиск по arXiv и научным изданиям. Открой через browse карточку статьи arxiv.org/abs/ и второй источник, в том числе один критиком. В итог включи прочитанный URL, дату, метод, ограничения и контрпримеры."
 })[t.quality||"auto"]
}
