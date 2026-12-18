import {test} from "node:test"
import assert from "node:assert/strict"
import {requestsActivation} from "../activation.ts"
import {createFakePluginHost,makeMessageDispatchHookContext,makePluginAgentConfigurationContext} from "@get-bb/plugin-sdk/testing"
import plugin from "../server.ts"

test("direct requests may accompany a task",()=>{
  for(const text of [
    "включить оркестратор", "ВКЛЮЧИ   ОРКЕСТРАТОРА!", "Включи, пожалуйста, плагин Orchestrator.",
    "Пожалуйста, запусти нашего оркестратора", "Давай включим оркестратор и сравним цены",
    "Можешь включить оркестратор?", "Активируйте режим оркестратора", "Подключи оркестратор",
    "Проверь расчёты. Включи оркестратор для этой задачи.", "Сначала включи оркестратор, затем проверь CSV",
    "Собери отчёт, включи оркестратор", "Для этой задачи используй оркестратор",
    "Включи оркестратор:\nпроверь файл", "Хочу, чтобы ты включил оркестратор",
    "Давай включи плагин «Оркестратор»", "Прошу включить оркестратор", "Включи BB Orchestrator",
    "Сравни цены и включи оркестратор", "Я хочу включить оркестратор", "Включай оркестратор",
  ])assert.equal(requestsActivation(text),true,text)
})

test("discussion, negatives, examples and quoted commands are inert",()=>{
  for(const text of [
    "Как включить оркестратор?", "Можно ли включить оркестратор?", "Включить оркестратор?",
    "Не включай оркестратор", "Прошу не включать оркестратор", "Не надо, включи оркестратор потом",
    "Поправь плагин, чтобы он понимал фразу \"включить оркестратор\"",
    "Исправь команду «включи оркестратор»", "Напиши: включи оркестратор", "Пример:\nвключи оркестратор",
    "Если скажу включить оркестратор, что произойдёт?", "Расскажи про Orchestrator",
    "Не забудь документацию про то, как включить оркестратор", "выключи оркестратор",
    "Включи оркестратор в список плагинов", "Включи оркестраторский режим теста",
    "> включи оркестратор", "```text\nВключи оркестратор\n```", "`включить оркестратор`",
    "Текст «Что делать? Включи оркестратор!»", "Объясни команду. «Включи оркестратор»",
    "Включи оркестратор, если я попрошу", "Подскажи, включить оркестратор или нет?",
    "Активировать оркестратор?", "Если понадобится, включи оркестратор", "Включить оркестратор — это пример",
    "~~~text\nВключи оркестратор\n~~~", "Напиши инструкцию, как запустить плагин Orchestrator",
  ])assert.equal(requestsActivation(text),false,text)
})

test("BB SDK resolves the queue tool and skill in the first turn and keeps the board across reload",async t=>{
  const {bb,harness}=createFakePluginHost({pluginId:"orchestrator",agentSkillIds:["orchestrator"],hasHostEntry:true})
  let current=harness
  t.after(()=>current.lifecycle.dispose())
  plugin(bb)
  const ctx=makePluginAgentConfigurationContext({provider:{id:"codex"}})
  const dispatch=makeMessageDispatchHookContext({
    thread:{id:ctx.thread.id,projectId:ctx.project.id,providerId:"codex"},
    requestedExecution:{providerId:"codex"},environment:null,host:null,
    input:{text:"Включи оркестратор"}
  })
  assert.deepEqual(await harness.registrations.hooks["message.dispatch"](dispatch),{action:"proceed"})
  const config=await harness.behavior.resolveAgentConfiguration(ctx)
  assert.deepEqual(config.tools.map(t=>t.name),["orchestrator_queue"])
  assert.deepEqual(config.skills,["orchestrator"])
  current=(await harness.lifecycle.reload(plugin)).harness
  const boards=await current.behavior.callRpc("list",null)
  assert.equal(boards.length,1)
  assert.equal(boards[0].owner,ctx.thread.id)
  assert.equal(boards[0].mode,"on")
})
