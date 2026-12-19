import {test} from "node:test"
import assert from "node:assert/strict"
import {fresh,changeState,next,receive,fail,retryFailure,recover,packet} from "../engine.ts"
import {change} from "../contract.ts"
import {defaults,knowledge} from "../policy.ts"
import {graph} from "../insights.ts"

const model="gpt-6.3-astra"
let seq=0
const act=(s,action,text="",target="",options={})=>changeState(s,change.parse({id:String(++seq),action,text,target,...options}),s.thread,[])
function board(n,limits={}){
  const s=fresh("key","project","thread","env","host","Parallel")
  s.models=[{id:model,levels:["high"]}]
  act(s,"enable")
  if(Object.keys(limits).length)act(s,"configure","","",{limits:{...defaults,...limits}})
  for(let i=1;i<=n;i++)act(s,"add","card "+i)
  return s
}
const reply=(s,j,data)=>receive(s,j.id,{value:JSON.stringify(data),input:1,output:1})
const decision=(s,j,taskId,agents=[])=>reply(s,j,{taskId,action:agents.length?"delegate":"accept",agents,summary:"done "+taskId,options:[],files:[],ideas:[],memory:""})
const complete=(s,j)=>reply(s,j,{status:"result",summary:"report "+j.task,checks:["ok"],files:[],limits:""})
const brief=(s,j)=>JSON.parse(packet(s,j,[],"").split("\n").at(-1))
function launch(s,id,n=1){
  const [j]=next(s)
  assert.ok(j?.owner&&!j.task)
  assert.ok(brief(s,j).backlog.some(t=>t.id===id))
  decision(s,j,id,Array.from({length:n},(_,k)=>({role:"reader "+k,task:"read",independent:false,profile:"reader",model,effort:"high"})))
  return next(s)
}

test("Rejected reports are not evidence. Review sees the reason but never the answer",()=>{
  const s=board(1)
  s.tasks[0].quality="independent"
  const [a,b]=launch(s,"01",2)
  b.independent=true
  complete(s,a)
  receive(s,b.id,{rejected:"external_mcp",value:"hidden payload",input:7,output:8})
  const state=JSON.parse(JSON.stringify(s))
  const [review]=next(state)
  assert.ok(review.owner)
  assert.match(packet(state,review,[],""),/external_mcp/)
  assert.doesNotMatch(JSON.stringify(state),/hidden payload/)
  assert.throws(()=>decision(state,review,"01"),/независимой проверки/)
})

test("A denied coordinator must not make a decision or retry",()=>{
  const s=board(1)
  const [owner]=next(s)
  receive(s,owner.id,{rejected:"web_search",value:"",input:2,output:1})
  assert.equal(owner.status,"error")
  assert.equal(owner.cause,"permission")
  assert.equal(next(s).length,0)
})

test("03 in progress, 04 and 05 start, 06 waits for 03. Out of order reviews stay local",()=>{
  const s=board(5)
  act(s,"add","wait","",{after:"03"})
  const [a]=launch(s,"03")
  const [b]=launch(s,"04")
  const [c]=launch(s,"05")
  assert.equal(next(s).length,0)
  assert.deepEqual(graph(s).ready.map(t=>t.id),["01","02"])
  assert.equal(brief(s,a).source.title,"card 3")
  assert.equal(brief(s,c).source.title,"card 5")
  complete(s,b)
  const [review]=next(s)
  assert.equal(review.task,"04")
  assert.deepEqual(brief(s,review).attempts.filter(x=>x.report).map(x=>x.report.summary),["report 04"])
  assert.ok(!knowledge(s,a,[],[]).some(x=>x.id==="report-"+b.id))
  assert.throws(()=>decision(s,review,"03"),/решение/)
  complete(s,c)
  assert.equal(next(s).length,0)
  decision(s,review,"04")
  decision(s,next(s)[0],"05")
  assert.equal(graph(s).unmet.get("06").length,1)
  complete(s,a)
  decision(s,next(s)[0],"03")
  assert.ok(graph(s).ready.some(t=>t.id==="06"))
  assert.deepEqual(s.tasks.slice(2,5).map(t=>t.result),["done 03","done 04","done 05"])
})

test("defaults allow six workers, reuse each free slot, respect a lower legacy limit",()=>{
  const s=board(4)
  const group=launch(s,"01",7)
  assert.equal(group.length,6)
  assert.equal(next(s).length,0)
  complete(s,group[2])
  const refill=next(s)
  assert.equal(refill.length,1)
  assert.equal(refill[0].task,"01")
  assert.equal(s.calls.filter(c=>c.status==="running").length,6)
  const old=board(3)
  old.bounds={parallel:1,calls:0,until:0,web:true,shell:true,projectFiles:false}
  old.active="01"
  const [worker]=launch(old,"01")
  assert.equal(next(old).length,0)
  complete(old,worker)
  decision(old,next(old)[0],"01")
  assert.equal(launch(old,"02").length,1)
})

