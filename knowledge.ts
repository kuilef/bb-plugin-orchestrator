import {summaryOfWaits} from "./insights.ts"
import type {State,Call,Note} from "./engine.ts"
import {randomUUID} from "node:crypto"
import type {z} from "zod"
import type {recordSchema,item} from "./contract.ts"

type RecordInput=z.infer<typeof recordSchema>
type Entry=z.infer<typeof item>
export const normal=(x:string)=>x.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu," ").trim()
function words(s:string){return new Set(normal(s).split(" ").filter(x=>x.length>2||/\d/.test(x)))}
export const subject=(s:string)=>normal(s).slice(0,180)
export function related(a:string,b:string){
 const x=words(a),y=words(b)
 const both=[...x].filter(w=>y.has(w)).length
 return both/Math.max(x.size,y.size,1)
}
export function overlaps(s:State,text:string){
 return s.tasks.filter(t=>t.status!=="stopped"&&(normal(t.title)===normal(text)||related(t.title,text)>=.84))
}
export function record(s:State,input:RecordInput,source:string,user=false){
 const text=input.text.trim()
 if(text.length>12000)throw Error("Знание слишком длинное, разбей на записи до 12000 символов")
 if(!text)return
 const key=input.key.trim().slice(0,180)
 const matches=s.memory.filter(n=>key&&n.key&&subject(n.key)===subject(key))
 const previous=s.memory.filter(n=>input.replaces.includes(n.id)||!!n.bbId&&input.replaces.includes(n.bbId))
 if(!user&&previous.some(n=>n.user||n.source==="Вы"||n.removed))throw Error("Изменять пользовательские записи может только владелец")
 if(previous.length!==new Set(input.replaces).size)throw Error("Редакция устарела. Обновите память")
 if(!user&&previous.some(n=>!key||subject(n.key||"")!==subject(key)))throw Error("Разрешены только новые версии того же ключа")
 // Never collapse different numbers, signs, URL paths or case-sensitive identifiers.
 const equal=(n:Note)=>n.text.trim().replace(/\s+/g," ")===text.replace(/\s+/g," ")&&n.kind===input.kind
 if(!previous.length&&(key?matches:s.memory.filter(n=>!n.key&&n.source===source)).some(equal))return
 const version=Math.max(0,...previous.map(n=>n.version||1))+1
 const id=randomUUID()
 for(const n of previous){
   (s.archived??=[]).push({...n,replacedBy:id})
   s.memory.splice(s.memory.indexOf(n),1)
 }
 const n:Note={id,at:Date.now(),key,kind:input.kind,text,version,user,source,evidence:input.source.trim().slice(0,1000)}
 s.memory.push(n)
 conflicts(s)
 return n
}
export function conflicts(s:State){
 const groups=new Map<string,Note[]>()
 for(const n of s.memory){
   delete n.contested
   if(!n.key)continue
   const k=subject(n.key)
   if(!groups.has(k))groups.set(k,[])
   groups.get(k)!.push(n)
 }
 for(const list of groups.values())if(new Set(list.map(n=>n.text)).size>1)for(const n of list)n.contested=true
}
export function availableMemory(s:State,live:Entry[]|null,backup:Entry[]=[]){
 if(s.demo)return live||[]
 const superseded=new Set((s.archived||[]).map(n=>n.bbId).filter(Boolean))
 const linked=new Map(s.memory.filter(n=>n.bbId).map(n=>[n.bbId,n]))
 const result:Entry[]=[]
 for(const e of live||[]){
   if(superseded.has(e.id))continue
   const n=linked.get(e.id)
   if(n?.contested)continue
   result.push(n?{...e,name:[n.kind,n.key,e.name].filter(Boolean).join(" · "),source:(n.kind==="method"?"Методика · ":"")+n.source+" · BB Memory"}:e)
 }
 if(!live){
   for(const e of backup)if(!linked.has(e.id)&&!superseded.has(e.id)){
     result.push({...e,source:"Локальная копия · актуальность не проверена · "+e.source})
   }
   // A successfully observed deletion is final. A failed read is not a deletion.
   for(const n of s.memory)if(n.bbId&&!n.contested&&!n.removed){
     const cached=backup.find(e=>e.id===n.bbId)||n.cache||{id:n.bbId,name:n.key||n.text.slice(0,90),version:n.version||1,at:n.at,text:n.text}
     result.push({...cached,source:"Локальная копия · актуальность не проверена · "+n.source})
   }
 }
 return result
}
export function syncCopies(s:State,items:Entry[]){
 const current=new Map(items.map(e=>[e.id,e]))
 for(const n of s.memory)if(n.bbId){
   const e=current.get(n.bbId)
   if(e){n.cache=e;n.removed=false}
   else{n.removed=true;delete n.cache}
 }
}
export function retrieval(s:State,j:Call,list:Entry[]){
 const active=s.tasks.find(t=>t.id===j.task)
 const input=active?[active]:s.tasks.filter(t=>t.status==="backlog"&&(!t.after||s.tasks.some(p=>p.id===t.after&&p.status==="done"))).slice(0,24)
 const q=words([j.brief,...input.map(t=>[t.title,t.note,t.replies.at(-1)].join(" "))].join(" "))
 const deps=new Set(input.map(t=>t.after).filter(Boolean).map(id=>"№ "+id))
 const ranked=list.map(e=>{
   const name=words(e.name+" "+e.id),body=words(e.text.slice(0,24000))
   let score=e.id.startsWith("proof-")?2e7:e.id==="guide"?1e7:e.id.startsWith("draft-")?1e6:deps.has(e.source)?1e5:e.source.startsWith("Методика")?30:0
   for(const w of q)score+=name.has(w)?8:body.has(w)?2:0
   return {e,score}
 }).sort((a,b)=>b.score-a.score||b.e.at-a.e.at||b.e.version-a.e.version||a.e.id.localeCompare(b.e.id))
 return ranked.map(x=>x.e)
}
export function preview(entries:Entry[]){
 return entries.slice(0,32).map(({id,name,source,version,at,text},i)=>({id,name,source,version,at,...(i<6&&id!=="guide"?{excerpt:text.slice(0,420)}:{})}))
}
export function bulletin(s:State,important=false){
 if(s.demo||!s.tasks.length)return
 const now=Date.now()
 const last=s.bulletins?.at(-1)
 if(!important&&now-(last?.at||s.tasks[0].created)<(s.reportMinutes||60)*60000)return
 const done=s.tasks.filter(t=>t.status==="done"),open=s.tasks.filter(t=>t.status==="backlog")
 const attention=summaryOfWaits(s).slice(0,10).map(t=>"№ "+t.id+(t.waiting?" · зависят "+t.waiting:""))
 const active=s.calls.filter(j=>j.status==="running").map(j=>"В работе "+(j.task?"№ "+j.task+" · ":"")+j.role)
 const rejected=s.calls.filter(j=>j.status==="error"&&j.cause==="permission"&&(j.end||0)>(last?.at||0)).slice(-3)
   .map(j=>(j.task?"№ "+j.task+" · ":"")+(j.summary||"Отказ в доступе").slice(0,180))
 const recent=done.filter(t=>t.updated>(last?.at||0)).map(t=>"№ "+t.id+" · "+t.result.slice(0,180)).slice(-5)
 const note=[s.hold||"",...attention.map(id=>"Ждёт "+id),...rejected,...active,...recent].filter(Boolean).join(" · ")
 const summary="Принято "+done.length+" из "+s.tasks.length+" · в очереди "+open.length+" · запусков "+s.spent
 ;(s.bulletins??=[]).push({at:now,summary,note})
 if(s.bulletins.length>100)s.bulletins.shift()
}
