import {cliCommand,defineCli,type BbPluginApi} from "@get-bb/plugin-sdk"
import {connections,queueInput,agentGuidance,activationGuidance,canLink,type Channel} from "./connection.ts"
import type {z} from "zod"
import { randomUUID } from "node:crypto"
import { rpcContract,hostContract,change } from "./contract.ts"
import {type State, type Change, type Note,available,handoff,changeState,fail,fresh,log,next,packet,receive,recover,workNeeded,canSchedule,reserved} from "./engine.ts"
import {graph,summaryOfWaits,causes} from "./insights.ts"
import {retryFailure} from "./engine.ts"
import { EvidenceMissing,digest,capabilities,checkBounds,knowledge,scoped,directory,memoryName,type Report } from "./policy.ts"
import {availableMemory,syncCopies,retrieval,bulletin,record} from "./knowledge.ts"
import { workerInstructions } from "./worker.ts"
import {userActivation,visibleRequest} from "./activation.ts"

export default function plugin(bb:BbPluginApi){
  const db=bb.storage.database()
  bb.storage.migrate(db,[
    "CREATE TABLE boards (id TEXT PRIMARY KEY, value TEXT NOT NULL, ready INTEGER NOT NULL)",
    "CREATE TABLE methods (id INTEGER PRIMARY KEY, value TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS project_cache (board TEXT PRIMARY KEY, entries TEXT NOT NULL)"
  ])
  const host=bb.hosts.experimental_client({contract:hostContract})
  const get=(id:string):State|undefined=>{
    const row=db.prepare("SELECT value FROM boards WHERE id=?").get(id) as {value:string}|undefined
    return row?JSON.parse(row.value):undefined
  }
  const methods=():Note[]=>JSON.parse((db.prepare("SELECT value FROM methods WHERE id=1").get() as {value:string}|undefined)?.value||"[]")
  function put(s:State){
    s.rev++
    db.prepare("INSERT OR REPLACE INTO boards VALUES (?,?,?)").run(s.key,JSON.stringify(s),Number(workNeeded(s)||s.mode==="on"&&!s.hold&&(!!s.deferred||s.tasks.some(t=>t.status==="backlog"&&!!t.retryAt))))
  }
  function edit(id:string,fn:(s:State)=>void){
    const result=db.transaction(()=>{
      const s=get(id);if(!s)throw Error("Проект не найден")
      fn(s);put(s);return s
    })()
    bb.realtime.publish("queue",{revision:result.rev})
    return result
  }
  const scope=(project:string,thread:string,demo=false)=>(demo?"demo:"+thread:project==="proj_personal"?"personal:"+thread:"project:"+project)
  async function lookup(threadId:string,demo=false,lab=false){
    if(lab)demo=true
    const t=await bb.sdk.threads.get({threadId})
    if(!t.environmentId||t.archivedAt||t.deletedAt)throw Error("Откройте активный диалог с рабочей папкой")
    if(t.providerId!=="codex")throw Error("Выберите диалог Codex")
    const env=await bb.sdk.environments.get({environmentId:t.environmentId})
    const key=lab?"lab:"+threadId:scope(t.projectId,threadId,demo)
    return fresh(key,t.projectId,threadId,t.environmentId,env.hostId,lab?"Стенд инструментов":demo?"Проверка на вымышленных данных":t.title||"Новый проект",demo)
  }
  const links=connections(bb,get,edit)
  // A first dispatch may not have a workspace yet. Keep only the intent
  // until BB resolves the turn, never the prompt or attachments.
  const activation=new Map<string,{project:string;at:number}>()
  bb.experimental_hooks?.on("message.dispatch",ctx=>{
    const now=Date.now()
    for(const [id,a] of activation)if(now-a.at>120_000)activation.delete(id)
    activation.delete(ctx.thread.id)
    if(userActivation(ctx))activation.set(ctx.thread.id,{project:ctx.thread.projectId,at:now})
    return {action:"proceed"}
  })
  function activate(blank:State){
    const intent=activation.get(blank.thread)
    if(!intent||intent.project!==blank.project||Date.now()-intent.at>120_000)return
    activation.delete(blank.thread)
    const state=get(blank.key)??blank
    // Never steal a running board, resume a pause, or reset a verified link.
    if(state.mode!=="off")return
    applyChange(state,blank,change.parse({action:"enable",id:randomUUID()}))
    links.reset(state.key)
    bb.realtime.publish("queue",{revision:state.rev})
  }
  // Steers can join a running provider without a new configure callback.
  // Check the accepted user input before acting on a dispatch attempt.
  async function activateFromEvent(threadId:string){
    const intent=activation.get(threadId)
    if(!intent)return
    const [row]=await bb.sdk.threads.events.list({threadId,types:["client/turn/requested"],order:"desc",limit:1})
    if(row?.type!=="client/turn/requested"||row.createdAt<intent.at||row.data.initiator!=="user"||row.data.senderThreadId||
      row.data.originPluginId||row.data.retryOfRequestId||!visibleRequest(row.data.input))return
    const blank=await lookup(threadId)
    if(activation.get(threadId)===intent)activate(blank)
  }
  const view=(s:State)=>JSON.stringify({state:s,shared:s.demo?[]:methods(),connection:links.details(s)})
  async function bound(threadId:string,projectId?:string){
    const blank=await lookup(threadId)
    const s=get(blank.key)
    if(!s||!canLink(s)||s.thread!==threadId||s.project!==blank.project||
        (projectId!==undefined&&projectId!==s.project)||s.environment!==blank.environment||s.host!==blank.host)
      throw Error("Нет включённой очереди для этого управляющего диалога и окружения")
    return s
  }
  const pending=new Map<string,AbortController>()
  const processing=new Set<string>()
  const executions=new Set<Promise<void>>()
  async function projectMemory(s:State){
    if(s.demo&&!s.fixtureMemory)return []
    if(!bb.sdk.plugins)throw Error("Нет подключения к BB Memory")
    const list=await bb.sdk.plugins.callRpc({pluginId:"memory",method:"listMemories",input:null,outputSchema:directory})
    const entries=scoped(s,list)
    if(!s.demo&&get(s.key))db.prepare("INSERT OR REPLACE INTO project_cache VALUES (?,?)").run(s.key,JSON.stringify(entries))
    return entries
  }
  async function publish(s:State,id:string){
    const n=s.memory.find(note=>note.id===id)
    if(!n||n.contested||s.demo)throw Error("Запись недоступна")
    if(n.bbId)return s
    const name=memoryName(s,id)
    const known=(await projectMemory(s)).find(r=>r.name===name)
    const bbId=known?.id||await host.call("remember",{thread:s.thread,project:s.project,name,text:n.text},{hostId:s.host,timeoutMs:30000})
    return edit(s.key,state=>{
      const entry=state.memory.find(note=>note.id===id)
      if(entry&&!entry.bbId){entry.bbId=bbId;log(state,"Решение опубликовано в BB Memory · "+bbId)}
    })
  }
  function applyChange(state:State,blank:State,c:Change){
    if(c.action==="enable"&&state.mode==="off"){state.host=blank.host;state.environment=blank.environment;state.name=blank.name}
    const shared=methods()
    changeState(state,c,blank.thread,shared)
    if(c.action==="share"||c.action==="removeRule"){
      db.prepare("INSERT OR REPLACE INTO methods VALUES(1,?)").run(JSON.stringify(shared))
    }
    put(state)
  }
  async function update(threadId:string,c:Change,demo=false,lab=false,checked?:State){
    const blank=await lookup(threadId,demo,lab)
    if(c.action==="publish"){
      const state=get(blank.key)
      if(!state||state.thread!==threadId||state.demo)throw Error("Для публикации откройте диалог координатора")
      return view(await publish(state,c.target))
    }
    const s=db.transaction(()=>{
      const state=get(blank.key)||blank
      if(checked&&(!canLink(state)||state.thread!==threadId||state.key!==checked.key||
          state.environment!==blank.environment||state.host!==blank.host||
          (checked.watch?.since&&checked.watch.since!==state.watch?.since)))
        throw Error("Очередь изменилась, повторите status")
      if(state.thread!==threadId&&c.action!=="enable"&&state.mode!=="off")throw Error("Для управления откройте диалог координатора")
      applyChange(state,blank,c)
      return state
    })()
    if(c.action==="disable"||c.action==="enable"){activation.delete(threadId);links.reset(s.key)}
    if(c.action==="stop")for(const j of s.calls)if(j.status==="cancelled")pending.get(j.id)?.abort()
    bb.realtime.publish("queue",{revision:s.rev})
    return view(s)
  }
  bb.rpc.register(rpcContract,{
    connect:async({threadId})=>{
      const s=await bound(threadId)
      await links.connect(s)
      return view(get(s.key)!)
    },
    acknowledge:async({threadId,sequence})=>{
      const s=await bound(threadId)
      return view(edit(s.key,board=>{
        if(!board.watch||board.watch.sequence!==sequence)throw Error("Появились новые события. Обновите доску.")
        board.watch.ack=board.watch.count
        log(board,"Предупреждение о запусках вне очереди прочитано","")
      }))
    },
    memory:async({threadId})=>projectMemory(await lookup(threadId)),
    read:async({threadId,demo,lab})=>{const base=await lookup(threadId,demo,lab);return view(get(base.key)||base)},
    update:({threadId,change,demo,lab})=>update(threadId,change,demo,lab),
    badge:async({threadId})=>{
      const row=db.prepare("SELECT id FROM boards WHERE id NOT LIKE 'demo:%' AND id NOT LIKE 'lab:%' AND json_extract(value,'$.thread')=?").get(threadId) as {id:string}|undefined
      const s=row&&get(row.id)
      if(!s||s.mode==="off")return ""
      const prefix=links.label(s)+" · "
      const attention=summaryOfWaits(s)[0]
      if(attention)return prefix+"№ "+attention.id+(attention.waiting?" · зависят "+attention.waiting:"")+" · "+attention.reason.slice(0,110)
      if(s.hold)return prefix+"Нужна проверка"
      if(s.mode==="paused")return prefix+"На паузе"
      if(s.tasks.some(t=>t.status==="workspace"))return prefix+"Задача в BB"
      const latest=s.bulletins?.at(-1)
      const detail=latest?" · Сводка "+new Date(latest.at).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"})+" · "+latest.note.slice(0,84):""
      return prefix+"В работе "+s.calls.filter(j=>j.status==="running").length+" · принято "+s.tasks.filter(t=>t.status==="done").length+detail
    },
    list:async()=>db.prepare("SELECT id,json_extract(value,'$.name') as name,json_extract(value,'$.thread') as owner,json_extract(value,'$.mode') as mode FROM boards ORDER BY rowid DESC").all() as {id:string,name:string,owner:string,mode:string}[]
  })
  async function queue(input:z.infer<typeof queueInput>,ctx:{threadId:string;projectId?:string},channel:Channel){
    const state=await bound(ctx.threadId,ctx.projectId)
    await links.preflight(state,channel,input.action)
    if(input.action==="claim"||input.action==="deliver"){
      const action=input.action
      let response
      edit(state.key,s=>{
        if(!canLink(s)||s.thread!==ctx.threadId)throw Error("Привязка изменилась")
        response=handoff(s,action,input.target||"",input.note||"",input.text||"")
      })
      return JSON.stringify(action==="claim"?response:{received:true})
    }
    const data=input.action==="status"?get(state.key)!:
      JSON.parse(await update(ctx.threadId,change.parse({...input,id:randomUUID()}),false,false,state)).state as State
    const g=graph(data)
    return JSON.stringify({connection:links.details(data),pending:summaryOfWaits(data).slice(0,10),ready:g.ready.length,mode:data.mode,bridge:data.bridge,bulletin:data.bulletins?.at(-1),rules:data.rules,guide:data.guide?.slice(0,1500),
      hold:data.hold,tasks:data.tasks.filter(t=>!input.target||t.id===input.target).slice(-20).map(t=>({
        id:t.id,title:t.title,status:t.status,step:input.target?t.step:t.step.slice(0,400),
        waiting:g.behind(t.id).length,outdated:t.outdated,proof:t.proof?.hash,options:t.options,files:t.files.map(f=>f.name)}))})
  }
  bb.agents.registerTool({
    name:"orchestrator_queue",
    description:"Очередь Orchestrator. Начни с status для текущего запроса. Действия add, answer, pause, resume, stop. Только для служебного сообщения BB доступны claim и deliver с идентификатором в note.",
    parameters:queueInput,
    execute:(input,ctx)=>queue(input,ctx,"tool")
  })
  // Existing Codex sessions can reach exactly the same service without reloading their tool catalog.
  async function command(ctx:{threadId?:string;projectId?:string},payload?:string,preview=false){
    try{
      if(!ctx.threadId)throw Error("Запустите команду из управляющего диалога BB")
      let input:unknown={action:"status"}
      if(payload!==undefined){
        try{input=JSON.parse(payload)}catch{throw Error("Ожидается одна строка JSON через --payload-stdin")}
      }
      const parsed=queueInput.safeParse(input)
      if(!parsed.success)throw Error("Проверьте поля запроса orchestrator_queue")
      if(preview){
        if(parsed.data.action!=="add")throw Error("Проверить без выполнения можно только add")
        const state=await bound(ctx.threadId,ctx.projectId)
        await links.preflight(state,"cli","add")
        // get returns a detached snapshot. Exercise real validation, never put, publish or schedule it.
        changeState(state,change.parse({...parsed.data,id:randomUUID()}),ctx.threadId,methods())
        return {exitCode:0,stdout:JSON.stringify({valid:true,saved:false,mode:state.mode,channel:"cli"})}
      }
      const result=await queue(parsed.data,{threadId:ctx.threadId,projectId:ctx.projectId},"cli")
      return {exitCode:0,stdout:result}
    }catch(e){return {exitCode:1,stderr:message(e)}}
  }
  const payload={type:"string",required:true,stdin:true,description:"Одна строка JSON по схеме orchestrator_queue, до 16 КиБ через --payload-stdin"} as const
  bb.cli?.register(defineCli({
    name:"orchestrator",summary:"Связь диалога с очередью Orchestrator",
    commands:{
      status:cliCommand({summary:"Проверить канал и прочитать очередь",run:(_,ctx)=>command(ctx)}),
      request:cliCommand({summary:"После status передать один запрос из stdin",options:{payload},
        run:(input,ctx)=>command(ctx,input.options.payload)}),
      check:cliCommand({summary:"Проверить add без записи и запуска",options:{payload},
        run:(input,ctx)=>command(ctx,input.options.payload,true)})
    }
  }))
  bb.agents.configure(ctx=>{
    const key=scope(ctx.project.id,ctx.thread.id)
    if(activation.has(ctx.thread.id)&&ctx.provider.id==="codex"&&ctx.environment&&ctx.host){
      activate(fresh(key,ctx.project.id,ctx.thread.id,ctx.environment.id,ctx.host.id,ctx.thread.title||"Новый проект"))
    }
    const s=get(key)
    if(ctx.provider.id!=="codex")return {tools:[],skills:[]}
    // A running Codex session may retain its original tool catalog and instructions.
    return s&&s.mode!=="off"&&s.thread===ctx.thread.id?
      {tools:["orchestrator_queue"],skills:["orchestrator"],instructions:agentGuidance+" "+activationGuidance}:
      {tools:[],skills:[],instructions:activationGuidance}
  })
  bb.events.on("experimental_thread.events",({thread})=>{
    if(activation.has(thread.id))void activateFromEvent(thread.id).catch(()=>bb.log.warn("Не удалось проверить запрос на включение Orchestrator"))
    const s=get(scope(thread.projectId,thread.id))
    if(s?.thread===thread.id&&canLink(s))void links.scan(s)
  })
  bb.events.on("thread.archived",({thread})=>freeze(thread.id))
  bb.events.on("thread.deleted",({thread})=>freeze(thread.id))
  function freeze(thread:string){
    activation.delete(thread)
    for(const row of db.prepare("SELECT id FROM boards WHERE json_extract(value,'$.thread')=?").all(thread) as {id:string}[]){
      links.reset(row.id)
      edit(row.id,s=>{s.mode="off";log(s,"Диалог координатора закрыт")})
    }
  }
  function accept(key:string,id:string,result:Report){
    return edit(key,s=>{
      const staged:State=JSON.parse(JSON.stringify(s))
      try{receive(staged,id,result);Object.assign(s,staged)}
      catch(e){
        const job=s.calls.find(c=>c.id===id)!
        const attempt=staged.calls.find(c=>c.id===id)!
        job.task=attempt.task;job.revision=attempt.revision;job.dispute=attempt.dispute
        job.input=result.input;job.output=result.output;job.audit=result.audit;job.reads=result.reads
        const t=s.tasks.find(t=>t.id===job.task)
        const problem=message(e)
        if(t&&job.dispute)t.dispute=job.dispute
        const duringReview=t?.status==="work"
        const firstDecision=t?.status==="backlog"
        const rejected=job.owner&&job.status==="running"&&(
          (e instanceof EvidenceMissing&&(firstDecision||duringReview))||
          (duringReview&&/Нет результатов|Нет обязательного|Не пройдена эталонная/.test(problem)))
        if(rejected&&t&&(t.corrections||0)<2){
          t.status="work"
          t.corrections=(t.corrections||0)+1
          job.summary="Приёмка отклонена · "+problem
          job.status="error";job.cause="evidence";job.end=Date.now();job.revision=t.revision
          t.step="На доработке · "+problem;log(s,t.step,t.id)
          if(!s.demo)record(s,{kind:"error",key:"review-"+job.id,text:t.step,replaces:[],source:"Журнал приёмки"},"№ "+t.id)
        }else fail(s,id,problem)
      }
    })
  }
  async function finish(key:string,id:string,response:Report){
    const before=get(key)!
    const state=accept(key,id,response)
    await clean(state,id)
    if(state.calls.find(c=>c.id===id)?.owner&&!state.demo&&state.project!=="proj_personal"&&bb.sdk.plugins){
      for(const n of state.memory.filter(n=>!n.contested&&(!n.kind||["decision","method","lesson","fact"].includes(n.kind))&&!before.memory.some(old=>old.id===n.id))){
        await publish(state,n.id).catch(e=>edit(key,s=>{s.syncError="BB Memory · "+message(e);log(s,s.syncError)}))
      }
    }
  }
  async function clean(s:State,id:string){
    if(s.calls.find(j=>j.id===id)?.status!=="running")await host.call("release",{id},{hostId:s.host,timeoutMs:10000}).catch(()=>false)
  }
  async function failed(s:State,id:string,cause:"quota"|"context"|"transient"){
    await clean(edit(s.key,state=>{
      if(!retryFailure(state,id,cause))fail(state,id,causes[cause]+" · новая автоматическая попытка недоступна")
    }),id)
  }
  async function observe(key:string,signal:AbortSignal){
    const board=get(key)
    if(!board)return
    const watched=board.calls.filter(j=>j.status==="running"&&pending.has(j.id))
    const points=await Promise.all(watched.map(async j=>{
      const snapshot=await host.call("inspect",{id:j.id},{hostId:board.host,signal,timeoutMs:6000}).catch(()=>null)
      return {id:j.id,pulse:snapshot?.pulse,observed:snapshot?.status==="live"||snapshot?.status==="done"}
    }))
    if(signal.aborted||!points.some(p=>watched.some(j=>j.id===p.id&&(p.observed!==j.observed||!!p.pulse&&p.pulse!==j.pulse))))return
    edit(key,s=>{
      for(const point of points){
        const j=s.calls.find(k=>k.id===point.id&&k.status==="running")
        if(!j)continue
        if(point.pulse)j.pulse=point.pulse
        j.observed=point.observed
      }
    })
  }
  async function reconnect(start:State,signal:AbortSignal){
    const running=start.calls.filter(j=>j.status==="running"&&!pending.has(j.id))
    if(!running.length)return
    for(const job of running){
      const now=await host.call("inspect",{id:job.id},{hostId:start.host,signal,timeoutMs:15000})
      if(signal.aborted)return
      if(now.status==="done"&&now.result){
        await finish(start.key,job.id,now.result)
      }else if(now.status==="failed"&&now.failure){
        await failed(start,job.id,now.failure)
      }else if(now.status==="live"&&Date.now()<(job.expires||0)){
        if(now.pulse&&now.pulse!==job.pulse)edit(start.key,s=>{const j=s.calls.find(x=>x.id===job.id);if(j)j.pulse=now.pulse})
        continue // The daemon still owns the attempt. Do not dispatch a second one.
      }else if(now.status==="missing"&&job.expires){
        edit(start.key,s=>recover(s,job.id))
      }else{
        // Retain the claim and audit trail for an uncertain outcome.
        edit(start.key,s=>fail(s,job.id,"Исход попытки не подтверждён. Проверьте историю перед повтором."))
      }
    }
  }
  async function advance(key:string,signal:AbortSignal){
    let start=get(key)
    if(!start)return
    if(start.calls.some(j=>j.status==="running"&&!pending.has(j.id))){
      await reconnect(start,signal)
      start=get(key)
    }
    if(!start||signal.aborted||!workNeeded(start))return
    const handoffReady=start.bridge&&links.details(start)?.connected&&
      start.tasks.some(t=>t.status==="workspace"&&t.handoff?.stage==="pending")&&
      !start.tasks.some(t=>t.status==="workspace"&&["sent","claimed"].includes(t.handoff?.stage||""))
    if(!handoffReady&&!canSchedule(start))return
    const limit=checkBounds(start)
    if(limit){edit(key,s=>{s.hold=limit;log(s,limit)});return}
    const t=await bb.sdk.threads.get({threadId:start.thread})
    if(t.deletedAt||t.archivedAt||t.environmentId!==start.environment||t.projectId!==start.project||t.providerId!=="codex"){
      edit(key,s=>{s.mode="off";s.hold="Диалог изменился. Проверьте привязку."});return
    }
    // Tasks entered on the board are autonomous. A handoff into the conversation needs a checked route.
    const recent=start.quotaAt>Date.now()-60000
    const quota=recent?start.quota:await bb.sdk.system.usageLimits({hostId:start.host,providerId:"codex",refresh:true,signal}).then(r=>{
      const m=r.codex
      return m?.status==="ok"?m.windows.map(w=>({used:w.usedPercent,label:w.label,reset:w.resetsAt})):[]
    }).catch(()=>[])
    if(quota.some(q=>q.used>=100)){
      if(!recent)edit(key,s=>{s.quota=quota;s.quotaAt=Date.now();log(s,"Квота исчерпана. Ожидание обновления.")})
      return
    }
    const models=recent&&start.models.length?start.models:await bb.sdk.providers.models({environmentId:start.environment,providerId:"codex",signal}).then(r=>r.models
      .filter(m=>/^gpt-[0-9.]+-(astra|sol|terra|luna)$/.test(m.id)).map(m=>({id:m.id,levels:m.supportedReasoningEfforts.map(e=>e.reasoningEffort).filter(l=>["low","medium","high","xhigh"].includes(l))})))
    if(signal.aborted)return
    const waiting=start.tasks.find(t=>t.status==="workspace"&&t.handoff?.stage==="pending")
    if(waiting&&handoffReady&&!checkBounds(start,reserved(start)+1)){
      const model=available(models,"astra")
      if(!model)throw Error("Astra недоступна")
      const keyId=waiting.handoff!.key
      let send=false
      edit(key,s=>{
        const task=s.tasks.find(t=>t.id===waiting.id)
        if(!links.details(s)?.connected||s.thread!==start.thread||!s.bridge||s.mode!=="on"||s.hold||s.demo||task?.status!=="workspace"||task.handoff?.key!==keyId||task.handoff.stage!=="pending")return
        if(checkBounds(s,reserved(s)+1))return
        s.spent++
        task.handoff.stage="sent";s.quota=quota;s.models=models;s.quotaAt=Date.now()
        task.step="Запрос направлен координатору BB. Повторная отправка отключена."
        log(s,task.step,task.id);send=true
      })
      if(!send)return
      // Only a fixed instruction and identifiers reach the owning chat. No data from a worker.
      try{
        await bb.sdk.threads.send({threadId:start.thread,mode:"queue-if-active",model:model.id,
          input:[{type:"text",mentions:[],text:"[Orchestrator · BB] Сначала status через orchestrator_queue или bb orchestrator status. Затем тем же каналом (для CLI bb orchestrator request --payload-stdin с JSON через стандартный ввод) проверь поручение, action=claim, target="+waiting.id+", note="+keyId+". При отказе ничего не выполняй. Следуй навыку orchestrator. Верни отчёт через deliver с теми же target и note. Не добавляй задачу."}]})
      }catch(e){
        edit(key,s=>{
          const t=s.tasks.find(a=>a.id===waiting.id)
          if(t?.status==="workspace"&&t.handoff?.key===keyId&&t.handoff.stage==="sent"){
            t.status="blocked";t.step="Сверьте диалог перед повтором · "+message(e);log(s,t.step,t.id)
          }
        })
      }
      return
    }
    if(!canSchedule(start))return
    const env=await bb.sdk.environments.get({environmentId:start.environment})
    if(env.hostId!==start.host)throw Error("Изменился компьютер проекта")
    const external=await projectMemory(start).catch(e=>{
      const error="BB Memory недоступна · "+message(e)
      if(start.syncError!==error)edit(key,s=>{s.syncError=error;log(s,error)})
      return null
    })
    const cached=!external&&!start.demo?db.prepare("SELECT entries FROM project_cache WHERE board=?").get(start.key) as {entries:string}|undefined:undefined
    const offline:ReturnType<typeof scoped>=cached?JSON.parse(cached.entries):[]
    if(!external&&start.fixtureMemory)throw Error("Ожидается временная запись BB Memory")
    if(external&&start.syncError?.startsWith("BB Memory недоступна"))edit(key,s=>{s.syncError=""})
    const ids:string[]=[]
    const snapshot=edit(key,s=>{
      if(signal.aborted||s.thread!==start.thread||!workNeeded(s))return
      if(external)syncCopies(s,external)
      s.models=models;s.quota=quota;if(!recent)s.quotaAt=Date.now()
      for(const job of next(s)){
        const list=retrieval(s,job,knowledge(s,job,s.demo?[]:methods(),availableMemory(s,external,offline)))
        job.contextHash=digest(list.map(e=>[e.id,e.version,e.at,digest(e.text)]))
        job.contextIds=list.slice(0,6).map(n=>n.id)
        ids.push(job.id)
      }
    })
    const shared=snapshot.demo?[]:methods()
    // Release the board lock after dispatch. Keep each attempt owned and
    // cancellable until its result has been committed or the service stops.
    async function execute(id:string){
      const job=snapshot.calls.find(j=>j.id===id)!
      const controller=new AbortController();pending.set(id,controller)
      const cancel=()=>controller.abort()
      signal.addEventListener("abort",cancel,{once:true})
      try{
        const entries=retrieval(snapshot,job,knowledge(snapshot,job,shared,availableMemory(snapshot,external,offline)))
        const request={...capabilities(snapshot,job,env.path||""),prompt:packet(snapshot,job,shared,workerInstructions,entries),
          entries,model:job.model,effort:job.effort,coordinator:job.owner}
        const result=await host.call("infer",request,{hostId:snapshot.host,signal:controller.signal,timeoutMs:1800000})
        if(!signal.aborted)await finish(key,id,result)
      }catch(e){
        if(!signal.aborted){
          const s=get(key)!
          if(s.calls.some(j=>j.id===id&&j.status==="running")){
            const status=await host.call("inspect",{id},{hostId:s.host,timeoutMs:10000}).catch(()=>null)
            if(status?.status==="done"&&status.result)await finish(key,id,status.result)
            else if(status?.status==="failed"&&status.failure)await failed(s,id,status.failure)
            else if(status?.status!=="live"){
              const uncertain=!status||status.status==="uncertain"
              const stopped=edit(key,s=>fail(s,id,(uncertain?"Исход попытки не подтверждён. Сверьте журнал. ":"")+message(e)))
              if(!uncertain)await clean(stopped,id)
            }
          }else await clean(s,id)
        }
      }finally{pending.delete(id);signal.removeEventListener("abort",cancel)}
    }
    for(const id of ids){
      const run=execute(id).catch(e=>{
        if(!signal.aborted)edit(key,s=>{s.hold=message(e);log(s,s.hold)})
      }).finally(()=>executions.delete(run))
      executions.add(run)
    }
  }
  function message(e:unknown){return (e instanceof Error?e.message:String(e)).slice(0,650)}
  bb.background.service("queue",{
    async start(signal){
      for(const row of db.prepare("SELECT id FROM boards WHERE EXISTS (SELECT 1 FROM json_each(boards.value,'$.calls') WHERE json_extract(value,'$.status')='running')").all() as {id:string}[]){
        await reconnect(get(row.id)!,signal).catch(e=>edit(row.id,s=>{s.hold=message(e);log(s,s.hold)}))
      }
      const active=new Set<Promise<void>>()
      let lastCheck=0,lastObservation=0
      const watching=new Set<string>()
      while(!signal.aborted){
        if(Date.now()-lastObservation>15000){
          lastObservation=Date.now()
          for(const {id} of db.prepare("SELECT id FROM boards WHERE json_extract(value,'$.mode')!='off' AND json_extract(value,'$.demo')=0").all() as {id:string}[]){
            const job=links.scan(get(id)!).finally(()=>active.delete(job))
            active.add(job)
          }
          for(const {id} of db.prepare("SELECT id FROM boards WHERE EXISTS (SELECT 1 FROM json_each(boards.value,'$.calls') WHERE json_extract(value,'$.status')='running')").all() as {id:string}[])if(!watching.has(id)){
            watching.add(id)
            const probe=observe(id,signal).catch(()=>{}).finally(()=>{watching.delete(id);active.delete(probe)})
            active.add(probe)
          }
        }
        if(Date.now()-lastCheck>30000){
          lastCheck=Date.now()
          for(const {id} of db.prepare("SELECT id FROM boards WHERE ready=1").all() as {id:string}[]){
            const s=get(id)!
            if(!s.demo&&s.tasks.length&&Date.now()-(s.bulletins?.at(-1)?.at||s.tasks[0].created)>=(s.reportMinutes||60)*60000)edit(id,s=>bulletin(s))
          }
        }
        for(const {id} of db.prepare("SELECT id FROM boards WHERE ready=1").all() as {id:string}[]){
          if(processing.has(id))continue
          processing.add(id)
          const job=advance(id,signal).catch(e=>{if(!signal.aborted)edit(id,s=>{s.hold=message(e);log(s,s.hold)})})
            .finally(()=>{processing.delete(id);active.delete(job)})
          active.add(job)
        }
        await new Promise(r=>setTimeout(r,1200))
      }
      await Promise.allSettled(active)
      await Promise.allSettled(executions)
    }
  })
}
