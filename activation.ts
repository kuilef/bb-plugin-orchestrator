import type {MessageDispatchHookContext} from "@get-bb/plugin-sdk"

// Match a request at a clause boundary. An infinitive in explanatory prose
// ("расскажи, как включить …") is not an instruction.
const command=/^(?:давай(?:те)? )?(?:включи|включай|запусти|запускай|активируй|подключи|используй|задействуй)(?:те|-ка)? /
const request=/^(?:(?:прошу|можешь|можете|давай|давайте|(?:я )?хочу|нужно|надо) )?(?:включить|запустить|активировать|подключить|использовать|задействовать) /
const together=/^(?:давай(?:те)? )?(?:включим|запустим|активируем|подключим|задействуем) /
const desire=/^(?:я )?хочу,? чтобы (?:ты|вы) (?:включил|запустил|активировал|подключил)(?:а|и)? /
const target=/^(?:(?:мне|нам|сейчас|пожалуйста) )?(?:наш(?:его)? )?(?:(?:плагин|режим) )?(?:bb )?(?:оркестратора?|orchestrator)(?=$|[\s,.:;!?—–-])/

export function requestsActivation(text:string):boolean{
  if(!/оркестратор|orchestrator/iu.test(text))return false
  const plain=text.toLowerCase()
    .replace(/~~~[\s\S]*?(?:~~~|$)|```[\s\S]*?(?:```|$)|`[^`]*(?:`|$)/g," ")
    .replace(/^[ \t]*>.*$/gm," ")
    .replace(/[«"“„'](оркестратор|orchestrator)[»"”“']/g,"$1")
    .replace(/«[^»]*(?:»|$)|"[^"]*(?:"|$)|“[^”]*(?:”|$)|„[^“]*(?:“|$)|'[^']*'/g," … ")
    .replace(/:\s*\n/g,": ")
  for(const sentence of plain.split(/(?<=[.!?;])\s+|\n/)){
    const line=sentence.trim().replace(/\s+/g," ").replace(/,? пожалуйста,? /g," ")
    if(/^(?:если |когда |например[ ,:]|не надо|не нужно|допустим[ ,])/.test(line))continue
    // After a comma or conjunction require an imperative, not a fragment
    // such as "реши, включить оркестратор или нет".
    for(const {index} of line.matchAll(/^|(?<=, | [—–] | и )/g)){
      const clause=line.slice(index)
        .replace(/^(?:пожалуйста|привет|сначала|сейчас|для этой задачи|для этого|теперь|и),? /,"")
      const verb=command.exec(clause)??(index===0?request.exec(clause)??together.exec(clause)??desire.exec(clause):null)
      if(!verb)continue
      if(clause.endsWith("?")&&!/^(?:можешь|можете) /.test(clause)&&!command.test(clause))continue
      const rest=clause.slice(verb[0].length)
      const name=target.exec(rest)
      if(!name)continue
      const tail=rest.slice(name[0].length)
      if(!/^,? (?:если|когда|потом|позже|или нет|[—–-] это |в (?:список|отч[её]т|таблицу|обзор|документ))/.test(tail))return true
    }
  }
  return false
}

type Blocks=MessageDispatchHookContext["input"]["blocks"]
export function visibleRequest(blocks:Blocks){
  return requestsActivation(blocks.flatMap(b=>b.type==="text"&&b.visibility!=="agent-only"?[b.text]:[]).join(" "))
}

export function userActivation(ctx:MessageDispatchHookContext){
  if(ctx.requestedExecution.providerId!=="codex"||ctx.thread.archivedAt||ctx.thread.deletedAt)return false
  if(ctx.queuedMessages.length)return ctx.queuedMessages.some(row=>
    row.initiator==="user"&&!row.senderThreadId&&!row.originPluginId&&row.origin!=="plugin"&&
    row.payload.kind==="inline"&&visibleRequest(row.content))
  return ctx.initiator==="user"&&!ctx.senderThreadId&&!ctx.originPluginId&&ctx.origin!=="plugin"&&
    (ctx.input.blocks.length?visibleRequest(ctx.input.blocks):requestsActivation(ctx.input.text))
}
