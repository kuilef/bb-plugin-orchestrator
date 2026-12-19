import {test} from "node:test"
import assert from "node:assert/strict"
import {change,liveDecision,liveAnswer} from "../contract.ts"
import {z} from "zod"
import {fresh,next,changeState,receive,packet} from "../engine.ts"
import {knowledge} from "../policy.ts"

const model="gpt-6-astra",url=id=>"https://example.org/"+id
const read=id=>({source:"cache",stored:true,sha256:"f".repeat(64),requestedUrl:url(id),url:url(id),fetchedAt:1,expiresAt:0})
const claims=["a","b","c","d"].map(id=>({id,text:id,sources:[url(id)],dependsOn:id==="c"?["b"]:[]}))
const plan=(s,action,props={},j=next(s)[0])=>receive(s,j.id,{value:JSON.stringify({
  action,taskId:"01",summary:"Research "+url("a"),memory:"",ideas:[],agents:[],options:[],files:[],...props
}),input:1,output:2})
function report(s,j,ids,checks=[],confirmed=[]){
 const audit=ids.map(id=>"ok browse "+url(id))
 if(j.checkId)audit.push("ok memory_get proof-"+j.checkId)
 receive(s,j.id,{value:JSON.stringify({status:"result",summary:"test",files:[],checks:["read",...checks],limits:"",confirmed}),
   input:2,output:3,audit,reads:ids.map(read)})
}
function pair(){
 const s=fresh("board","project","main","env","host","Review")
 s.mode="on";s.models=[{id:model,levels:["high"]}]
 changeState(s,change.parse({action:"add",text:"research",id:"1",quality:"research"}),"main",[])
 plan(s,"delegate",{agents:["researcher","critic"].map(profile=>({role:profile,profile,model,effort:"high",task:"check",independent:profile==="critic"}))})
 for(const j of next(s))report(s,j,j.independent?["c","d"]:["a","b"])
 plan(s,"verify",{claims,reviewBasis:"basis",files:[{name:"report.md",format:"md",content:"draft"}]})
 const first=next(s)[0]
 assert.deepEqual(first.reviewPlan.required,["a","b","c","d"])
 report(s,first,["a","b","c","d"],[],["a","c","d"])
 const updated=structuredClone(claims)
 updated[1].text="corrected"
 plan(s,"verify",{claims:updated,reviewBasis:"basis",files:[{name:"report.md",format:"md",content:"corrected"}]})
 return s
}
test("Selective review · accept a corrected report after restart with new independent signature and intact evidence",()=>{
 const s=JSON.parse(JSON.stringify(pair()))
 const j=next(s)[0],list=knowledge(s,j,[],[])
 const doc=JSON.parse(list.find(x=>x.id==="proof-"+j.checkId).text)
 assert.deepEqual(doc.review.required,["b","c"])
 assert.deepEqual(doc.review.carried,["a","d"])
 assert.equal(doc.versions[url("a")].sha256,read("a").sha256)
 assert.match(packet(s,j,[],"",list),/SCOPE OK/)
 report(s,j,["b","c"],["SCOPE OK","APPROVE "+j.checkId])
 plan(s,"accept",{summary:"@"+j.checkId})
 const proof=s.tasks[0].proof
 assert.equal(proof.verifier,j.id)
 assert.equal(proof.confirmations.length,4)
 assert.deepEqual(proof.confirmations.filter(r=>r.checker===j.id).map(r=>r.id),["b","c"])
})
test("Selective review · no silent carry, no skipped dependent claim, stale approval, or intervening content drift",()=>{
 for(const scenario of ["scope","dependent","stale","refresh"]){
   const s=pair(),j=next(s)[0]
   report(s,j,scenario==="dependent"?["b"]:["b","c"],[scenario==="scope"?"":"SCOPE OK","APPROVE "+(scenario==="stale"?"old":j.checkId)])
   if(scenario==="refresh")s.calls.push({task:"02",id:"other",status:"success",reads:[{...read("a"),source:"refresh",sha256:"a".repeat(64),fetchedAt:50}]})
   assert.throws(()=>plan(s,"accept",{summary:"@"+j.checkId}),/чтения|подтверждения/)
   assert.equal(s.tasks[0].status,"work")
 }
})
test("Selective review · repeated local edits retain original reviewer, including after another rejection",()=>{
 const s=pair(),j=next(s)[0]
 report(s,j,["b","c"],["SCOPE OK"],["a","b","d"])
 const payload=structuredClone(s.tasks[0].draft.payload)
 payload.claims[2].text="another correction"
 plan(s,"verify",payload)
 const last=next(s)[0]
 assert.deepEqual(last.reviewPlan.required,["c"])
 report(s,last,["c"],["SCOPE OK","APPROVE "+last.checkId],["a","b","c","d"])
 plan(s,"accept",{summary:"@"+last.checkId})
 const p=s.tasks[0].proof
 assert.equal(p.confirmations.length,4)
 assert.equal(new Set(p.confirmations.map(r=>r.checker)).size,3)
})
test("Live output schemas require all properties including claim IDs, dependencies and explicit confirmations",()=>{
 function check(object){
   if(object.properties)assert.deepEqual(object.required,Object.keys(object.properties))
   for(const entry of Object.values(object))if(entry&&typeof entry==="object")check(entry)
 }
 for(const schema of [liveDecision,liveAnswer])check(z.toJSONSchema(schema))
})
