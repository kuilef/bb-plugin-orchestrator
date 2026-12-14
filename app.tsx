import { useState,useRef,useEffect,useCallback } from "react"
import { definePluginApp,useBbNavigate,useRpc,useRealtime } from "@get-bb/plugin-sdk/app"
import type {rpcContract} from "./contract"
import {Dashboard,type View} from "./ui"
import "./app.css"

function Panel({subPath}:{subPath:string}){
 const nav=useBbNavigate(),rpc=useRpc<typeof rpcContract>()
 const [list,setList]=useState<{owner:string;name:string;mode:string;id:string}[]>([])
 const [error,setError]=useState("")
 const threadId=subPath.split("/").filter(Boolean)[0]||""
 useEffect(()=>{if(!threadId)rpc.call("list").then(setList,e=>setError(String(e)))},[threadId,rpc])
 return threadId?<Board key={subPath} threadId={threadId} initialDemo={subPath.endsWith("/test")} initialLab={subPath.endsWith("/lab")}/>:<div className="orc-shell"><div className="orc-inner"><h1>Orchestrator</h1><p>Откройте диалог Codex с рабочей папкой и нажмите «Оркестратор» над перепиской.</p>{error}
 {list.map(p=><div className="orc-line" key={p.id}><button onClick={()=>nav.toPluginPanel("board",{subPath:p.owner+(p.id.startsWith("demo:")?"/test":p.id.startsWith("lab:")?"/lab":"")})}>{p.name} · {p.mode}</button></div>)}</div></div>
}
function Board({threadId,initialDemo,initialLab}:{threadId:string;initialDemo:boolean;initialLab:boolean}){
 const rpc=useRpc<typeof rpcContract>(),nav=useBbNavigate()
 const [demo,setDemo]=useState(initialDemo||initialLab),[lab,setLab]=useState(initialLab)
 const [data,show]=useState<View|null>(null),[error,report]=useState(""),[busy,lock]=useState(false)
 const sequence=useRef(0)
 const refresh=useCallback(()=>{
   const n=++sequence.current
   rpc.call("read",{threadId,demo,lab}).then(v=>{if(n===sequence.current){show(JSON.parse(v));report("")}},e=>{if(n===sequence.current)report("Не удалось обновить доску. Показаны последние доступные данные. "+String(e))})
 },[rpc,threadId,demo,lab])
 useEffect(()=>{refresh();const t=setInterval(refresh,15000);return ()=>{clearInterval(t);sequence.current++}},[refresh])
 useRealtime("queue",refresh)
 return <>{error&&<div className="orc-alert" role="alert">{error} <button onClick={()=>{report("");refresh()}}>Обновить</button></div>}
 {data&&data.state.demo===demo?<Dashboard key={String(demo)} data={data} busy={busy} owner={threadId===data.state.thread} offline={!!error}
    connectionAction={async(seen?:number)=>{
      lock(true);report("")
      try{
        const answer=seen===undefined?await rpc.call("connect",{threadId}):await rpc.call("acknowledge",{threadId,sequence:seen})
        ++sequence.current;show(JSON.parse(answer));refresh()
      }catch(e){report(String(e))}finally{lock(false)}
    }} act={async(action,target="",text="",note="",options={})=>{
   lock(true);report("")
   try{const body=await rpc.call("update",{threadId,demo,lab,change:{id:crypto.getRandomValues(new Uint32Array(4)).join("-"),action,target,text,note,...options}})
     ++sequence.current;show(JSON.parse(body))
   }catch(e){report(String(e));throw e}finally{lock(false)}
 }} load={()=>rpc.call("memory",{threadId})} startLab={()=>{show(null);setLab(true);setDemo(true)}} openChat={()=>nav.toThread(threadId)} swap={()=>{report("");show(null);setLab(false);setDemo(!demo)}}/>:!error&&<div className="p-4">Загрузка доски…</div>}</>
}
function Header({threadId,environment}:{threadId:string;environment:{id:string}|null}){
 const nav=useBbNavigate(),rpc=useRpc<typeof rpcContract>()
 const [badge,set]=useState("")
 const tick=useRef(0)
 const check=useCallback(()=>{
   if(!environment)return
   const id=++tick.current
   rpc.call("badge",{threadId}).then(b=>{if(tick.current===id)set(b)},()=>{if(tick.current===id)set("⚠ Статус недоступен")})
 },[rpc,threadId,environment?.id])
 useEffect(()=>{set("");check();const timer=setInterval(check,15000);return ()=>{tick.current++;clearInterval(timer)}},[check])
 useRealtime("queue",check)
 if(!environment)return null
 return <div className="flex justify-end px-3"><button type="button" className="text-muted-foreground hover:text-foreground text-xs py-1" onClick={()=>nav.toPluginPanel("board",{subPath:threadId})}>◈ Оркестратор{badge?" · "+badge:""}</button></div>
}
export default definePluginApp(app=>{
 app.slots.navPanel({id:"board",title:"Orchestrator",icon:"ListTodo",path:"board",component:Panel})
 app.slots.experimental_threadHeaderRow({id:"orchestrator",component:Header})
})
