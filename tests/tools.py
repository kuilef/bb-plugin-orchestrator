"""Real stdio requests in a temporary directory. No model, live web or BB calls."""
import subprocess,json,sys,tempfile,os
from pathlib import Path

root=Path(__file__).resolve().parent.parent
vendor=Path(os.environ["ProgramFiles"])/"nodejs/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
ps=Path(os.environ["ProgramFiles"])/"PowerShell/7/pwsh.exe"

def serve(home,settings,commands):
    (home/"access.json").write_text(json.dumps(settings))
    messages=[{"jsonrpc":"2.0","id":0,"method":"tools/list"}]+[{"jsonrpc":"2.0","id":i+1,"method":"tools/call","params":{"name":n,"arguments":args}} for i,(n,args) in enumerate(commands)]
    raw=subprocess.run([sys.executable,"-I",str(home/"worker.py")],input="\n".join(map(json.dumps,messages))+"\n",stdout=subprocess.PIPE,encoding="utf-8",timeout=130,check=True)
    responses=[json.loads(l)["result"] for l in raw.stdout.splitlines()]
    assert len(responses)==len(messages)
    return {t["name"] for t in responses[0]["tools"]},responses[1:]
def value(r):
    assert not r.get("isError"),r
    return json.loads(r["content"][0]["text"])

with tempfile.TemporaryDirectory() as d:
    home=Path(d);(home/"work").mkdir()
    (home/"worker.py").write_text((root/"tools.ts").read_text(encoding="utf8").split(chr(96))[1],encoding="utf8")
    config=dict(project="",shell=False,fixture=False,web=False,pwsh=str(ps),codex=str(vendor),
        entries=[dict(id=str(i),text="decision "+str(i),source="BB Memory",version=2,at=i) for i in range(60)])
    names,r=serve(home,config,[("memory_search",dict(query="decision 59")),("memory_get",dict(id="0")),("shell",dict(code="echo hi")),("memory_get",dict(id="other"))])
    assert names=={"memory_get","memory_search"}
    assert value(r[0])[0]["id"]=="59" and value(r[1])["text"]=="decision 0"
    assert r[2]["isError"] and r[3]["isError"]
    print("catalogue, old records, unavailable tools and unknown IDs: PASS")
    names,r=serve(home,dict(config,shell=True,project=str(root),fixture=True),[
        ("python",dict(code="print(sum([1,3,8]))")),("shell",dict(code="6*7")),
        ("browse",dict(url="fixture:orders")),("project_read",dict(path="contract.ts")),
        ("project_read",dict(path="../architecture.md")),("browse",dict(url="https://example.org/"))])
    assert value(r[0]).strip()=="12" and value(r[1]).strip()=="42"
    assert "WREN" in value(r[2])["text"] and "rpcContract" in value(r[3])
    assert r[4]["isError"] and r[5]["isError"]
    print("sandboxed Python and shell, offline Chrome, project files and path boundaries: PASS")
    names,r=serve(home,dict(config,web=True),[("browse",dict(url=u)) for u in ["http://localhost","https://127.0.0.1/","file:///windows/win.ini","https://[::1]/"]])
    assert all(a.get("isError") for a in r) and "shell" not in names
    print("research role and private address rejection: PASS")
