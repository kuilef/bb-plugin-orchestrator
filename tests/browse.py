"""Run the generated MCP worker concurrently with local documents, without a model."""
import json
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

root = Path(__file__).resolve().parents[1]
source = (root / "tools.ts").read_text(encoding="utf8").split(chr(96))[1]
assert "playwright" not in source.lower() and "chromium.launch" not in source
guard = r"""
import sys
def guard(event, args):
    if event in ("subprocess.Popen", "os.system", "os.startfile", "socket.connect", "socket.getaddrinfo") or (
        event == "import" and args[0].split(".")[0] in ("playwright", "selenium")):
        raise RuntimeError("Unexpected browser, process or network access: " + event)
sys.addaudithook(guard)
"""
documents = {
    "html": ("text/html", """<head><title>Test &amp; בדיקה</title><style>noise</style></head>
    <p>Наука <b>и</b> техника<br>שלום &lt; 5</p><script>noise</script>
    <table><tr><th>A</th><th>B</th></tr><tr><td>45</td><td>9</td></tr></table>
    <div hidden><div>noise</div></div><p style="display: none">noise</p>
    <img src="https://invalid.example/x"><template>noise</template><p>End</p>"""),
    "plain": ("text/plain", "1 < 2 <title>raw</title>\n &amp;"),
    "long": ("text/html", "<p>" + "a"*50000),
    "empty": ("text/html", "<script>invisible</script>"),
}
stub = """
def fetch(url):
    mime, body = docs[url]
    return url, body.encode(), mime, "utf-8", ""
"""

def worker(number):
    with tempfile.TemporaryDirectory() as d:
        home = Path(d)
        fixture = number % 2 == 0
        (home / "access.json").write_text(json.dumps(dict(
            project="", shell=False, fixture=fixture, web=not fixture, entries=[])))
        script = home / "worker.py"
        patch = "docs="+repr(documents)+"\n"+stub if not fixture else ""
        script.write_text(guard + source.replace("for line in sys.stdin:", patch+"\nfor line in sys.stdin:"), encoding="utf8")
        urls = ["fixture:orders"]*40 if fixture else list(documents)*10
        data = "".join(json.dumps(dict(jsonrpc="2.0", id=i, method="tools/call",
            params=dict(name="browse", arguments=dict(url=url))))+"\n" for i,url in enumerate(urls))
        proc = subprocess.run([sys.executable, "-I", str(script)], input=data,
            stdout=subprocess.PIPE, encoding="utf8", check=True, timeout=30)
        results = [json.loads(row)["result"] for row in proc.stdout.splitlines()]
        assert len(results) == len(urls)
        for url,result in zip(urls,results):
            raw = result["content"][0]["text"]
            if url == "empty":
                assert result["isError"] and raw == "Empty document", raw
                continue
            assert not result.get("isError"), raw
            doc = json.loads(raw)
            assert doc["url"] == url
            if fixture:
                assert doc["title"] == "Fixture 17" and "WREN" in doc["text"]
            elif url == "html":
                assert doc["title"] == "Test & בדיקה"
                assert doc["text"] == "Наука и техника\nשלום < 5\nA\tB\n45\t9\nEnd", doc
            elif url == "long":
                assert doc["text"] == "a"*48000
            else:
                assert doc["text"] == documents[url][1] and doc["title"] == ""
        audit = (home / "audit.jsonl").read_text(encoding="utf8").splitlines()
        assert len(audit) == len(urls)
        return len(results)

with ThreadPoolExecutor(max_workers=8) as pool:
    print(sum(pool.map(worker, range(8))), "browse calls in 8 parallel workers: PASS")
