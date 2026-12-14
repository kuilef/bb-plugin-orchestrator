import {randomUUID} from "node:crypto"
import {choices,type Choice} from "./insights.ts"
import {record} from "./knowledge.ts"
import type {Task, State} from "./engine.ts"

export function openChoice(s:State,t:Task,question:string,options:string[]){
 const list=s.decisions??=[]
 if(list.some(c=>c.task===t.id&&c.state==="open"))throw Error("У задачи уже есть открытый вопрос")
 list.push({id:randomUUID(),task:t.id,question,options:[...options],asked:Date.now(),state:"open"})
}
export function closeChoice(s:State,t:Task,answer:string,withdraw=false,expected=""){
 s.decisions=choices(s)
 const c=s.decisions.find(d=>d.task===t.id&&d.state==="open")
 if(!c||expected&&expected!==c.id)throw Error("Вопрос уже закрыт или изменился")
 c.closed=Date.now()
 if(withdraw){c.state="withdrawn";c.reason=answer;return}
 save(s,c,answer)
}
function save(s:State,c:Choice,answer:string,prior?:Choice){
 const q=c.question+" → "+answer
 if(q.length>12000)throw Error("Вопрос и ответ должны уместиться в 12 000 символов")
 const original=s.memory.find(n=>n.id===prior?.noteId)
 const key=original?.key||"Ответ владельца № "+c.task+" · "+c.id
 const n=record(s,{text:q,key,kind:"decision",source:"Решения владельца · № "+c.task,replaces:original?[original.id]:[]},"Вы",true)
 if(!n)throw Error("Не удалось записать решение")
 c.state="answered";c.noteId=n.id;c.answer=answer;c.closed=Date.now()
}
export function reconsider(s:State,id:string,value:string){
 const prior=s.decisions?.find(d=>d.id===id&&d.state==="answered")
 if(!prior||!prior.noteId||!s.memory.some(n=>n.id===prior.noteId))throw Error("Версия решения устарела")
 if(!value.trim()||value.trim()===prior.answer)throw Error("Укажите новый ответ")
 const t=s.tasks.find(t=>t.id===prior.task)!
 if(t.retryAt||s.tasks.some(k=>k.status==="work"||k.status==="workspace")||s.calls.some(j=>j.status==="running"))throw Error("Дождитесь окончания текущего шага этой задачи")
 const c:Choice={...prior,id:randomUUID(),previous:prior.id}
 save(s,c,value,prior)
 prior.state="revised";s.decisions!.push(c)
 t.replies=t.replies.map(line=>line===prior.question+" → "+prior.answer?prior.question+" → "+value:line)
 if(t.status==="done")t.outdated="Изменено решение владельца"
 else {t.revision=(t.revision||0)+1;delete t.draft;delete t.returnToReview}
 return t
}
export function reopen(s:State,t:Task,reason:string){
 if(t.status!=="done"||!reason.trim())throw Error("Для пересмотра укажите причину у завершённой задачи")
 if(s.tasks.some(a=>["work","workspace"].includes(a.status)||a.retryAt)||s.calls.some(j=>j.status==="running"))throw Error("Дождитесь завершения активных попыток перед пересмотром")
 ;(t.past??=[]).push({result:t.result,files:t.files,proof:t.proof,at:t.updated,reason,revision:t.revision||0,checks:t.checks})
 const old=s.memory.filter(n=>!n.user&&n.source==="№ "+t.id)
 ;(s.archived??=[]).push(...old)
 s.memory=s.memory.filter(n=>!old.includes(n))
 t.replies.push("Пересмотр по решению владельца · "+reason+". Не повторяй внешние действия.")
 t.status="backlog";t.updated=Date.now();t.step="Перепроверить · "+reason;t.files=[];t.checks=[];t.result="";t.corrections=0
 t.revision=(t.revision||0)+1
 delete t.proof;delete t.draft;delete t.outdated;delete t.dispute;delete t.resolution;delete t.handoff;delete t.goalReached
 markDependent(s,t)
}
export function markDependent(s:State,t:Task){
 const outdated=new Set([t.id])
 for(const id of outdated)for(const other of s.tasks){
   if(other.status!=="done"||outdated.has(other.id))continue
   if(other.after===id||other.dependencies?.includes(id)){
     other.outdated="Изменились основания № "+t.id;outdated.add(other.id)
   }
 }
}