test("stopping one card, pausing the board and a late response cannot affect its neighbour",()=>{
  const s=board(3,{cards:2})
  const [a]=launch(s,"01"),[b]=launch(s,"02")
  assert.equal(next(s).length,0)
  act(s,"pause")
  act(s,"stop","","01")
  complete(s,a)
  assert.equal(a.status,"cancelled")
  assert.equal(b.status,"running")
  complete(s,b)
  assert.equal(next(s).length,0)
  act(s,"resume")
  decision(s,next(s)[0],"02")
  assert.equal(launch(s,"03").length,1)
})

test("a deferred worker and a failed card do not suspend other reviews or duplicate a retry",()=>{
  const s=board(3)
  const [a,b]=launch(s,"01",2),[c]=launch(s,"02"),[d]=launch(s,"03")
  assert.ok(retryFailure(s,a.id,"transient"))
  complete(s,b)
  fail(s,c.id,"Исход попытки не подтверждён")
  complete(s,d)
  decision(s,next(s)[0],"03")
  assert.equal(next(s).length,0)
  s.tasks[0].retryAt=Date.now()-1
  const [retry]=next(s)
  assert.equal(retry.retryOf,a.id)
  assert.equal(next(s).length,0)
  complete(s,retry)
  decision(s,next(s)[0],"01")
  assert.deepEqual(s.tasks.map(t=>t.status),["done","blocked","done"])
})

test("reserve acceptance before opening another card under a shared call cap",()=>{
  const s=board(3,{calls:3})
  const [a]=launch(s,"01")
  assert.equal(next(s).length,0)
  assert.equal(s.hold,"")
  complete(s,a)
  decision(s,next(s)[0],"01")
  assert.equal(next(s).length,0)
  assert.equal(s.spent,3)
  assert.match(s.hold,/лимит/)
})

test("a missing attempt is reissued alone while a different card remains live",()=>{
  const s=board(3)
  const [a]=launch(s,"01"),[b]=launch(s,"02")
  const after=JSON.parse(JSON.stringify(s))
  recover(after,b.id)
  const [replacement]=next(after)
  assert.equal(replacement.task,"02")
  assert.notEqual(replacement.id,b.id)
  complete(after,b)
  assert.equal(after.calls.find(j=>j.id===a.id).status,"running")
  complete(after,replacement)
  decision(after,next(after)[0],"02")
  assert.equal(after.tasks[0].status,"work")
})

test("a delayed retry cannot take the last card slot while Astra is choosing a new card",()=>{
  const s=board(3,{cards:2})
  const [a]=launch(s,"01")
  launch(s,"02")
  assert.ok(retryFailure(s,a.id,"transient"))
  const [planner]=next(s)
  assert.deepEqual(planner.candidates,["03"])
  s.tasks[0].retryAt=Date.now()-1
  assert.deepEqual(next(s),[])
  decision(s,planner,"03")
  assert.equal(next(s)[0].retryOf,a.id)
})

test("mixed dependency chains finish under both limits with repeated SQLite-style snapshots",()=>{
  let s=board(0)
  for(let i=1;i<=30;i++)act(s,"add","item "+i,"",{after:i>5?String(i-5).padStart(2,"0"):""})
  let peakWorkers=0,peakCards=0
  for(let tick=0;tick<500&&!s.tasks.every(t=>t.status==="done");tick++){
    if(tick%7===0)s=JSON.parse(JSON.stringify(s))
    const started=next(s)
    const live=s.calls.filter(j=>j.status==="running")
    const workers=live.filter(j=>!j.owner)
    const cards=s.tasks.filter(t=>t.status==="work")
    assert.ok(live.length-workers.length<=1&&workers.length<=6&&cards.length<=3)
    peakWorkers=Math.max(peakWorkers,workers.length)
    peakCards=Math.max(peakCards,cards.length)
    const owner=live.find(j=>j.owner)
    if(owner){
      if(owner.task){
        assert.ok(!workers.some(j=>j.task===owner.task))
        decision(s,owner,owner.task)
      }else{
        const card=brief(s,owner).backlog[0]
        if(card.after)assert.equal(s.tasks.find(t=>t.id===card.after).status,"done")
        decision(s,owner,card.id,[1,2].map(k=>({role:"reader "+k,task:"read",independent:false,profile:"reader",model,effort:"high"})))
      }
    }else if(!started.length){
      assert.ok(workers.length)
      complete(s,workers[tick%workers.length])
    }
  }
  assert.deepEqual([peakCards,peakWorkers,s.spent],[3,6,120])
  assert.ok(s.tasks.every(t=>t.status==="done"&&t.result==="done "+t.id))
})
