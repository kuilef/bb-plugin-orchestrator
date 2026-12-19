// Pure projections of a single board. Used in both the service and the BB panel.
import type {State,Task,Call} from "./engine.ts"
export function libraryStats(s:State,kind=""){
 const ids=new Set(s.tasks.filter(t=>!kind||(t.quality||"auto")===kind).map(t=>t.id))
 const counts={network:0,refresh:0,cache:0,snapshot:0}
 const urls=new Set<string>()
 let total=0
 for(const job of s.calls){
   if(!ids.has(job.task))continue
   for(const r of job.reads||[]){
     counts[r.source]++;total++;urls.add(r.url.split("#")[0])
   }
 }
 const saved=counts.cache+counts.snapshot
 return {...counts,total,saved,repeats:total-urls.size,percent:total?Math.round(100*saved/total):0}
}
export type Choice={id:string;task:string;question:string;options:string[];asked:number;state:"open"|"answered"|"withdrawn"|"revised";answer?:string;reason?:string;closed?:number;noteId?:string;previous?:string}
export type Cause="transient"|"quota"|"context"|"permission"|"account"|"unknown"|"evidence"|"uncertain"|"repeat"|"timeout"
export const causes:Record<Cause,string>={transient:"Временный сбой",quota:"Квота",context:"Переполнен контекст",permission:"Нет доступа",account:"Проверить вход",unknown:"Нужна диагностика",evidence:"Не хватает доказательств",uncertain:"Исход неизвестен",repeat:"Повтор ошибки",timeout:"Истёк срок попытки"}
export function classify(text:string):Cause{
 if(/исход.*не подтверж|неизвестен|uncertain/i.test(text))return "uncertain"
 if(/permission denied|access denied|нет доступа|запрещ|недостаточно прав|отказано|unauthorized operation/i.test(text))return "permission"
 if(/вход Codex|unauthenticated|authentication|login required|invalid credentials|billing/i.test(text))return "account"
 if(/quota|квот|usage limit|insufficient_quota/i.test(text))return "quota"
 if(/context[_ ](?:length|window)|too many input tokens|переполн.*контекст/i.test(text))return "context"
 if(/timed? out|timeout|тайм-аут/i.test(text))return "timeout"
 if(/rate[_ ]limit|service unavailable|temporarily unavailable|ECONNRESET|EAI_AGAIN|bad gateway|\b(?:429|502|503)\b/i.test(text))return "transient"
 if(/повторяет|дважды|подряд без/i.test(text))return "repeat"
 if(/приёмк|подтвержд|отсутств.*источник|доказательств/i.test(text))return "evidence"
 return "unknown"
}
export function graph(s:State){
 const byId=new Map(s.tasks.map(t=>[t.id,t]))
 const edges=new Map<string,string[]>()
 const unmet=new Map<string,string[]>()
 for(const t of s.tasks){
   if(t.status==="done"||t.status==="stopped")continue
   const deps=[...new Set([...(t.dependencies||[]),...(t.after?[t.after]:[])])].filter(k=>byId.get(k)?.status!=="done"||!!byId.get(k)?.outdated)
   unmet.set(t.id,deps)
   for(const k of deps){if(!edges.has(k))edges.set(k,[]);edges.get(k)!.push(t.id)}
 }
 const cache=new Map<string,string[]>()
 function behind(id:string){
   let old=cache.get(id)
   if(old)return old
   const seen=new Set([id])
   for(const n of seen)for(const other of edges.get(n)||[])seen.add(other)
   seen.delete(id);old=[...seen];cache.set(id,old);return old
 }
 const order=(a:Task,b:Task)=>behind(b.id).length-behind(a.id).length||a.created-b.created
 const waiting=s.tasks.filter(t=>t.status==="ask"||t.status==="blocked").sort(order)
 const ready=s.tasks.filter(t=>t.status==="backlog"&&!unmet.get(t.id)?.length&&!t.retryAt).sort(order)
 return {behind,unmet,waiting,ready}
}
export function choices(s:State):Choice[]{
 const list=[...(s.decisions||[])]
 for(const t of s.tasks)if(t.status==="ask"&&!list.some(d=>d.task===t.id&&d.state==="open"))
   list.push({id:"legacy-"+t.id,task:t.id,question:t.step,options:t.options,asked:t.updated,state:"open"})
 return list
}
export function summaryOfWaits(s:State){
 const g=graph(s)
 return g.waiting.map(t=>({id:t.id,state:t.status,reason:t.step.slice(0,280),waiting:g.behind(t.id).length,downstream:g.behind(t.id).slice(0,20),since:t.updated}))
}
export function signals(s:State,now=Date.now()){
 const rows:{task:string;label:string;detail:string;warn:boolean}[]=[]
 const add=(task:string,label:string,detail:string,warn=true)=>rows.push({task,label,detail,warn})
 if(s.deferred)add("","Планирование отложено","Следующая попытка после "+new Date(s.deferred.at).toLocaleTimeString("ru-RU"),false)
 if(s.hold)add("","Планирование остановлено",s.hold)
 if(s.syncError)add("","Память",s.syncError)
 if(s.quota.some(q=>q.used>=100))add("","Квота исчерпана","Проверяем восстановление перед запуском. Новые вызовы ждут.")
 const g=graph(s)
 for(const t of g.waiting){
   const n=g.behind(t.id).length
   add(t.id,t.status==="ask"?"Решение владельца":t.cause?causes[t.cause]:"Приостановлено",(n?"Зависят "+n+" · ":"")+t.step)
 }
 for(const j of s.calls)if(j.status==="running"){
   const silence=Math.max(0,now-(j.pulse||j.start||now))
   const hint=j.observed===false?"Нет связи с процессом":silence>=300000?"Нет новых событий":j.pulse?"Есть активность":"Запуск"
   add(j.task,hint,j.role+" · "+j.model+" · "+Math.floor(silence/1000)+" с с последнего сигнала. "+(silence>=300000?"Проверяем процесс. Ожидание само по себе не доказывает зависание.":"Не прерываем работу."),silence>=300000||j.observed===false)
 }
 for(const t of s.tasks){
   if(t.outdated)add(t.id,"Результат требует пересмотра",t.outdated)
   if(t.status==="workspace")add(t.id,"Поручение BB",t.handoff?.stage==="claimed"?"Ожидаем результат. Повтор отключён.":"Ожидаем подтверждение получения.",now-t.updated>600000)
   if(t.status==="backlog"&&t.retryAt&&t.retryAt>now)add(t.id,"Отложенный повтор","Повтор после "+new Date(t.retryAt).toLocaleTimeString("ru-RU")+" в пределах лимитов",false)
   if(t.status==="backlog"&&g.unmet.get(t.id)?.length)add(t.id,"Ждёт зависимостей","Нужны № "+g.unmet.get(t.id)!.join(", "),false)
   if(t.incident&&t.status!=="stopped")add(t.id,t.status==="done"?"Причина разобрана":"Общая причина","Связанные задачи · "+t.incident.tasks.join(", "),t.status!=="done")
 }
 return rows.sort((a,b)=>Number(b.warn)-Number(a.warn))
}
export const minimum=10
export function scorecard(s:State){
 const grouped=new Map<string,Map<string,Call[]>>()
 const tasks=new Map(s.tasks.map(t=>[t.id,t]))
 const byTask=new Map<string,Call[]>()
 for(const j of s.calls){
   if(!byTask.has(j.task))byTask.set(j.task,[])
   byTask.get(j.task)!.push(j)
   const t=tasks.get(j.task)
   if(!t||!j.start||j.status==="waiting")continue
   const role=j.owner?"coordinator":j.checkId?"verifier":j.profile||"worker"
   const kind=t.quality||"auto"
   const key=[kind,role,j.model,j.effort].join("|")
   if(!grouped.has(key))grouped.set(key,new Map())
   const map=grouped.get(key)!
   if(!map.has(j.task))map.set(j.task,[])
   map.get(j.task)!.push(j)
 }
 return [...grouped].map(([key,items])=>{
   const [kind,role,model,effort]=key.split("|")
   let done=0,first=0,errors=0,questions=0,fixes=0,reopens=0,input=0,output=0,timed=0,ms=0,metered=0,runs=0,blocked=0
   for(const [id,calls] of items){
     const t=tasks.get(id)!
     const history=byTask.get(id)!
     const corrections=history.filter(j=>j.owner&&j.status==="error"&&j.summary?.startsWith("Приёмка отклонена")).length
     const help=(s.decisions||[]).filter(d=>d.task===id&&d.answer).length
     const again=t.past?.length||0
     questions+=help;fixes+=corrections;reopens+=again
     if(t.status==="blocked")blocked++
     if(t.status==="done"&&!t.outdated){
       done++
       if(!corrections&&!again&&!history.some(j=>j.status==="error"||j.answer&&j.answer.status!=="result"||j.answer?.objection)&&
          !history.some(j=>j.owner&&j.repeat))first++
     }
     for(const j of calls){
       runs++
       if(j.status==="error"||j.answer&&j.answer.status!=="result")errors++
       if(j.end&&j.start&&j.end>=j.start){timed++;ms+=j.end-j.start}
       if(j.input!==undefined&&j.output!==undefined){metered++;input+=j.input;output+=j.output}
     }
   }
   return {kind,role,model,effort,n:items.size,done,first,errors,fixes,reopens,questions,blocked,runs,input,output,metered,seconds:timed?Math.round(ms/1000/timed):null}
 }).sort((a,b)=>b.done-a.done||b.n-a.n)
}
export function routing(s:State){
 return scorecard(s).filter(r=>r.done>=minimum&&r.role!=="coordinator"&&r.role!=="verifier"&&s.models.some(m=>m.id===r.model&&m.levels.includes(r.effort)))
   .sort((a,b)=>b.first/b.done-a.first/a.done||b.done/b.n-a.done/a.n).slice(0,24)
}
