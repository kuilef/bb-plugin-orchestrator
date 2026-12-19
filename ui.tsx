import type {Entry as MemoryRecord} from "./policy"
import {Doctor,Performance,History,Decisions,Connections} from "./monitor"
import {graph,choices} from "./insights"
import { useState,useEffect } from "react"
import type { Change, State, Call, Task, Note } from "./engine"

import type {LinkInfo} from "./connection"
export type View={state:State,shared:Note[],connection?:LinkInfo}
type LinkProps={owner:boolean;offline:boolean;connectionAction:(seq?:number)=>Promise<void>}
export type Options=Pick<Change,"after"|"requires"|"quality"|"limits"|"kind"|"subject"|"minutes">
type Act=(action:Change["action"],target?:string,text?:string,note?:string,options?:Options)=>Promise<void>
const date=(v:number)=>new Date(v).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"})
const status={backlog:"Бэклог",work:"В работе",workspace:"Инструменты BB",done:"Принято",ask:"Нужен ответ",blocked:"Приостановлено",stopped:"Отменено"}
const callStatus={waiting:"Назначен",running:"Работает",cancelled:"Прервано",success:"Завершено",error:"Ошибка"}
const phases=["Бэклог","Выполняются","Выполнено"]
const column=(t:Task)=>t.status==="backlog"?0:t.status==="done"?2:t.status==="stopped"?-1:1
const tabs=["Канбан","Обзор","Решения","Диагностика","Агенты","Эффективность","Память","Результаты","Журнал","Настройки"]
function Entry({submit,hint,button,detail=false,disabled=false,tasks=[]}:{tasks?:Task[];submit:(text:string,note:string,opts:Options)=>Promise<void>;hint:string;button:string;detail?:boolean;disabled?:boolean}){
 const [opts,options]=useState<Options>({})
 const [text,write]=useState(""),[note,more]=useState("")
 return <form onSubmit={async e=>{e.preventDefault();if(text.trim())try{await submit(text,note,opts);write("");more("")}catch{}}}>
  <textarea aria-label={hint} value={text} placeholder={hint} rows={2} maxLength={32000} onChange={e=>write(e.target.value)}/>
  {detail&&<textarea placeholder="Данные, критерий готовности, ограничения" aria-label="Условия" value={note} rows={3} maxLength={32000} onChange={e=>more(e.target.value)}/>}
  {detail&&<div className="orc-options">
    <label>Начать <select aria-label="Зависимость" onChange={e=>options({...opts,after:e.target.value})}><option value="">по решению Astra</option>
    {tasks.filter(t=>t.status!=="stopped").map(t=><option value={t.id} key={t.id}>после № {t.id} · {t.title.slice(0,48)}</option>)}</select></label>
    <label>Результат <select aria-label="Обязательный формат" onChange={e=>options({...opts,requires:e.target.value as Options["requires"]})}><option value="">любой формат</option>
    {["csv","txt","md","json"].map(x=><option key={x} value={x}>{x.toUpperCase()}</option>)}</select></label>
    <label>Проверка <select aria-label="Способ проверки" onChange={e=>options({...opts,quality:e.target.value as Options["quality"]})}>
      {Object.entries(kinds).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    <label className="orc-file">Приложить текст <input type="file" accept=".txt,.md,.csv,.json" onChange={async e=>{
      const f=e.target.files?.[0];if(!f)return
      const data=f.size>128000?null:await f.text()
      if(!data||data.length+note.length+f.name.length+8>32000){e.target.setCustomValidity("Объём описания с файлом превышает 32 000 символов или файл пуст");e.target.reportValidity();e.target.value="";e.target.setCustomValidity("");return}
      more(note+"\n["+f.name+"]\n"+data);e.target.value=""
    }}/></label></div>}
  <button className="orc-primary" disabled={disabled||!text.trim()}>{button}</button>
 </form>
}
const kinds={auto:"Решает Astra",independent:"Независимый критик",code:"Разработка и тесты",analysis:"Алгоритм и расчёты",research:"Исследование рынка",science:"Научные статьи"}
const initial={cards:3,parallel:6,calls:0,until:0,web:true,shell:true,projectFiles:false}
function Settings({s,act,busy}:{s:State,act:Act,busy:boolean}){
 const [v,set]=useState({...initial,...s.bounds})
 const tz=v.until?new Date(v.until).getTimezoneOffset()*60_000:0
 return <section className="orc-box"><h2>Права исполнителей</h2>
 <p>Все роли читают память. Профиль назначает Astra. Снять разрешение можно для всего проекта.</p>
 {([["web","Веб-поиск и чтение публичных HTTPS-страниц","Исследователь, научный исследователь, критик"],["shell","PowerShell и Python в папке попытки","Разработчик, аналитик, критик"],["projectFiles","Инструмент чтения текстовых файлов проекта","Все исполнители со специальной ролью. Включайте для папок без секретов."]] as const).map(([key,title,sub])=><label className="orc-grant" key={key}>
 <input type="checkbox" checked={v[key]} onChange={e=>set({...v,[key]:e.target.checked})}/><span>{title}<br/><small>{sub}</small></span></label>)}
 <small>Терминал использует отдельную рабочую папку. Стандартный профиль Codex допускает чтение других доступных файлов Windows. Отключите терминал, если этого доступа быть не должно.</small>
 <h2>Ограничения</h2><small>Учтено {s.spent} запусков. На доске один координатор. Он не занимает место исполнителя. Для вызовов и исполнителей ноль снимает ограничение. Срок останавливает новые запуски.</small>
 <div className="orc-options">{(["calls","cards","parallel"] as const).map(k=><label key={k}>{k==="calls"?"Всего вызовов с начала":k==="cards"?"Активных карточек":"Исполнителей на доске"}<input type="number" min={k==="cards"?1:0} value={v[k]} onChange={e=>set({...v,[k]:Math.max(k==="cards"?1:0,Math.floor(Number(e.target.value)))})}/></label>)}
 <label>Срок по местному времени<input type="datetime-local" value={v.until?new Date(v.until-tz).toISOString().slice(0,16):""} onChange={e=>set({...v,until:Date.parse(e.target.value)||0})}/></label></div>
 <button className="orc-primary" disabled={busy} onClick={()=>void act("configure","","","",{limits:v}).catch(()=>{})}>Сохранить настройки</button>
 </section>
}
const classes={decision:"Решение",fact:"Факт",hypothesis:"Гипотеза",evidence:"Доказательство",paper:"Статья",component:"Компонент",negative:"Опровержение",question:"Открытый вопрос",lesson:"Урок",method:"Методика",error:"Ошибка"}
function Ledger({s,act,busy}:{s:State,act:Act,busy:boolean}){
 const [query,search]=useState(""),[kind,filter]=useState(""),[page,expand]=useState(20)
 const [draft,edit]=useState(""),[key,setKey]=useState(""),[tag,choose]=useState<Change["kind"]>("decision"),[old,revise]=useState("")
 const disputed=s.memory.filter(n=>n.contested)
 const options=Object.entries(classes).map(([k,v])=><option key={k} value={k}>{v}</option>)
 const match=(n:Note)=>(!kind||kind==="dispute"&&n.contested||kind===(n.kind||"decision"))&&[n.text,n.key,n.evidence,n.source,n.id,n.bbId].join(" ").toLowerCase().includes(query.trim().toLowerCase())
 const rows=s.memory.filter(match).reverse()
 function clear(){edit("");setKey("");revise("");choose("decision")}
 return <section className="orc-box">
 <div className="orc-line"><h2>Знания проекта · {s.memory.length}</h2>
 <button disabled={busy||s.tasks.some(t=>t.maintenance&&!["done","stopped"].includes(t.status))} onClick={()=>void act("maintain").catch(()=>{})}>В бэклог на ревизию</button></div>
 <small>Автоматически проверяются совпадения по теме. Спорные записи исключены из обычной выдачи. Хранитель памяти работает через очередь и расходует квоту.</small>
 {s.lastReviewAt&&<p>Последняя ревизия · {date(s.lastReviewAt)}</p>}
 {disputed.length>0&&<p className="orc-alert">Противоречивых записей · {disputed.length} <button onClick={()=>{filter("dispute");search("")}}>К спорным</button></p>}
 <details open={!!old||undefined} key={old||"new"}><summary>{old?"Новая редакция":"Добавить знание"}</summary>
 <div className="orc-line"><select aria-label="Тип записи" value={tag} onChange={e=>choose(e.target.value as Change["kind"])}>{options}</select>
 <input maxLength={180} aria-label="Ключ знания" placeholder="Тема, например MICA · резерв" value={key} onChange={e=>setKey(e.target.value)}/></div>
 <textarea aria-label="Текст записи" value={draft} rows={4} maxLength={12000} onChange={e=>edit(e.target.value)}/>
 <button disabled={busy||!draft.trim()} onClick={()=>void act(old?"revise":"remember",old,draft,"",{kind:tag,subject:key}).then(clear).catch(()=>{})}>{old?"Сохранить версию":"Запомнить"}</button>
 {old&&<button onClick={clear}>Отменить правку</button>}</details>
 <div className="orc-line"><input value={query} aria-label="Поиск по знаниям" placeholder="Поиск по знаниям" onChange={e=>{search(e.target.value);expand(20)}}/>
 <select aria-label="Категория знаний" value={kind} onChange={e=>filter(e.target.value)}><option value="">Все категории</option><option value="dispute">Спорные</option>{options}</select></div>
 <small>Найдено · {rows.length}</small>
 {rows.slice(0,page).map(n=><details key={n.id}><summary>{n.contested?"⚠ ":""}{classes[n.kind as keyof typeof classes]||"Решение"} · {n.key||n.text.slice(0,72)} · v{n.version||1}</summary>
 <small>{n.source} · {date(n.at)} · {n.id}</small>
 <p>{n.text}</p>{n.evidence&&<p>Основание · {n.evidence}</p>}
 {n.bbId&&<p>{n.removed?"Снято в BB Memory":s.syncError?"Резервная копия":"Опубликовано в BB Memory"} · {n.bbId}. Исходная формулировка на доске. Редакции BB Memory отображаются в каталоге выше.</p>}
 <div className="orc-actions">
 {!n.bbId&&!n.contested&&<button disabled={busy} onClick={()=>void act("publish",n.id).catch(()=>{})}>В BB Memory</button>}
 {!n.bbId&&!s.decisions?.some(d=>d.noteId===n.id)&&<><button disabled={busy} onClick={()=>{edit(n.text);revise(n.id);setKey(n.key||"");choose((n.kind||"decision") as Change["kind"])}}>Новая версия</button>
 <button disabled={busy} onClick={()=>void act("removeRule",n.id).catch(()=>{})}>В архив</button></>}
 </div></details>)}
 {page<rows.length&&<button onClick={()=>expand(page+40)}>Показать ещё</button>}
 {!!s.archived?.length&&<details><summary>Архив версий · {s.archived.length}</summary>{s.archived.slice().reverse().filter(match).slice(0,page).map(n=><p key={n.id}>{n.key} · v{n.version||1} · {date(n.at)} · {n.text}</p>)}</details>}
 </section>
}
function Briefs({s,act,busy}:{s:State,act:Act,busy:boolean}){
 return <section className="orc-box"><h2>Сводки координатора</h2>
 <label>Пока очередь работает <select aria-label="Интервал сводки" value={s.reportMinutes||60} disabled={busy} onChange={e=>void act("reports","","","",{minutes:Number(e.target.value)}).catch(()=>{})}>
 {[5,15,30,60,180,360,1440].map(m=><option key={m} value={m}>каждые {m} мин</option>)}</select></label>
 <p>Вопросы, ошибки, разрешённые споры и завершение отмечаются отдельно. Сводки хранятся здесь, без дополнительных обращений к модели.</p>
 {s.bulletins?.slice().reverse().map((b,i)=><details key={b.at+"-"+i} open={i===0}><summary>{date(b.at)} · {b.summary}</summary><p>{b.note}</p></details>)}
 </section>
}
function Memory({load}:{load:()=>Promise<MemoryRecord[]>}){
 const [entries,show]=useState<MemoryRecord[]>([]),[q,search]=useState(""),[error,report]=useState("")
 const refresh=()=>{void load().then(rows=>{show(rows);report("")},e=>report(String(e)))}
 useEffect(refresh,[])
 return <section className="orc-box"><div className="orc-line"><h2>BB Memory · {entries.length}</h2><button onClick={refresh}>Обновить память</button></div>
 <p>Записи BB Memory видны проекту BB. В Personal другие диалоги могут видеть их через общий каталог BB. На этой доске публикуйте только подходящие сведения.</p>
 <input className="orc-filter" aria-label="Поиск по памяти" placeholder="Поиск по тексту, названию или ID" value={q} onChange={e=>search(e.target.value)}/>
 {error&&<p className="orc-alert">{error}</p>}
 {entries.filter(n=>(n.name+n.text+n.id).toLowerCase().includes(q.toLowerCase())).map(n=><details key={n.id}><summary>{n.name} · v{n.version}</summary><small>{n.id} · {date(n.at)}</small><p>{n.text}</p></details>)}
 </section>
}
function Guide({state,act,busy}:{state:State;act:Act;busy:boolean}){
 const [draft,edit]=useState(state.guide||"")
 return <section className="orc-box"><h2>Руководство проекта</h2>
 <p className="orc-empty">Цель, правила и критерии готовности. Координатор видит их при каждом планировании. Эти записи остаются в проекте.</p>
 <textarea aria-label="Руководство проекта" rows={5} maxLength={32000} value={draft} onChange={e=>edit(e.target.value)}/>
 <button disabled={busy||draft===(state.guide||"")} onClick={()=>void act("guide","",draft).catch(()=>{})}>Сохранить руководство</button>
 </section>
}
function Files({task}:{task:Task}){
 return <div>{task.files.map(f=><details key={f.name}>
  <summary>{f.name} · {f.format.toUpperCase()} · v1</summary>
  <small>Память проекта / № {task.id} / {f.name}</small>
  <pre>{f.content}</pre>
  <button onClick={()=>void navigator.clipboard.writeText(f.content)}>Копировать</button>{" "}
  <button onClick={()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([f.content],{type:"text/plain;charset=utf-8"}));a.download=f.name.split("/").at(-1)!;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)}}>Сохранить файл</button>
 </details>)}</div>
}
function Agent({j}:{j:Call}){
 return <details className="orc-job"><summary><b>{j.owner?"◈ ":"↳ "}{j.role}</b> · {j.answer?.status==="blocked"?"Препятствие":j.answer?.status==="request"?"Запрос координатору":callStatus[j.status]} · {j.model} / {j.effort}</summary>
 <small>{j.start?date(j.start):"В очереди"} {j.end&&j.start?" · "+Math.round((j.end-j.start)/1000)+" с":""} {j.independent?" · Независимый":""}</small>
 {j.brief&&<p>{j.brief}</p>}<p>{j.summary}</p>{j.answer?.checks.map((x,i)=><p key={i}>✓ {x}</p>)}
 {j.answer?.limits&&<p>Ограничения · {j.answer.limits}</p>}
 {j.answer?.files.map((f,i)=><details key={i}><summary>Черновик · {f.name}</summary><pre>{f.content}</pre></details>)}
 {!!j.contextIds?.length&&<p>Подобрано перед запуском · {j.contextIds.join(", ")}</p>}
 {j.answer?.objection&&<p>Возражение · {j.answer.objection}</p>}
 {j.reviewPlan&&<p>Нужно проверить · {j.reviewPlan.required.length}　 Подтверждено ранее · {j.reviewPlan.carried.length}　 Зависимых · {j.reviewPlan.affected.length}{j.reviewPlan.reason&&" · "+j.reviewPlan.reason}</p>}
 {j.profile&&<p>Профиль · {j.profile}</p>}
 {!!j.reads?.length&&<details><summary>Чтение документов · {j.reads.length}</summary>{j.reads.map((r,i)=><p key={i}><small>{{network:"Загрузка",refresh:"Обновление",cache:"Кэш",snapshot:"Снимок"}[r.source]} · получено {date(r.fetchedAt)} · {r.url}<br/>SHA-256 · {r.sha256}</small></p>)}</details>}
 {j.audit?.map((e,i)=><p key={i}><small>{e}</small></p>)}
 {j.input!==undefined&&<small>Токены · {j.input} вход · {j.output} выход</small>}
 </details>
}
function DialogStatus({s,info,busy,owner,offline,connectionAction,diagnostics}:
  LinkProps&{s:State;info?:LinkInfo;busy:boolean;diagnostics:boolean}){
 const channel=info?.channel==="tool"?"orchestrator_queue":"BB CLI"
 const good=!offline&&info?.connected
 const title=offline?"Статус связи недоступен":info?.waiting?"Ожидаем ответ диалога":
   good?"Диалог подключён через "+channel:info?.problem?"Проверка связи не удалась":
   info?.at?"Нужна новая проверка связи":"Связь с диалогом не подтверждена"
 const [ask,setAsk]=useState(false)
 return <section className={"orc-link"+(good?" ok":"")} aria-label="Связь с диалогом">
  <div className="orc-link-row"><strong role="status">{title}</strong>
   {owner&&<button disabled={busy||offline||info?.waiting} onClick={()=>setAsk(!ask)}>{good?"Проверить связь":"Подключить диалог"}</button>}
  </div>
  {ask&&<div className="orc-link-row"><span>Проверка отправит один служебный запрос в этот диалог и использует квоту модели. Карточка не создаётся.</span>
   <button disabled={busy||offline||info?.waiting} onClick={()=>{setAsk(false);void connectionAction()}}>Отправить проверку</button>
   <button onClick={()=>setAsk(false)}>Отмена</button></div>}
  {!owner&&<p>Доской управляет другой диалог. Откройте его через список досок Orchestrator.</p>}
  {info?.problem&&<p>{info.problem}</p>}
  {info?.at&&<small>Последний ответ · {date(info.at)} · {channel}</small>}
  {!good&&!info?.waiting&&<p>Для нового поручения из чата нужен ответ очереди. Задачу можно добавить прямо на канбане.</p>}
  {info?.needsLink&&<p role="alert">Передача поручения в диалог ожидает проверки связи.</p>}
  {info?.watchError&&<p role="alert">{info.watchError}</p>}
  {!!info?.unseen&&s.watch&&<div className="orc-outside" role="alert">
   <strong>Обнаружены запуски агентов вне очереди · {info.unseen}</strong>
   <p>Последний запуск · {date(s.watch.last!)}. Эти действия видны в переписке. Проверьте их перед повторным назначением.</p>
   {owner&&<button disabled={busy||offline} onClick={()=>void connectionAction(s.watch!.sequence)}>Отметить прочитанным</button>}
  </div>}
  {diagnostics&&<div className="orc-link-detail">
   <div>Управляющий диалог · {s.thread}</div>
   <div>Встроенный инструмент · {good&&info?.channel==="tool"?"ответил":"нет свежего подтверждения"}</div>
   <div>Команда BB · {good&&info?.channel==="cli"?"ответила":"нет свежего подтверждения"}</div>
   <div>Контроль событий · {info?.watchedAt?date(info.watchedAt):"ещё не завершён"}</div>
   <div>Запусков вне очереди с момента включения · {s.watch?.count||0}</div>
   <small>Проверка относится к текущему запросу и действует до 10 минут. Событие запуска фиксируется после его начала. Обычные сообщения не становятся задачами автоматически.</small>
  </div>}
 </section>
}
export function Dashboard({data,act,busy,openChat,swap,startLab,load,owner,offline,connectionAction}:LinkProps&{load:()=>Promise<MemoryRecord[]>;startLab:()=>void;data:View,act:Act,busy:boolean,openChat:()=>void,swap:()=>void}){
 const {state:s,shared}=data
 const [tab,set]=useState(tabs[0]), [adding,add]=useState(false), [sel,select]=useState("")
 const active=s.calls.filter(x=>x.status==="running")
 const backlog=s.tasks.filter(t=>t.status==="backlog")
 const accepted=s.tasks.filter(t=>t.status==="done")
 const g=graph(s),waiting=g.waiting
 const focus=s.tasks.find(t=>t.id===sel)??waiting[0]??s.tasks.find(t=>t.status==="work")??s.tasks.at(-1)
 const question=choices(s).find(d=>d.task===focus?.id&&d.state==="open")
 const calls=(t:Task)=>s.calls.filter(j=>j.task===t.id)
 const click=(...a:Parameters<Act>)=>()=>{void act(...a).catch(()=>{})}
 function notes(list:Note[],removable=true){
  return list.length?[...list].reverse().map(n=><div className="orc-line" key={n.id}><div><p>{n.text}</p><small>{n.source} · {date(n.at)}</small></div>
    {!s.demo&&list===s.memory&&!n.bbId&&<button disabled={busy} onClick={click("publish",n.id)}>В BB Memory</button>}
    {n.bbId&&<small>BB Memory · {n.bbId}</small>}
    {removable&&!s.demo&&!n.bbId&&<button onClick={click("removeRule",n.id)}>Убрать</button>}</div>):<p className="orc-empty">Нет записей</p>
 }
 const openTask=(id:string)=>{select(id);set(tabs[0])}
 const board=tab===tabs[0]
 const controls={s,open:openTask,busy,act}
 return <div className="orc-shell"><div className="orc-inner">
 <header><div><small>{s.demo?"ТЕСТ · ОТДЕЛЬНАЯ ОЧЕРЕДЬ":"ORCHESTRATOR · "+s.project}</small><h1>{s.name}</h1>
 <span className={"orc-mode "+(s.mode==="on"&&!s.demo&&(offline||!data.connection?.connected)?"pending":s.mode)}>{s.mode==="off"?"Выключен":s.mode==="paused"?"Пауза":s.hold?"Остановлен":active.length?"Идёт работа":"Очередь включена"}</span>
 <small> · Карточек в работе {s.tasks.filter(t=>t.status==="work").length}/{s.demo?1:s.bounds?.cards??initial.cards} · Исполнителей {active.filter(j=>!j.owner).length}/{(s.bounds?.parallel??initial.parallel)||"∞"} · Активных вызовов {active.length} · В бэклоге {backlog.length} · Готово {accepted.length}</small></div>
 <div className="orc-actions"><button onClick={openChat}>Диалог</button>
 {s.mode==="off"&&!s.demo?<button className="orc-primary" disabled={busy} onClick={click("enable")}>Включить</button>:s.mode!=="off"&&<>
 <button disabled={busy} onClick={click(s.mode==="paused"||s.hold?"resume":"pause")}>{s.mode==="paused"||s.hold?"Продолжить":"Пауза"}</button>
 {!s.demo&&<button onClick={click("disable")} disabled={busy}>Выключить</button>}</>}
 <button onClick={swap}>{s.demo?"К проекту":"Тестовый стенд"}</button></div></header>
 {s.syncError&&<p className="orc-alert">{s.syncError}</p>}
 {s.hold&&<p className="orc-alert">{s.hold}</p>}
 {!s.demo&&s.mode!=="off"&&<DialogStatus s={s} info={data.connection} busy={busy} owner={owner} offline={offline} connectionAction={connectionAction} diagnostics={tab==="Диагностика"}/>}
 {s.mode==="paused"&&<p className="orc-alert">Новые вызовы приостановлены. Начатые вычисления могут завершиться.</p>}
 {s.quota.some(q=>q.used>=100)&&<p className="orc-alert">Ожидание восстановления квоты Codex.</p>}
 {s.key.startsWith("lab:")?<div className="orc-alert">Проверка инструментов · вымышленные заказы · веб-поиск выключен. Вызовов {s.spent}{s.lab?" из "+s.lab:s.lab===0?" · без лимита":""}.
 {!s.tasks.length&&[6,12,0].map(calls=><button key={calls} disabled={busy} onClick={click("lab","","","",{limits:{...initial,calls}})}>{calls?"Живой тест до "+calls+" вызовов":"Без лимита вызовов"}</button>)}
 {s.tasks.length===2&&s.tasks.every(t=>t.status==="done")&&(!s.lab||s.lab-s.spent>=5)&&<button disabled={busy} onClick={click("labCode")}>Живой тест разработки и проверки кода</button>}</div>:s.demo&&<div className="orc-alert">Только вымышленные заказы. Отдельная история. Вызовов Codex {s.spent} из 8.
 {!s.tasks.length&&<button disabled={busy} onClick={click("demo")}>Начать живой тест</button>}
 {s.tasks.length===1&&s.tasks[0].status==="done"&&s.spent<8&&<button disabled={busy} onClick={click("demoNext")}>Проверить продолжение по принятому CSV</button>}</div>}
 <nav>{tabs.map(n=><button key={n} className={n===tab?"current":""} onClick={()=>set(n)}>{n}</button>)}</nav>
 {(board||tab==="Обзор")&&waiting.length>0&&<div className="orc-actions orc-attention">{waiting.slice(0,4).map(t=><button className="orc-alert" key={t.id} onClick={()=>openTask(t.id)}>№ {t.id} · {status[t.status]}{g.behind(t.id).length?" · зависят "+g.behind(t.id).length:""}</button>)}{waiting.length>4&&<button onClick={()=>set("Диагностика")}>Все · {waiting.length}</button>}</div>}
 {tab==="Диагностика"&&<Doctor {...controls}/>}
 {tab==="Решения"&&<Decisions {...controls}/>}
 {tab==="Эффективность"&&<Performance s={s}/>}
 {board&&<>
 {active.some(j=>j.owner&&!j.task)&&<p className="orc-empty">Astra выбирает задачу из бэклога…</p>}
 <div className="orc-line"><b>Задачи проекта</b><small>Готовы к запуску · {g.ready.length}　 Ждут зависимостей · {backlog.filter(t=>g.unmet.get(t.id)?.length).length}</small>
 {!s.demo&&<button className="orc-primary" onClick={()=>add(!adding)}>{adding?"Отмена":"＋ Добавить задачу"}</button>}</div>
 {adding&&!s.demo&&<Entry hint="Что нужно сделать?" button="В бэклог" detail tasks={s.tasks} disabled={busy} submit={async(a,b,opts)=>{await act("add","",a,b,opts);add(false);select("")}}/>}
 <div className="orc-columns">{phases.map((phase,i)=>{
 const list=s.tasks.filter(t=>column(t)===i)
 return <section key={phase} className={"orc-col c"+i}><h3><i/> {phase} <small>{list.length}</small></h3>
 {list.map(t=>{const current=calls(t).filter(j=>["running","waiting"].includes(j.status))
 return <button key={t.id} onClick={()=>select(t.id)} className={"orc-card "+(focus?.id===t.id?"chosen":"")}>
 <small>№ {t.id} · {t.origin}</small><strong>{t.title}</strong>
 {current.map(j=><span className="orc-person" key={j.id}>{j.role} · {j.model}</span>)}
  {!!g.behind(t.id).length&&<small>Зависят · {g.behind(t.id).length}</small>}
  {t.outdated&&<b className="orc-issue">Нужен пересмотр</b>}
  <span className="orc-step">{i===2?t.result:t.step}</span>
 {i===2&&<small>{t.files.length?t.files.map(f=>f.name).join(", "):"Запись в карточке"}</small>}
 </button>})}
 {!list.length&&<p className="orc-empty">{["Нет новых задач","Никто не занят","Нет принятых результатов"][i]}</p>}
 </section>})}</div>
 {focus&&<section className="orc-box"><small>№ {focus.id} · {status[focus.status]} · {date(focus.updated)}</small>
 <h2>{focus.title}</h2>
 {focus.parent&&<button onClick={()=>openTask(focus.parent!)}>Цель № {focus.parent}</button>}
 {focus.dependencies&&<div className="orc-actions">Подзадачи {focus.dependencies.map(id=><button key={id} onClick={()=>openTask(id)}>№ {id} {s.tasks.find(task=>task.id===id)?.status==="done"?"✓":""}</button>)}</div>}
  <Connections s={s} t={focus} open={openTask}/>
  <History t={focus} {...controls}/>
  {focus.dispute&&<p>Возражение · {focus.dispute}</p>}{focus.resolution&&<p>Основание решения · {focus.resolution}</p>}
 {focus.after&&<button onClick={()=>openTask(focus.after!)}>После № {focus.after}</button>} {focus.requires&&<small>Обязательный файл · {focus.requires.toUpperCase()}</small>}
 <p><small>Проверка · {kinds[focus.quality||"auto"]} {focus.parent&&" · продолжение № "+focus.parent}</small></p><p>{focus.note}</p><p>{focus.step}</p>
 {focus.status==="done"&&<><Files task={focus}/>{focus.checks.map((x,i)=><p key={i}>✓ {x}</p>)}</>}
 {focus.status==="ask"&&<><div className="orc-actions">{focus.options.map((o,i)=><button key={i} onClick={click("answer",focus.id,o,question?.id)}>{o}</button>)}</div>
 <Entry hint="Ответ координатору" button="Ответить" disabled={busy} submit={a=>act("answer",focus.id,a,question?.id)}/><button onClick={()=>set("Решения")}>К центру решений</button></>}
 {focus.status==="blocked"&&<><button disabled={busy} onClick={click("retry",focus.id)}>Повторить</button><Entry hint="Уточнить условия" button="Продолжить" disabled={busy} submit={a=>act("answer",focus.id,a)}/></>}
 {focus.replies.map((r,i)=><details key={i}><summary>Уточнение или отчёт · {i+1}</summary><pre>{r}</pre></details>)}
 {calls(focus).map(j=><Agent key={j.id} j={j}/>)}
 {column(focus)>=0&&column(focus)!==2&&<button disabled={busy} className="orc-stop" onClick={click("stop",focus.id)}>Остановить задачу</button>}
 </section>}
 </>}
 {tab==="Обзор"&&<><section className="orc-box"><h2>Координатор · Astra</h2><p>{s.events.at(-1)?.text||"Задайте цель через канбан или диалог BB."}</p>
 <p>Вызовов фоновой очереди {s.spent} · ошибок {s.calls.filter(j=>j.status==="error").length}</p>
 {s.quota.length?s.quota.map((w,i)=><div key={i}><small>{w.label} · использовано {w.used}% {w.reset?" · сброс "+new Date(w.reset).toLocaleString("ru"):""}</small><progress value={w.used} max={100}/></div>):<small>Нет показаний квоты. Обновляется при планировании.</small>}
 </section>{!s.demo&&<Briefs s={s} act={act} busy={busy}/>}<h2>Предложения · {s.ideas.length}</h2>{s.ideas.map(n=><div key={n.id} className="orc-line"><span>{n.text}</span>{!s.demo&&<button onClick={click("promote",n.id)}>В бэклог</button>}</div>)}</>}
 {tab==="Агенты"&&<><h2>Координатор и исполнители</h2>
 {s.calls.length>0&&<div className="orc-map"><div className="orc-root">Astra · координатор<br/><small>Планирование и приёмка</small></div>
 <div>{s.calls.filter(j=>!j.owner).map(j=><button key={j.id} onClick={()=>openTask(j.task)}><b>{j.role} · № {j.task}</b><br/><small>{j.model} · {j.answer?.status==="blocked"?"Препятствие":j.answer?.status==="request"?"Запрос":callStatus[j.status]}{j.independent?" · независимо":""}</small></button>)}</div></div>}{!s.calls.length&&<p>Нет запусков</p>}
 {s.calls.filter(j=>!j.task).map(j=><Agent key={j.id} j={j}/>)}
 {s.tasks.filter(t=>calls(t).length).map(t=><section key={t.id} className="orc-box"><button onClick={()=>openTask(t.id)}>№ {t.id} · {t.title}</button>
 {calls(t).map(j=><Agent key={j.id} j={j}/>)}</section>)}</>}
 {tab==="Память"&&<>{!s.demo&&<><Guide key={s.guide||""} state={s} act={act} busy={busy}/>{!!s.history?.length&&<details><summary>Ранние версии руководства</summary>{notes(s.history,false)}</details>}<Memory key={s.memory.filter(n=>n.bbId).length} load={load}/></>}{s.demo?notes(s.memory):<Ledger s={s} act={act} busy={busy}/>}{!s.demo&&<><h2>Общие методы</h2><small>Передаются во все рабочие проекты. Только универсальные правила без данных проектов и секретов.</small>
 <Entry hint="Добавить метод для всех проектов" button="Сохранить для всех" disabled={busy} submit={a=>act("share","",a)}/>{notes(shared)}</>}</>}
 {tab==="Результаты"&&<><button onClick={()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(s,null,2)],{type:"application/json"}));a.download="orchestrator-"+s.rev+".json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)}}>Сохранить историю проекта в JSON</button>{!accepted.length&&<p>Результаты появятся после приёмки координатором.</p>}
 {accepted.map(t=><section className="orc-box" key={t.id}><button onClick={()=>openTask(t.id)}>№ {t.id} · {t.title}</button>{t.outdated&&<p className="orc-alert">{t.outdated}. Результат требует пересмотра.</p>}<p>{t.result}</p><Files task={t}/></section>)}</>}
 {tab==="Журнал"&&<><p>Запусков из очереди · {s.spent} · токены на входе {s.calls.reduce((a,b)=>a+(b.input||0),0)} · на выходе {s.calls.reduce((a,b)=>a+(b.output||0),0)}</p>
 {s.tasks.filter(t=>t.status==="stopped").map(t=><button key={t.id} onClick={()=>openTask(t.id)}>Отменена № {t.id} · {t.title}</button>)}{!s.events.length&&<p>Событий пока нет</p>}{[...s.events].reverse().map((e,i)=><div key={i} className="orc-line"><small>{date(e.at)} {e.task&&" · № "+e.task}</small><span>{e.text}</span></div>)}</>}
 {tab==="Настройки"&&<><h2>Выполнение</h2><p>Только ChatGPT / Codex · координатор выбирается из семейства Astra. Если квота исчерпана, очередь ждёт обновления. Независимые карточки выполняются параллельно. Зависимые ждут принятого результата.</p>
 {!s.demo&&<><Settings key={JSON.stringify(s.bounds)} s={s} busy={busy} act={act}/><button onClick={startLab}>Стенд инструментов</button><h2>Автономность</h2></>}
 <label><input type="checkbox" checked={s.auto} disabled={busy||s.demo} onChange={click("auto")}/> Автоматически ставить следующие задачи</label>
 <p className="orc-empty">{s.auto?"Продолжение активно и может расходовать квоту до паузы.":"После завершения идеи остаются на вкладке «Обзор» до вашего решения."}</p>
 {!s.demo&&<><label><input type="checkbox" checked={!!s.bridge} disabled={busy} onChange={click("bridge")}/> Подключить инструменты исходного диалога BB</label>
 <p className="orc-empty">Astra сможет запускать дополнительные обращения Codex в этом диалоге для ваших заданий. Файлы, команды и поиск выполняются с правами диалога. Новые идеи координатора такого доступа не получают.</p></>}
 <h2>Внешние действия</h2><p>Укажите допустимые цели и действия для координатора. Исполнителям доступны инструменты их ролей. Публикацию и деплой выполняет основной диалог в рамках полномочий BB.</p>
 {!s.demo&&<Entry hint="Например, разрешён только тестовый стенд проекта" button="Записать границы" disabled={busy} submit={a=>act("grant","",a)}/>}{notes(s.rules)}</>}
 </div></div>
}
