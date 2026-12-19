import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host"
import {terminalFailure,type Failure} from "./pulse.ts"
import { spawn } from "node:child_process"
import { rm, mkdir, writeFile, readFile, access, rename } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { toolsPython } from "./tools.ts"
import { inspectOperations } from "./operations.ts"
import { hostContract, liveAnswer, liveDecision, type execution, runResult } from "./contract.ts"

async function executable() {
  if(process.platform!=="win32") throw Error("Требуется Windows")
  for(const base of [process.env.ProgramFiles && join(process.env.ProgramFiles,"nodejs"), process.env.APPDATA && join(process.env.APPDATA,"npm")]){
    if(!base)continue
    const pkg=join(base,"node_modules","@openai","codex")
    const arch=process.arch==="arm64"?"arm64":"x64"
    const file=join(pkg,"node_modules","@openai","codex-win32-"+arch,"vendor",
      (arch==="arm64"?"aarch64":"x86_64")+"-pc-windows-msvc","bin","codex.exe")
    try{await access(file);return file}catch{}
  }
  throw Error("Не найден локальный codex.exe из установки npm для Windows")
}

// The model sees a data packet only. No BB token, inherited API keys, terminal or interactive input.
async function run(bin:string,args:string[],input:string,cwd:string,signal:AbortSignal,extra:NodeJS.ProcessEnv={},id?:string) {
  const env:NodeJS.ProcessEnv={}
  for (const key of ["SystemRoot","WINDIR","USERPROFILE","APPDATA","LOCALAPPDATA","SystemDrive","HOMEDRIVE","HOMEPATH","TEMP","TMP","ProgramFiles","CODEX_HOME","PATH","PATHEXT","COMSPEC","PROCESSOR_ARCHITECTURE"]){
    if(process.env[key])env[key]=process.env[key]
  }
  return new Promise<string>((resolve,reject)=>{
    const child=spawn(bin,args,{env:{...env,...extra},cwd,signal,windowsHide:true,shell:false,stdio:["pipe","pipe","pipe"]})
    let out="",err=""
    child.stdout.setEncoding("utf8");child.stderr.setEncoding("utf8")
    child.stdout.on("data",(chunk:string)=>{out+=chunk;if(id)pulses.set(id,Date.now());if(out.length>8_000_000)child.kill()})
    child.stderr.on("data",(chunk:string)=>{err=(err+chunk).slice(-8000)})
    child.stdin.on("error",()=>{})
    child.once("error",reject)
    child.once("close",code=>{
      const safe=(s:string)=>s.replace(/(bearer|sk-|token=|key=)\S+/gi,"[скрыто]").slice(-500)
      if(code!==0){
         const cause=id&&terminalFailure(out)
         if(id&&cause&&!signal.aborted)failures.set(id,cause)
         reject(Error("Codex "+code+" · "+safe(err||out)))
       }
      else resolve(out+"\n"+(args[0]==="login"?err:""))
    })
    child.stdin.end(input,"utf8")
  })
}
type Req=z.infer<typeof execution>
type Result=z.infer<typeof runResult>
const tasks=new Map<string,Promise<Result>>()
const pulses=new Map<string,number>()
const failures=new Map<string,Failure>()
async function exists(path:string){try{await access(path);return true}catch{return false}}
async function completed(root:string){
 const path=join(root,"result.json")
 if(await exists(path))return runResult.parse(JSON.parse(await readFile(path,"utf8")))
}
async function infer(req:Req,root:string,signal:AbortSignal){
 const prior=await completed(root)
 if(prior)return prior
 await mkdir(root,{recursive:true})
 // Creation is exclusive even if another host worker already claimed this ID.
 await writeFile(join(root,"claim"),String(Date.now()),{flag:"wx"})
 const bin=await executable()
 const python=join(process.env.SystemDrive||"C:","\\Python312","python.exe")
 const pwsh=join(process.env.ProgramFiles!,"PowerShell","7","pwsh.exe")
 if(!await exists(python))throw Error("Нужен Python 3.12 в C:\\Python312")
 const work=join(root,"work")
 await mkdir(work,{recursive:true})
 const login=await run(bin,["login","status"],"",work,signal)
 if(!/logged in using chatgpt/i.test(login))throw Error("Требуется вход Codex через ChatGPT. API-ключи выключены.")
 const schema=z.toJSONSchema(req.coordinator?liveDecision:liveAnswer)
 const file=join(root,"response.json"),format=join(root,"schema.json"),script=join(root,"worker.py")
 await writeFile(format,JSON.stringify(schema))
 await writeFile(script,toolsPython)
 await writeFile(join(root,"access.json"),JSON.stringify({entries:req.entries,web:req.web,shell:req.shell,project:req.project,
   library:req.web?req.library:undefined,fixture:req.fixture,codex:bin,pwsh}))
 // Explicit role grants for this one generated, credential-free server and this call only.
 const allowed=["memory_search","memory_get",...(req.shell?["shell","python",...(req.profile==="critic"?["test_module"]:[])]:[]),
   ...(req.project?["project_read"]:[]),...(req.fixture||req.web?["browse"]:[])]
 const grants=allowed.map(name=>name+'={approval_mode="approve"}').join(",")
 const mcp="mcp_servers.orchestrator={command="+JSON.stringify(python)+",args=[\"-I\","+JSON.stringify(script)+"],required=true,tool_timeout_sec=110,enabled_tools="+JSON.stringify(allowed)+",tools={"+grants+"}}"
 const disabled=["shell_tool","unified_exec","apps","plugins","memories","multi_agent","multi_agent_v2","computer_use","in_app_browser","image_generation"]
 const result=await run(bin,["exec","--ephemeral","--ignore-user-config","--skip-git-repo-check",
    "--sandbox","read-only","--json","--color","never","--model",req.model,...disabled.flatMap(name=>["--disable",name]),
    "-c","approval_policy=\"never\"","-c",mcp,"-c","web_search="+JSON.stringify(req.web?"live":"disabled"),
    "-c","model_reasoning_effort="+JSON.stringify(req.effort),"-c","project_doc_max_bytes=0",
    "--output-schema",format,"-o",file,"-"],[
      "Доступны только инструменты MCP orchestrator: "+allowed.join(", ")+(req.web?" и встроенный веб-поиск.":"."),
      "Прямые команды, редактирование файлов, другие MCP и вызов агентов запрещены. Если нужного инструмента нет, сообщи об ограничении в ответе.",
      req.prompt
    ].join("\n"),work,signal,{},req.id)
 return recordExecution(root,result,req.web,allowed,req.entries)
}

