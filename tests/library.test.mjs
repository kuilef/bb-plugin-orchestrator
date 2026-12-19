import {test} from "node:test"
import assert from "node:assert/strict"
import {libraryStats} from "../insights.ts"
import {capabilities} from "../policy.ts"

test("Library · shared within project, isolated personal boards, no access for offline roles",()=>{
 const scope=(project,key,profile="researcher")=>capabilities({project,key},{profile},"").library
 assert.equal(scope("p","a"),scope("p","b"))
 assert.notEqual(scope("p","a"),scope("q","a"))
 assert.notEqual(scope("proj_personal","a"),scope("proj_personal","b"))
 assert.equal(scope("p","a","reader"),undefined)
})
test("Library · counts reads separately from repeated addresses and ignores unmetered history",()=>{
 const s={tasks:[{id:"1",quality:"science"},{id:"2"}],calls:[
  {task:"1",audit:["ok browse https://old"]},
  {task:"1",reads:["network","cache","snapshot","refresh"].map((source,i)=>({source,url:"https://a/#page="+i}))},
  {task:"2",reads:[{source:"cache",url:"https://b/"}]}]}
 assert.deepEqual(libraryStats(s,"science"),{total:4,repeats:3,saved:2,percent:50,network:1,refresh:1,cache:1,snapshot:1})
 assert.equal(libraryStats(s).percent,60)
 assert.equal(libraryStats(s,"research").total,0)
})
