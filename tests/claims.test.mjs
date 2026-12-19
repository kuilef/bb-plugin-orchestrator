import {test} from "node:test"
import assert from "node:assert/strict"
import {recordChecks,planReview,checkGraph} from "../claim-review.ts"
function reviewFixture(){
 const claims=["a","b","c","d"].map((id,i)=>({id,text:id,sources:[u],dependsOn:i===1?["a"]:i===2?["b"]:[]}))
 const first={seal:{hash:"abc",inputs:"inputs",claims},payload:{files:[],summary:"summary",reviewBasis:"method"}}
 const prev={...checker,answer:{...checker.answer,confirmed:["a","b","c","d"]},reviewPlan:planReview(first,undefined,[]),confirmations:[]}
 prev.confirmations=recordChecks(first,prev)
 const next=structuredClone(first)
 next.seal.hash="def"
 return {first,prev,next}
}
test("Diff · changed claims invalidate their transitive dependents, preserve unrelated checks",()=>{
 const {prev,next}=reviewFixture()
 next.seal.claims.reverse()
 next.seal.claims.at(-1).text="correction"
 const p=planReview(next,prev,[prev])
 assert.deepEqual(p.changed,["a"])
 assert.deepEqual(p.affected,["b","c"])
 assert.deepEqual(p.carried.map(x=>x.id),["d"])
 assert.deepEqual(p.required,["c","b","a"])
 next.seal.claims.shift()
 next.seal.claims.push({id:"e",text:"extra",sources:[v],dependsOn:[]})
 const p2=planReview(next,prev,[prev])
 assert.deepEqual(p2.removed,["d"])
 assert.deepEqual(p2.added,["e"])
 assert.equal(p2.carried.length,0)
})
test("Diff · reset on input, summary, methodology, evidence change, stale or partial checks",()=>{
 for(const change of [(p,d)=>d.seal.inputs="other",(p,d)=>d.payload.summary="different",(p,d)=>d.payload.reviewBasis="different",
   (p,d)=>d.payload.files=[{name:"dataset.csv",format:"csv",content:"1"}],
   (p,d)=>p.confirmations.forEach(r=>r.evidence=[{...receipt,expiresAt:20}]),
   (p,d)=>p.confirmations.forEach(r=>r.evidence=[]),
   (p,d)=>p.reads=[{...receipt,sha256:"b".repeat(64),fetchedAt:30}],
   (p,d)=>p.status="error"]){
   const {next,prev}=structuredClone(reviewFixture())
   change(prev,next)
   assert.equal(planReview(next,prev,[prev],100).required.length,4)
 }
})
test("Diff · malformed dependency graphs rejected, old reports use full review",()=>{
 const c=(id,...dependsOn)=>({id,dependsOn})
 for(const bad of [[c("a","b")],[c("a","a")],[c("x"),c("x")],[c("x","y"),c("y","x")]])assert.throws(()=>checkGraph(bad))
 assert.equal(checkGraph([{text:"legacy"}]),false)
})
const u="https://example.org/report#page=1"
const v="https://example.org/report#page=2"
const draft={seal:{hash:"abc",claims:[{id:"a",text:"one",sources:[u],dependsOn:[]},{id:"b",text:"two",sources:[v],dependsOn:["a"]}]}}
const receipt={url:u,requestedUrl:u,source:"cache",stored:true,sha256:"a".repeat(64),fetchedAt:1,expiresAt:0}
const checker={checkId:"abc",id:"critic",profile:"critic",independent:true,status:"success",
 answer:{status:"result",confirmed:["a","b"],checks:[],objection:"b is wrong"},
 audit:["ok memory_get proof-abc","ok browse "+u],reads:[receipt]}
test("Claim receipts · partial rejection records only independently opened pages with correct version",()=>{
 const rows=recordChecks(draft,checker)
 assert.deepEqual(rows.map(r=>r.id),["a"])
 assert.deepEqual(rows[0].evidence,[receipt])
 assert.equal(rows[0].checker,"critic")
 for(const patch of [{independent:false},{profile:"researcher"},{status:"cancelled"},{reads:[]},{checkId:"old"},{audit:["ok browse "+u]},{answer:{...checker.answer,confirmed:[]}}])
   assert.deepEqual(recordChecks(draft,{...checker,...patch}),[])
})
