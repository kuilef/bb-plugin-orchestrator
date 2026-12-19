import { defineRpcContract } from "@get-bb/plugin-sdk"
import { z } from "zod"

export const profile=z.enum(["reader","developer","analyst","researcher","scientist","critic"])
export const quality=z.enum(["auto","code","analysis","research","science","independent"])
export const limits=z.object({
  calls:z.number().int().nonnegative(),parallel:z.number().int().nonnegative(),cards:z.number().int().positive().optional(),
  until:z.number().int().nonnegative(),web:z.boolean(),shell:z.boolean(),projectFiles:z.boolean()
})
export const specialist = z.object({
  role:z.string(), task:z.string(), model:z.string(), effort:z.enum(["low","medium","high","xhigh"]),
  independent:z.boolean(),profile
})
export const file = z.object({name:z.string(),format:z.enum(["md","txt","csv","json","py","js","ts","css","html","sql"]),content:z.string()})
export const kinds=z.enum(["decision","fact","hypothesis","evidence","paper","component","negative","question","lesson","method","error"])
export const recordSchema=z.object({kind:kinds,key:z.string(),text:z.string(),source:z.string(),replaces:z.array(z.string())})
const claim=z.object({text:z.string(),sources:z.array(z.string())})
const linkedClaim=claim.extend({id:z.string(),dependsOn:z.array(z.string())})
const extra={
  knowledge:z.array(recordSchema),
  subtasks:z.array(z.object({title:z.string(),note:z.string(),quality})),
  claims:z.array(linkedClaim),reviewBasis:z.string(),
  dispute:z.string(),resolution:z.string(),maintenance:z.boolean(),goalReached:z.boolean()
}
const core=z.object({
  action:z.enum(["delegate","verify","accept","ask","blocked","workspace","split"]),
  taskId:z.string(), summary:z.string(), agents:z.array(specialist),
  options:z.array(z.string()), files:z.array(file), memory:z.string(), ideas:z.array(z.string())
})
export const liveDecision=core.extend({...extra,memoryUsed:z.array(z.string())})
export const decision=core.merge(z.object({...extra,claims:z.array(claim.extend({id:z.string().optional(),dependsOn:z.array(z.string()).optional()}))}).partial())
export const answer = z.object({
  status:z.enum(["result","request","blocked"]), summary:z.string(),
  confirmed:z.array(z.string()).optional(),checks:z.array(z.string()), limits:z.string(), files:z.array(file),objection:z.string().optional()
})
export const liveAnswer=answer.extend({confirmed:z.array(z.string()),objection:z.string(),memoryUsed:z.array(z.string())})
export const item=z.object({id:z.string(),name:z.string(),text:z.string(),source:z.string(),version:z.number(),at:z.number()})
export const documentRead=z.object({
 url:z.string().max(2000),requestedUrl:z.string().max(1500),sha256:z.string().regex(/^[0-9a-f]{64}$/),
 source:z.enum(["network","refresh","cache","snapshot"]),stored:z.boolean(),
 fetchedAt:z.number().int().nonnegative(),expiresAt:z.number().int().nonnegative()
})
export type DocumentRead=z.infer<typeof documentRead>
export const deniedOperation=z.enum(["command_execution","file_change","collab_tool_call","external_mcp","ungranted_mcp","web_search"])
export const runResult=z.object({reads:z.array(documentRead).optional(),value:z.string(),input:z.number(),output:z.number(),audit:z.array(z.string()).optional(),
  rejected:deniedOperation.optional()})
export const execution=z.object({
 id:z.string().uuid(),library:z.string().regex(/^[0-9a-f]{64}$/).optional(),profile,web:z.boolean(),shell:z.boolean(),project:z.string(),entries:z.array(item),fixture:z.boolean(),
 prompt:z.string(),model:z.string().regex(/^gpt-[a-z0-9.-]+$/),effort:z.enum(["low","medium","high","xhigh"]),coordinator:z.boolean()
})
export const hostContract=defineRpcContract({
  infer:{input:execution,output:runResult},
  inspect:{input:z.object({id:z.string().uuid()}),output:z.object({status:z.enum(["live","done","missing","uncertain","failed"]),result:runResult.optional(),pulse:z.number().optional(),failure:z.enum(["transient","context","quota"]).optional()})},
  release:{input:z.object({id:z.string().uuid()}),output:z.boolean()},
  remember:{input:z.object({thread:z.string().regex(/^thr_[a-zA-Z0-9_-]+$/),project:z.string().regex(/^proj_[a-zA-Z0-9_-]+$/),name:z.string().regex(/^[a-z0-9-]{1,80}$/),text:z.string().min(1).max(16000)}),output:z.string()}
})
export const change = z.object({
  id:z.string().min(1).max(100),
  action:z.enum(["enable","disable","pause","resume","add","answer","retry","stop","auto","bridge","guide","remember","share","removeRule","grant","promote","demo","demoNext","configure","publish","lab","labCode","revise","maintain","reports","withdraw","reconsider","reopen"]),
  target:z.string().max(100).default(""), text:z.string().trim().max(32000).default(""),
  kind:kinds.optional(),subject:z.string().max(180).optional(),minutes:z.number().int().min(5).max(10080).optional(),
  limits:limits.optional(),quality:quality.optional(),requiredReview:z.boolean().optional(),
  requires:z.enum(["","md","json","csv","txt"]).optional(),after:z.string().regex(/^\d{0,10}$/).optional(),
  note:z.string().trim().max(32000).default("")
}).strict()
export const rpcContract=defineRpcContract({
  connect:{input:z.object({threadId:z.string().min(1).max(128)}),output:z.string()},
  acknowledge:{input:z.object({threadId:z.string().min(1).max(128),sequence:z.number().int().positive()}),output:z.string()},
  memory:{input:z.object({threadId:z.string()}),output:z.array(item)},
  read:{input:z.object({threadId:z.string().max(128),demo:z.boolean().optional(),lab:z.boolean().optional()}),output:z.string()},
  update:{input:z.object({threadId:z.string().max(128),demo:z.boolean().optional(),lab:z.boolean().optional(),change}),output:z.string()},
  badge:{input:z.object({threadId:z.string().max(128)}),output:z.string()},
  list:{input:z.null(),output:z.array(z.object({id:z.string(),name:z.string(),owner:z.string(),mode:z.string()}))}
})
