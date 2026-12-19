import {planReview,sameSource,type Confirmation} from "./claim-review.ts"
import {createHash} from "node:crypto"
import type {z} from "zod"
import type {decision} from "./contract.ts"
import type {Call,State,Task} from "./engine.ts"
import {digest,EvidenceMissing} from "./policy.ts"
type Decision=z.infer<typeof decision>
type Payload=Pick<Decision,"files"|"summary"|"knowledge"|"memory"|"resolution"|"claims"|"reviewBasis">
export type Seal={confirmations?:Confirmation[];hash:string;inputs:string;files:{name:string;sha256:string}[];authors:string[];critics:string[];sources:string[];claims:NonNullable<Decision["claims"]>;verifier?:string;mode:"reviewed"|"matched"|"recorded"}
export type Draft={payload:Payload;seal:Seal;at:number}
const sha=(content:string)=>createHash("sha256").update(content,"utf8").digest("hex")
const clean=(url:string)=>url.split("#")[0]
const numbers=(v:string)=>v.replace(/https?:\/\/\S+/g,"").match(/[-+]?\d+(?:[.,]\d+)?%?/g)||[]
export const versioned=(s:State,t:Task,d:Decision,jobs:Call[])=>{
 if(s.demo)return false // fixed teaching fixtures have their own oracles
 if(["science","research","analysis","code"].includes(t.quality||""))return true
 if(!jobs.length)return false
 return Boolean(d.files.length||jobs.some(j=>j.answer?.files.length)||
  numbers(d.summary).length&&(t.review||jobs.some(j=>j.independent))||d.claims?.length||t.quality==="independent"||t.review)
}
export function snapshot(s:State,t:Task,d:Decision,jobs:Call[]):Draft{
 const ok=jobs.filter(j=>j.status==="success"&&j.answer?.status==="result"&&!j.checkId)
 const sources=[...new Set(ok.flatMap(j=>(j.audit||[]).filter(x=>x.startsWith("ok browse https://")).map(x=>x.slice(10))))]
 const authors=ok.filter(j=>!j.independent).map(j=>j.id)
 const critics=ok.filter(j=>j.independent&&j.answer?.checks.some(x=>x.trim())).map(j=>j.id)
 const files=d.files.map(f=>({name:f.name,sha256:sha(f.content)}))
 const payload={summary:d.summary,files:d.files,memory:d.memory,knowledge:d.knowledge||[],resolution:d.resolution||"",claims:d.claims||[],reviewBasis:d.reviewBasis}
 const consulted=new Set(ok.flatMap(j=>[...(j.contextIds||[]),...(j.audit||[]).filter(x=>/^ok memory_(get|receipt) /.test(x)).flatMap(x=>x.split(" ").slice(2))]))
 const refs=s.memory.filter(n=>consulted.has(n.id)||n.bbId&&consulted.has(n.bbId)).map(n=>[n.id,n.version,n.removed,n.cache?.version,n.contested])
 const parents=new Set([t.after,...(t.dependencies||[])])
 const inputs=digest({id:t.id,revision:t.revision||0,title:t.title,note:t.note,quality:t.quality,requires:t.requires,replies:t.replies,guide:s.guide,
    refs,previous:s.tasks.filter(k=>parents.has(k.id)).map(k=>[k.id,k.proof?.hash||digest([k.result,k.files])]),
    reports:ok.map(j=>j.reads?.length?[j.id,j.answer,j.audit,j.contextHash,j.reads]:[j.id,j.answer,j.audit,j.contextHash]),decisions:s.decisions?.filter(c=>c.task===t.id&&c.state==="answered")})
 return {at:Date.now(),payload,seal:{hash:digest({inputs,payload}),inputs,authors,critics,files,sources,claims:payload.claims,mode:"recorded"}}
}
export function validateSources(t:Task,draft:Draft){
 const {sources,claims}=draft.seal
 const research=t.quality==="science"||t.quality==="research"
 const known=new Set(sources.map(clean))
 if(research&&!claims.length)throw new EvidenceMissing("Для исследования нужны claims с проверенными утверждениями и прочитанными URL.")
 for(const c of claims){
   if(!c.text.trim()||!c.sources.length||c.sources.some(u=>!known.has(clean(u))||u.includes("#")&&!sources.includes(u)))
     throw new EvidenceMissing("Каждый тезис claims должен ссылаться на реально прочитанные адреса из журнала.")
 }
 if(research){
   const cited=[draft.payload.summary,...draft.payload.knowledge?.filter(k=>k.kind==="fact").map(k=>k.text)||[]].join(" ")
   const support=new Set(claims.flatMap(c=>numbers(c.text)))
   if(numbers(cited).some(n=>!support.has(n)))throw new EvidenceMissing("Добавь численные значения вывода и фактов в claims с источниками.")
 }
}
function sameFiles(a:Task["files"],b:Task["files"]){
 return a.length===b.length&&a.every(f=>b.some(v=>v.name===f.name&&v.format===f.format&&v.content===f.content))
}
export function seal(s:State,t:Task,d:Decision,jobs:Call[],checks:Call[]){
 const draft=snapshot(s,t,d,jobs)
 const proof=draft.seal
 if(!versioned(s,t,d,jobs)&&!t.draft){
   if(proof.claims.length)validateSources(t,draft)
   return proof
 }
 validateSources(t,draft)
 // A separate final check is mandatory for a synthesis. An old verdict is valid only for this exact snapshot.
 if(t.draft){
   if(t.draft.seal.hash!==proof.hash)throw new EvidenceMissing("После проверки изменились данные, файлы или выводы. Выполни verify заново.")
   const checker=[...checks].reverse().find(j=>j.checkId===proof.hash&&j.status==="success")
   const a=checker?.answer
   if(!checker||!checker.independent||checker.profile!=="critic"||a?.status!=="result"||a.objection?.trim()||
     !a.checks.includes("APPROVE "+proof.hash)||!checker.audit?.includes("ok memory_get proof-"+proof.hash))
       throw new EvidenceMissing("Нет подтверждения критика на эту версию. Устрани замечания и повтори verify.")
   if(["analysis","code"].includes(t.quality||"")&&!checker.audit.some(x=>/^ok (python|shell|test_module)\b/.test(x)))
     throw new EvidenceMissing("Проверка версии требует выполнения кода или расчёта.")
   if(["science","research"].includes(t.quality||"")){
     // Re-evaluate on acceptance: expiry, refreshed documents and dependent claims can cancel a carry.
     const previous=checks.slice(0,checks.indexOf(checker)).filter(j=>j.checkId!==checker.checkId).at(-1)
     const current=planReview(draft,previous,s.calls)
     const allowed=new Map(current?.carried.map(r=>[r.id,r]))
     const carried:Confirmation[]=[]
     for(const c of proof.claims){
       const opened=c.sources.some(u=>checker.audit!.some(e=>e.startsWith("ok browse ")&&sameSource(u,e.slice(10))))
       if(opened)continue
       const saved=c.id&&allowed.get(c.id)
       if(!saved||!a.checks.includes("SCOPE OK")||!checker.reviewPlan?.carried.some(r=>r.id===saved.id&&r.checker===saved.checker&&r.signature===saved.signature))
         throw new EvidenceMissing("Тезис "+(c.id||c.text.slice(0,60))+" требует чтения источника. Повтори verify.")
       carried.push(saved)
     }
     proof.confirmations=[...(checker.confirmations||[]).filter(r=>r.checker===checker.id),...carried]
   }
   proof.mode="reviewed";proof.verifier=checker.id
   return proof
 }
 const author=jobs.filter(j=>proof.authors.includes(j.id)).at(-1)
 const critic=jobs.filter(j=>proof.critics.includes(j.id)).at(-1)
 // Exact independent agreement avoids paying for another model on a simple result.
 if(!["research","science","code"].includes(t.quality||"")&&author&&critic&&
   [author,critic].every(j=>j.answer!.summary===d.summary&&!j.answer!.objection?.trim()&&sameFiles(d.files,j.answer!.files))&&
   !d.claims?.length&&!d.knowledge?.length&&(!d.memory||d.memory===d.summary)){
    proof.mode="matched";return proof
 }
 throw new EvidenceMissing("Нужна проверка конкретной версии. Передай полный итог действием verify, после проверки прими через accept с summary=@hash.")
}
