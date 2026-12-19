import type {Call} from "./engine.ts"
import type {DocumentRead} from "./contract.ts"
import type {Draft,Seal} from "./proof.ts"
import {digest,EvidenceMissing} from "./policy.ts"

type Claim=Seal["claims"][number]
export type Confirmation={
 id:string; text:string; dependsOn:string[]; sources:string[]; signature:string
 checker:string; version:string; evidence:DocumentRead[]; checkedAt:number
}
export function sameSource(wanted:string,actual:string){
 return wanted===actual||(!wanted.includes("#")&&wanted===actual.split("#")[0])
}
function hasProof(j:Call,hash:string){
 return j.checkId===hash&&j.status==="success"&&j.independent&&j.profile==="critic"&&
   j.answer?.status==="result"&&j.audit?.includes("ok memory_get proof-"+hash)
}
export function claimSignature(c:Claim){
 return digest([c.id,c.text,c.sources,c.dependsOn])
}
export function sourceRead(j:Call,url:string){
 return j.reads?.slice().reverse().find(r=>sameSource(url,r.url)&&j.audit?.includes("ok browse "+r.url))
}
// A rejected draft can still yield explicit checks of individual claims.
// A model can name claim IDs, but only the worker log supplies the evidence.
export function recordChecks(draft:Draft,j:Call):Confirmation[]{
 const hash=draft.seal.hash
 if(!hasProof(j,hash))return []
 const confirmed=new Set(j.answer?.confirmed)
 const approved=!j.answer?.objection?.trim()&&j.answer?.checks.includes("APPROVE "+hash)
 const result:Confirmation[]=[]
 for(const c of draft.seal.claims){
   if(!c.id||!c.dependsOn||(!approved&&!confirmed.has(c.id)))continue
   const evidence=c.sources.map(url=>sourceRead(j,url)).filter((r):r is DocumentRead=>!!r)
   if(!evidence.length){
     // Preserve original attribution through multiple corrections only for individually reconfirmed IDs.
     const prior=j.reviewPlan?.carried.find(r=>r.id===c.id&&r.signature===claimSignature(c))
     if(prior&&confirmed.has(c.id)&&j.answer?.checks.includes("SCOPE OK"))result.push(prior)
     continue
   }
   result.push({id:c.id,text:c.text,sources:c.sources,dependsOn:c.dependsOn,signature:claimSignature(c),
     version:hash,checker:j.id,checkedAt:j.end||Date.now(),evidence})
 }
 return result
}

export type ReviewPlan={
 version:string; scope:string; previous?:string; reason:string
 required:string[]; carried:Confirmation[]; added:string[]; changed:string[]
 removed:string[]; affected:string[]; signatures:[string,string][]
}
export function checkGraph(claims:Claim[]){
 if(!claims.some(c=>c.id!==undefined||c.dependsOn!==undefined))return false
 const ids=new Set<string>()
 for(const c of claims){
   if(!c.id||!/^[-a-zA-Z0-9_]{1,80}$/.test(c.id)||ids.has(c.id)||!c.dependsOn)
     throw new EvidenceMissing("Укажите уникальные id тезисов и их dependsOn.")
   ids.add(c.id)
 }
 const pending=new Map(claims.map(c=>[c.id!,new Set(c.dependsOn)]))
 for(const edges of pending.values())for(const dep of edges)if(!ids.has(dep))
   throw new EvidenceMissing("Неизвестная зависимость тезиса "+dep)
 const ready=Array.from(pending).filter(([,deps])=>!deps.size).map(([id])=>id)
 for(const id of ready){
   pending.delete(id)
   for(const [other,deps] of pending)if(deps.delete(id)&&!deps.size)ready.push(other)
 }
 if(pending.size)throw new EvidenceMissing("Циклическая зависимость тезисов")
 return true
}
function reviewScope(d:Draft){
 const p=d.payload
 // Prose is read in full on every pass. Changes to input data, methods or conclusions reset all checks.
 return digest([d.seal.inputs,p.reviewBasis,p.summary,p.resolution,p.knowledge?.filter(k=>k.kind==="method"||k.kind==="decision"),
  p.files.map(f=>[f.name,f.format,["md","txt"].includes(f.format)?null:f.content])])
}
function validEvidence(r:Confirmation,history:Call[],now:number){
 // Only carry complete, fresh checks. A read of another PDF page alone never covers a numbered page.
 return r.sources.every(url=>r.evidence.some(e=>sameSource(url,e.url)&&e.stored&&(e.source!=="snapshot"||!e.expiresAt)&&
   (!e.expiresAt||e.expiresAt>now)&&!history.some(j=>j.reads?.some(x=>
     x.fetchedAt>=e.fetchedAt&&x.source!=="snapshot"&&
     (sameSource(e.url.split("#")[0],x.url)||sameSource(e.requestedUrl.split("#")[0],x.requestedUrl))&&
     (x.sha256!==e.sha256||!x.stored||x.url.split("#")[0]!==e.url.split("#")[0])))))
}
export function planReview(d:Draft,prev:Call|undefined,history:Call[],now=Date.now()):ReviewPlan|undefined{
 const claims=d.seal.claims
 if(!claims.length||!checkGraph(claims))return
 const old=prev?.reviewPlan
 const scope=reviewScope(d)
 const signatures=claims.map(c=>[c.id!,claimSignature(c)] as [string,string])
 const before=new Map(old?.signatures)
 const curr=new Map(signatures)
 const added=signatures.filter(([id])=>!before.has(id)).map(([id])=>id)
 const changed=signatures.filter(([id,sig])=>before.has(id)&&before.get(id)!==sig).map(([id])=>id)
 const removed=[...before.keys()].filter(id=>!curr.has(id))
 const reason=!old||!prev||!hasProof(prev,old.version)?"Нет предыдущей проверки":
    !d.payload.reviewBasis?.trim()||old.scope!==scope?"Изменились условия, входные данные, методика или вывод":
    old.version===d.seal.hash?"Повтор той же версии":""
 const eligible=new Map<string,Confirmation>()
 if(!reason&&prev){
   for(const r of prev.confirmations||[]){
     if(old?.signatures.find(([id])=>id===r.id)?.[1]!==r.signature)continue
     if(curr.get(r.id)===r.signature&&validEvidence(r,history,now))eligible.set(r.id,r)
   }
 }
 const affected:string[]=[]
 // Propagate invalidation to a fixed point regardless of the order in the report.
 let again=true
 while(again){
   again=false
   for(const c of claims)if(eligible.has(c.id!)&&c.dependsOn!.some(dep=>!eligible.has(dep))){
     eligible.delete(c.id!);affected.push(c.id!);again=true
   }
 }
 return {scope,version:d.seal.hash,previous:old?.version,reason,signatures,added,changed,removed,affected,
   required:claims.map(c=>c.id!).filter(id=>!eligible.has(id)),carried:[...eligible.values()]}
}