export async function recordExecution(root:string,result:string,web:boolean,allowed:readonly string[],entries:Req["entries"]){
 const stats=inspectOperations(result,web,allowed)
 // A completed attempt rejected by policy has a known outcome. Persist only
 // safe metadata, never its answer or sources, even across a lost RPC reply.
 if(stats.rejected)return persist(root,runResult.parse({...stats,value:""}))
 const {input,output,audit}=stats
 const path=join(root,"audit.jsonl")
 if(await exists(path))for(const line of (await readFile(path,"utf8")).split(/\r?\n/))if(line)audit.push(JSON.parse(line))
 const value=await readFile(join(root,"response.json"),"utf8")
 const log=join(root,"reads.jsonl")
 const reads=await exists(log)?(await readFile(log,"utf8")).split(/\r?\n/).filter(Boolean).map(row=>JSON.parse(row)):undefined
 const consulted=JSON.parse(value).memoryUsed
 const seen=entries.slice(0,6).filter(e=>Array.isArray(consulted)&&consulted.includes(e.id))
 if(seen.length)audit.push("ok memory_receipt "+seen.map(e=>e.id).join(" "))
 if(entries.length&&!seen.length&&!audit.some(a=>/^ok memory_(get|search) /.test(a)))audit.push("missing memory_receipt")
 return persist(root,runResult.parse({value,input,output,audit,reads}))
}

async function persist(root:string,response:Result){
 await writeFile(join(root,"result.pending"),JSON.stringify(response))
 await rename(join(root,"result.pending"),join(root,"result.json"))
 return response
}

export default experimental_defineHostEntry({
  contract:hostContract,
  handlers:{
    async infer(req,ctx){
      const active=tasks.get(req.id)
      if(active)return active
      const promise=infer(req,join(ctx.experimental_paths.dataDir,"attempts",req.id),ctx.signal)
      tasks.set(req.id,promise)
      try{return await promise}
       catch(error){
         const failure=failures.get(req.id)
         if(failure&&!ctx.signal.aborted)await writeFile(join(ctx.experimental_paths.dataDir,"attempts",req.id,"failed.json"),JSON.stringify(failure),{flag:"wx"})
         throw error
       }finally{tasks.delete(req.id);pulses.delete(req.id);failures.delete(req.id)}
    },
    async inspect({id},ctx){
      const root=join(ctx.experimental_paths.dataDir,"attempts",id)
      const result=await completed(root)
      if(result)return {status:"done" as const,result}
      if(tasks.has(id))return {status:"live" as const,pulse:pulses.get(id)}
      if(await exists(join(root,"failed.json"))){
        const failure=z.enum(["quota","transient","context"]).parse(JSON.parse(await readFile(join(root,"failed.json"),"utf8")))
        return {status:"failed" as const,failure}
      }
      if(await exists(join(root,"claim")))return {status:"uncertain" as const}
      return {status:"missing" as const}
    },
    async release({id},ctx){
      if(tasks.has(id))return false
      await rm(join(ctx.experimental_paths.dataDir,"attempts",id),{recursive:true,force:true,maxRetries:3})
      return true
    },
    async remember({thread,project,name,text},ctx){
      // BB's CLI owns creation and provenance. It is never exposed to agent tools.
      const app=join(process.env.LOCALAPPDATA!,"Programs","bb")
      const cli=join(app,"resources","app.asar.unpacked","node_modules","bb-app","dist","bb.js")
      const args=[cli,"memory","add","--scope","project","--kind","decision","--name",name,
        "--summary",text.replace(/\s+/g," ").slice(0,275),"--details",text,"--tag","orchestrator",
        "--reason","Принято координатором или пользователем в Orchestrator","--json"]
      const response=await run(join(app,"bb.exe"),args,"",ctx.experimental_paths.tempDir,ctx.signal,{
        ELECTRON_RUN_AS_NODE:"1",BB_THREAD_ID:thread,BB_PROJECT_ID:project,BB_DATA_DIR:process.env.BB_DATA_DIR||join(process.env.USERPROFILE!,".bb")
      })
      const entry=JSON.parse(response).memory
      if(!entry?.id||entry.projectId!==project||entry.name!==name)throw Error("BB Memory не подтвердила запись в проекте")
      return entry.id as string
    }
  }
})
