"""Offline UI check using BB's built bundle and a stub of panel RPC. No model calls."""
import json, os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from ui_browser import launch_ui_browser

here=Path(__file__).resolve().parent.parent
def load(name):
    return (here/name).read_text(encoding='utf-8')
runtime='var modules={};function require(name){return modules[name]};\n'
for key,sub in [('react','react'),('react/jsx-runtime','react/cjs/react-jsx-runtime'),('scheduler','scheduler'),('react-dom','react-dom'),('react-dom/client','react-dom/cjs/react-dom-client')]:
    sub=sub if '/' in sub else sub+'/cjs/'+sub
    runtime+="modules["+json.dumps(key)+"]={};(function(exports){\n"+load("node_modules/"+sub+".production.js")+"\n})(modules["+json.dumps(key)+"]);\n"
style="""*{box-sizing:border-box}body{font:14px Segoe UI,sans-serif;margin:0;background:var(--background);color:var(--foreground)}
button,input,textarea,select{font:inherit;color:inherit}button{white-space:normal}
:root{--foreground:#1c2737;--background:#fff;--primary:#194cc1;--primary-foreground:#fff;--border:#d5ddeb;--muted-foreground:#53647b;--muted:#f0f4f9;--warning:#e2a638;--success:#138464;--destructive-text:#a23823}
@media(prefers-color-scheme:dark){:root{--foreground:#e9edf8;--background:#1d212a;--muted-foreground:#bbc4d2;--border:#404755;--muted:#242b34;--success:#6cdbb9;--destructive-text:#ff9d99}}"""
setup="""
const board={state:{mode:'on',thread:'owner',name:'Demo board',project:'demo-project',demo:false,active:'',key:'project:demo-project',events:[],memory:[],calls:[],tasks:[],rules:[],models:[],quota:[],ideas:[],watch:{count:0,since:Date.now(),sequence:0}},shared:[],connection:{connected:false,unseen:0}}
let watcher;
window.msg=[]
const rpc={call:async (name,opt)=>{
 if(name==='memory')return []
 if(name==='update'&&opt.change.action==='configure'){board.state.bounds=opt.change.limits;window.limits=board.state.bounds}
 if(name==='connect'){window.msg.push(name);board.connection.waiting=true}
 if(name==='acknowledge'){window.msg.push(opt.sequence);board.connection.unseen=0}
 return JSON.stringify(board)
}}
const api={definePluginApp:x=>x,useBbNavigate:()=>({}),useRpc:()=>rpc,useRealtime:(key,fn)=>{watcher=fn}}
window.__bbPluginRuntime={react:modules.react,jsxRuntime:modules["react/jsx-runtime"],pluginSdkApp:api}
window.link=channel=>{board.connection={connected:true,at:Date.now(),channel,unseen:0,watchedAt:Date.now()};watcher()}
window.outside=()=>{Object.assign(board.state.watch,{count:3,sequence:35,last:Date.now()});board.connection.unseen=3;watcher()}
const url=URL.createObjectURL(new Blob([BUNDLE],{type:'text/javascript'}));
import(url).then(m=>{m.default({slots:{navPanel:({component})=>{modules["react-dom/client"].createRoot(document.getElementById('root')).render(modules.react.createElement(component,{subPath:"owner"}))},experimental_threadHeaderRow:()=>{}}})});
""".replace('BUNDLE',json.dumps(load('dist/app.js')))
with sync_playwright() as pw:
    browser=launch_ui_browser(pw)
    for width in [1040,700,360]:
        page=browser.new_page(viewport={'width':width,'height':920},offline=True,color_scheme='dark' if width==700 else 'light')
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.set_default_timeout(3500)
        page.set_content('<!doctype html><meta charset="utf-8"><style>'+style+load('dist/app.css')+'</style><div id="root"></div>')
        page.add_script_tag(content=runtime+setup)
        def click(label):
            page.get_by_role('button',name=label,exact=True).first.click()
        def shows(text):
            expect(page.locator('.orc-link')).to_contain_text(text)
            assert page.locator('.orc-shell').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
        shows('Связь с диалогом не подтверждена')
        click('Подключить диалог')
        assert page.evaluate("msg")==[]
        click('Отправить проверку')
        shows('Ожидаем ответ')
        assert page.evaluate("msg")==['connect']
        page.evaluate("link('cli')")
        shows('Диалог подключён через BB CLI')
        click('Диагностика')
        page.evaluate('outside()')
        shows('Обнаружены запуски агентов вне очереди · 3')
        if os.getenv('BB_THREAD_STORAGE'):
            page.screenshot(path=str(Path(os.environ['BB_THREAD_STORAGE'])/f'connection-{width}.png'))
        click('Отметить прочитанным')
        expect(page.locator('.orc-outside')).to_have_count(0)
        assert page.evaluate("msg")==['connect',35]
        page.evaluate("link('tool')")
        shows('Диалог подключён через orchestrator_queue')
        shows('с момента включения · 3')
        click('Настройки')
        cards=page.get_by_label('Активных карточек')
        workers=page.get_by_label('Исполнителей на доске')
        expect(cards).to_have_value('3')
        expect(workers).to_have_value('6')
        cards.fill('2')
        workers.fill('4')
        click('Сохранить настройки')
        expect(page.locator('.orc-shell header')).to_contain_text('Карточек в работе 0/2')
        expect(page.locator('.orc-shell header')).to_contain_text('Исполнителей 0/4')
        assert page.evaluate("limits.cards===2 && limits.parallel===4")
        assert page.locator('.orc-shell').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
        assert not errors,errors
        print('UI OK',width)
        page.close()
    browser.close()
