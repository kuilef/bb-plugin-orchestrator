import type {BbPluginApi} from "@get-bb/plugin-sdk"
import {z} from "zod"
import {log,type State} from "./engine.ts"

export const queueInput=z.object({
  action:z.enum(["status","add","answer","pause","resume","stop","claim","deliver"]),
  target:z.string().max(100).optional(),text:z.string().max(32000).optional(),note:z.string().max(32000).optional(),
  quality:z.enum(["auto","code","analysis","research","science","independent"]).optional(),
  after:z.string().regex(/^\d{0,10}$/).optional(),requires:z.enum(["md","csv","txt","json"]).optional()
}).strict()
export type Channel="tool"|"cli"
type Link={channel:Channel;at:number;turn:number}
type Runtime={
  binding:string;verified?:Link;promptAt?:number;failure?:string;turn?:number
  observed?:number;checked?:number;watchError?:string;scanning?:boolean
}
const freshness=10*60_000, timeout=2*60_000
const owner=(s:State)=>[s.thread,s.environment,s.host,s.watch?.since||0].join("/")
export const canLink=(s:State)=>!s.demo&&s.mode!=="off"
export const connectPrompt="[Orchestrator · Проверка связи] Это проверка канала без задания. Вызови orchestrator_queue с action=status. Если такого инструмента нет, выполни bb orchestrator status в этом диалоге (в Windows при отсутствии bb на PATH используй & \"$env:BB_DATA_DIR\\bin\\bb.cmd\" orchestrator status). При ошибке сообщи её. Не добавляй задачи и не запускай агентов. Ответь кратко, какой канал проверен."
export const agentGuidance="Режим Orchestrator. Перед КАЖДЫМ поручением в этом диалоге выполни orchestrator_queue action=status. При отсутствии инструмента используй bb orchestrator status и bb orchestrator request --payload-stdin с одной строкой JSON той же схемы через стандартный ввод. Проверь ответ и существующие карточки до add. При отсутствии обоих каналов сообщи о проблеме и укажи Оркестратор → Канбан. Не запускай подагентов, workflows или сторонних исполнителей вне очереди. Справочные вопросы не добавляй. Служебные сообщения обрабатывай по навыку orchestrator."

export const activationGuidance="Только при прямой просьбе включить Orchestrator проверь результат через orchestrator_queue action=status или bb orchestrator status. Сообщи фактический режим и связь. Само включение не добавляй как задачу. Отдельное поручение из того же сообщения передай один раз после status через тот же канал. При паузе не возобновляй работу автоматически."

