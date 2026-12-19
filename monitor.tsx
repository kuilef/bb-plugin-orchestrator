import {useState} from "react"
import type {State,Task,Change} from "./engine"
import {libraryStats,choices,graph,signals,scorecard,minimum,causes} from "./insights"
import type {Seal} from "./proof"
type Props={s:State;open:(id:string)=>void;busy:boolean;act:(action:Change["action"],target:string,text:string,note?:string)=>Promise<void>}
const fmt=(at:number)=>new Date(at).toLocaleString("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})
const roleNames:Record<string,string>={coordinator:"Координатор",verifier:"Проверка версии",researcher:"Исследователь",scientist:"Научный исследователь",analyst:"Аналитик",developer:"Разработчик",reader:"Читатель",critic:"Критик",worker:"Исполнитель"}
const kinds:Record<string,string>={auto:"По решению Astra",independent:"Независимая проверка",analysis:"Расчёты",science:"Статьи",research:"Исследование",code:"Разработка"}
function TextAction({hint,label,busy,send}:{hint:string;label:string;busy:boolean;send:(v:string)=>Promise<void>}){
 const [v,set]=useState("")
 return <form className="orc-answer" onSubmit={e=>{e.preventDefault();if(!busy&&v.trim())void send(v.trim()).then(()=>set("")).catch(()=>{})}}>
   <input placeholder={hint} aria-label={hint} value={v} maxLength={5500} onChange={e=>set(e.target.value)}/>
   <button type="submit" disabled={busy||!v.trim()}>{label}</button></form>
}
export function Connections({s,t,open}:{s:State;t:Task;open:Props["open"]}){
 const g=graph(s),ids=g.behind(t.id)
 return <>{!!ids.length&&<div className="orc-follow"><b>Зависят от № {t.id} · {ids.length}</b>
 <div className="orc-actions">{ids.map(id=><button key={id} onClick={()=>open(id)}>№ {id} · {s.tasks.find(a=>a.id===id)?.title.slice(0,58)}</button>)}</div></div>}</>
}
export function Decisions({s,act,busy,open}:Props){
 const [filter,set]=useState("open")
 const g=graph(s)
 const all=choices(s).sort((a,b)=>g.behind(b.task).length-g.behind(a.task).length||a.asked-b.asked)
 const names:Record<string,string>={open:"Открытые",answered:"Принятые",withdrawn:"Отозванные",revised:"Пересмотренные"}
 const rows=all.filter(d=>d.state===filter)
 if(filter!=="open")rows.sort((a,b)=>(b.closed||0)-(a.closed||0))
 return <section><div className="orc-line"><h2>Решения владельца</h2><small>Готовы к работе · {g.ready.length}</small></div>
  <div className="orc-actions">{Object.entries(names).map(([k,v])=><button key={k} className={filter===k?"orc-primary":""} onClick={()=>set(k)}>{v} · {all.filter(d=>d.state===k).length}</button>)}</div>
  {!rows.length&&<p className="orc-empty">{filter==="open"?"Astra не ждёт вашего ответа.":"Здесь появится история решений."}</p>}
  {rows.map(d=>{
    const t=s.tasks.find(a=>a.id===d.task)!
    return <article key={d.id} className="orc-box">
    <div className="orc-line"><button onClick={()=>open(d.task)}>№ {d.task} · {t?.title}</button><small>{fmt(d.closed||d.asked)}</small></div>
    <h3>{d.question}</h3>
    {d.state==="open"?<>
      {t&&<Connections s={s} t={t} open={open}/>}
      <p className="orc-empty">Astra рекомендует первый вариант</p>
      <div className="orc-actions">{d.options.map((o,i)=><button className={i===0?"orc-primary":""} disabled={busy} key={i} onClick={()=>void act("answer",d.task,o,d.id).catch(()=>{})}>{o}</button>)}</div>
      <TextAction busy={busy} send={v=>act("answer",d.task,v,d.id)} hint="Свой ответ" label="Ответить"/>
      {!s.demo&&<details><summary>Отозвать вопрос</summary><p>Задача останется приостановленной до уточнения условий.</p>
      <TextAction busy={busy} send={v=>act("withdraw",d.task,v,d.id)} hint="Почему вопрос снят" label="Отозвать без ответа"/></details>}
    </>:<><p>{d.answer||d.reason}</p>{d.previous&&<small>Обновлённое решение</small>}
      {d.state==="answered"&&!s.demo&&<details><summary>Пересмотреть ответ</summary><p>Сохраним прежний ответ. Связанные завершённые результаты получат пометку о пересмотре.</p>
      <TextAction busy={busy} hint="Новый ответ" label="Сохранить решение" send={v=>act("reconsider",d.id,v)}/></details>}</>}
    </article>
  })}
 </section>
}
export function Doctor({s,open}:Props){
 const rows=signals(s)
 const past=s.calls.filter(c=>c.cause).slice(-12).reverse()
 return <section>
  <div className="orc-line"><h2>Диагностика очереди</h2><small>Сигнал активности относится к процессу, качество работы проверяется отдельно.</small></div>
  <div className="orc-stats">{[["Требуют внимания",rows.filter(r=>r.warn).length],["Активных вызовов",s.calls.filter(c=>c.status==="running").length],["Готовых задач",graph(s).ready.length],["Повторных запусков",s.calls.filter(j=>j.retryOf&&j.start).length]].map(([k,v])=><div key={k}><b>{v}</b><small>{k}</small></div>)}</div>
  {!rows.length?<p className="orc-empty">Сейчас нет блокировок и активных попыток.</p>:<section className="orc-box">{rows.map((r,i)=><div key={i} className="orc-line">
    <div className="orc-grow"><b className={r.warn?"orc-issue":""}>{r.label}</b><p>{r.detail}</p></div>
    {r.task&&<button onClick={()=>open(r.task)}>К задаче № {r.task}</button>}</div>)}</section>}
  {!!past.length&&<details className="orc-box"><summary>Последние сбои · {past.length}</summary>
    {past.map(j=><p key={j.id}>{j.end&&fmt(j.end)} · {j.role} · {causes[j.cause!]}<br/>{j.summary}</p>)}</details>}
 </section>
}
export function Performance({s}:{s:State}){
 const rows=scorecard(s)
 const [kind,set]=useState("")
 const fmt=(n:number)=>n.toLocaleString("ru-RU")
 const lib=libraryStats(s,kind)
 const view=rows.filter(r=>!kind||r.kind===kind)
 return <section>
  <div className="orc-line"><h2>Эффективность моделей</h2>
  <select aria-label="Тип задачи" value={kind} onChange={e=>set(e.target.value)}><option value="">Все типы задач</option>{Object.entries(kinds).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></div>
  <small>По одной доске. Одна задача может включать несколько моделей. Astra получает статистику исполнителей от {minimum} завершённых задач в группе.</small>
  <article className="orc-box">
   <div className="orc-line"><b>Библиотека источников</b><small>{fmt(lib.total)} чтений · {fmt(lib.repeats)} повторных</small></div>
   {lib.total?<><div className="orc-stats">
    <div><b>{fmt(lib.network)}</b><small>Загрузки</small></div><div><b>{fmt(lib.refresh)}</b><small>Обновления</small></div>
    <div><b>{fmt(lib.cache)}</b><small>Из кэша</small></div><div><b>{fmt(lib.snapshot)}</b><small>Из снимков</small></div>
   </div><small>Без сети выполнено {fmt(lib.saved)} чтений ({lib.percent}%). Страницы одного PDF считаются одним адресом. Учтены успешные чтения с журналом библиотеки.</small></>:<p className="orc-empty">Показатели появятся после первого чтения через библиотеку.</p>}
  </article>
  {!view.length&&<p className="orc-empty">После первых запусков здесь появятся показатели по моделям и ролям.</p>}
  {view.map(r=><article key={[r.kind,r.model,r.role,r.effort].join("/")} className="orc-box">
    <div className="orc-line"><div><b>{roleNames[r.role]} · {kinds[r.kind]}</b><br/><small>{r.model} · {r.effort} · {r.runs} выз.</small></div>
    <span>{r.done>=minimum?"Достаточно наблюдений":"Малая выборка"}</span></div>
    <div className="orc-stats"><div><b>{r.done} / {r.n}</b><small>Приняты задачи</small></div>
      <div><b>{r.done?Math.round(100*r.first/r.done)+"%":"—"}</b><small>С первого раза</small></div>
      <div><b>{r.seconds===null?"—":r.seconds+" с"}</b><small>Средний вызов</small></div>
      <div><b>{r.metered?fmt(r.input+r.output):"—"}</b><small>Токены</small></div></div>
    <details><summary>Ошибки · {r.errors}　 Возвраты · {r.fixes}　 Пересмотры · {r.reopens}</summary>
    <p>Ответов человека · {r.questions}　 Приостановлено · {r.blocked}　 Принято с первого раза · {r.first} из {r.done}</p>
    <p>Вход · {fmt(r.input)}　 Выход · {fmt(r.output)}　 Счётчики доступны для {r.metered} из {r.runs} вызовов</p></details>
  </article>)}
  <small>Возвраты, ответы и пересмотры относятся ко всей задаче. Время и расход относятся к вызовам группы. Процент приёмки зависит от сложности работы.</small>
 </section>
}
function Proof({proof:p}:{proof:Seal}){
 return <details className="orc-box"><summary>{p.mode==="reviewed"?"Версия одобрена критиком":p.mode==="matched"?"Автор и критик совпали":"Версия зафиксирована"} · {p.hash.slice(0,12)}</summary>
 <p>SHA-256 · {p.hash}</p><p>Входные данные · {p.inputs}</p>
 {p.files.map(f=><p key={f.name}>{f.name} · {f.sha256}</p>)}
 <small>Авторы · {p.authors.join(", ")||"координатор"}<br/>Независимые проверки · {p.critics.join(", ")||"—"}<br/>Проверка версии · {p.verifier||"—"}</small>
 {p.claims.map((q,i)=>{
   const verified=p.confirmations?.find(r=>r.id===q.id)
   return <div key={i}><p>{q.id&&<b>{q.id} · </b>}{q.text}</p>
   {!!q.dependsOn?.length&&<small>Зависит от {q.dependsOn.join(", ")}</small>}
   {verified&&<details><summary>{verified.checker===p.verifier?"Проверено заново":"Подтверждено ранее"} · {fmt(verified.checkedAt)}</summary>
   <small>Проверяющий · {verified.checker}<br/>Версия · {verified.version}</small>
   {verified.evidence.map((r,k)=><p key={k}><small>{r.url} · {fmt(r.fetchedAt)}<br/>{r.sha256}</small></p>)}</details>}
   {q.sources.map((x,k)=><p key={k}><small>{x}</small></p>)}</div>
 })}
 </details>
}
export function History({s,t,busy,act,open}:Props&{t:Task}){
 return <>
 {t.incident&&<div className="orc-actions">Одна проверка для {t.incident.tasks.map(k=><button key={k} onClick={()=>open(k)}>№ {k}</button>)}</div>}
 {s.tasks.filter(x=>x.incident?.tasks.includes(t.id)).map(x=><button key={x.id} onClick={()=>open(x.id)}>Общий разбор № {x.id}</button>)}
 {t.outdated&&<p className="orc-alert">{t.outdated}. Перепроверьте результат перед использованием.</p>}
 {t.proof&&<Proof proof={t.proof}/>}
 {t.past?.map((p,i)=><details key={i}><summary>Ранее · {fmt(p.at)} · {p.reason}</summary><p>{p.result}</p>{p.files.map(f=><details key={f.name}><summary>{f.name}</summary><pre>{f.content}</pre></details>)}{p.proof&&<Proof proof={p.proof}/>}</details>)}
 {t.status==="done"&&!s.demo&&<details><summary>Вернуть на проверку</summary>
 <small>Предыдущая версия сохранится. В активной очереди пересмотр расходует квоту.</small>
 <TextAction busy={busy} hint="Что требуется исправить" label="Вернуть в очередь" send={v=>act("reopen",t.id,v)}/></details>}
 </>
}