// Evidence of a working channel belongs to this plugin instance, never to a stored on/off flag.
export function connections(bb:BbPluginApi,get:(key:string)=>State|undefined,edit:(key:string,fn:(s:State)=>void)=>State){
  const live=new Map<string,Runtime>()
  function state(s:State){
    const binding=owner(s)
    let r=live.get(s.key)
    if(r?.binding!==binding){r={binding};live.set(s.key,r)}
    return r
  }
  function reset(key:string){live.delete(key)}
  function notify(s:State){bb.realtime.publish("queue",{revision:s.rev})}
  function details(s:State){
    if(!canLink(s))return
    const r=state(s),v=r.verified,now=Date.now()
    const waiting=!!r.promptAt&&now-r.promptAt<timeout
    const connected=!!v&&v.turn===(r.turn??v.turn)&&now-v.at<freshness
    return {channel:v?.channel,at:v?.at,connected,waiting,
      problem:r.failure||(r.promptAt&&!waiting?"Диалог не ответил за две минуты. Повторите проверку.":undefined),
      watchedAt:r.checked,watchError:r.watchError,unseen:(s.watch?.count||0)-(s.watch?.ack||0),
      needsLink:!!s.bridge&&s.tasks.some(t=>t.status==="workspace"&&t.handoff?.stage==="pending")&&!connected}
  }
  function label(s:State){
    const link=details(s)
    if(!link)return ""
    const parts=[]
    if(link.unseen)parts.push("⚠ Вне очереди "+link.unseen)
    if(link.watchError)parts.push("⚠ Нет контроля запусков")
    parts.push(link.connected?(link.channel==="tool"?"Диалог · инструмент":"Диалог · BB CLI"):
      link.waiting?"Проверка связи…":link.problem?"Ошибка связи":link.at?"Повторите проверку":"Диалог не проверен")
    return parts.join(" · ")
  }
  async function connect(s:State){
    const r=state(s)
    if(r.promptAt&&Date.now()-r.promptAt<timeout)throw Error("Проверка уже отправлена")
    r.promptAt=Date.now();r.failure=undefined;r.verified=undefined
    notify(s)
    try{
      // Only a user click initiates this one, fixed, owner-only message. Never interrupt active work.
      await bb.sdk.threads.send({threadId:s.thread,mode:"start",input:[{type:"text",mentions:[],text:connectPrompt}]})
    }catch{
      r.promptAt=undefined
      r.failure="Проверка не отправлена. Дождитесь свободного диалога и повторите."
      throw Error(r.failure)
    }finally{notify(s)}
  }
  async function preflight(s:State,channel:Channel,action:string){
    const r=state(s)
    // Stop, pause and delivery of a previously claimed result must remain possible.
    if(["stop","pause","deliver"].includes(action))return
    let turn:number
    try{
      const [last]=await bb.sdk.threads.events.list({threadId:s.thread,types:["client/turn/requested"],order:"desc",limit:1})
      turn=last?.seq??0
    }catch{
      r.failure="Не удалось проверить текущий запрос BB";r.verified=undefined;r.promptAt=undefined;notify(s)
      throw Error(r.failure)
    }
    const current=get(s.key)
    if(!current||!canLink(current)||owner(current)!==r.binding||live.get(s.key)!==r)throw Error("Привязка диалога изменилась")
    r.turn=Math.max(r.turn??0,turn)
    if(turn!==r.turn)throw Error("Поступило следующее сообщение. Сначала повторите status")
    if(action==="status"){
      r.verified={at:Date.now(),channel,turn}
      r.promptAt=undefined;r.failure=undefined;notify(s)
    }else if(!details(current)?.connected||r.verified?.channel!==channel){
      throw Error("Перед поручением выполните status в текущем диалоге через тот же канал")
    }
  }
  async function scan(s:State){
    if(!canLink(s))return
    const r=state(s)
    if(r.scanning)return
    r.scanning=true
    try{
      // Backfill from enable for existing boards. Only counts, a cursor and time are retained.
      const since=s.watch?.since??s.events.slice().reverse().find(e=>e.text==="Включён режим оркестрации")?.at??s.events.at(-1)?.at??0
      const afterSeq=Math.max(s.watch?.sequence||0,r.observed||0)
      let beforeSeq:number|undefined,latest=afterSeq,count=0,last=0,turn=r.turn??0
      for(;;){
        const rows=await bb.sdk.threads.events.list({threadId:s.thread,afterSeq,beforeSeq,order:"desc",limit:100,types:["item/started","client/turn/requested"]})
        for(const row of rows){
          if(row.seq<=afterSeq||row.threadId!==s.thread)continue
          latest=Math.max(latest,row.seq)
          if(row.type==="client/turn/requested")turn=Math.max(turn,row.seq)
          if(row.createdAt>=since&&row.type==="item/started"&&row.data.item.type==="delegation"){
            count++;last=Math.max(last,row.createdAt)
          }
        }
        if(rows.length<100||rows.at(-1)!.createdAt<since)break
        const next=rows.at(-1)!.seq
        if(beforeSeq!==undefined&&next>=beforeSeq)throw Error("Недоступна следующая страница событий")
        beforeSeq=next
      }
      const current=get(s.key)
      if(!current||!canLink(current)||live.get(s.key)!==r||owner(current)!==r.binding)return
      const refresh=!r.checked||!!r.watchError||turn>(r.turn??0)
      r.turn=Math.max(turn,r.turn??0)
      if(count){
        edit(s.key,board=>{
          board.watch={...board.watch,since,sequence:latest,count:(board.watch?.count||0)+count,last}
          log(board,"Вне очереди Orchestrator · запусков агентов "+count+". Проверьте действия в управляющем диалоге.","")
        })
        // A 0.4 board did not have a persisted enable timestamp.
        r.binding=owner(get(s.key)!)
      }else if(refresh)notify(s)
      r.observed=latest;r.checked=Date.now();r.watchError=undefined
    }catch{
      if(live.get(s.key)===r&&!r.watchError){
        r.watchError="BB не вернул события диалога. Контроль запусков временно недоступен."
        notify(s)
      }
    }finally{r.scanning=false}
  }
  return {reset,details,label,connect,preflight,scan}
}
export type LinkInfo=NonNullable<ReturnType<ReturnType<typeof connections>["details"]>>
