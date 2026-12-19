"""Exercise separate worker processes against a shared local library and deterministic origin."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json,sys,tempfile,subprocess,sqlite3

source=(Path(__file__).resolve().parents[1]/"tools.ts").read_text(encoding="utf8").split(chr(96))[1]
stub=r"""
def fetch(url):
    root=base.parent.parent
    with (root/"gets").open("a") as f:f.write(url+"\n")
    time.sleep(.06)
    if url.endswith("/bad"):raise ValueError("origin failed")
    if url.endswith("/pdf"):return url,b"%PDF-data","application/pdf","",""
    return url,(root/"data").read_bytes(),"text/html","utf8","no-store" if url.endswith("private") else ""
real_extract=extract
def extract(url,raw,mime):
    if mime=="application/pdf":return dict(url=url,title="PDF",text=url.split("#")[1])
    return real_extract(url,raw,mime)
"""
source=source.replace("for line in sys.stdin:",stub+"\nfor line in sys.stdin:")
def read(i=0,url="https://example.org/test",scope="a",**kwargs):
    home=root/"attempts"/str(i)
    home.mkdir(exist_ok=True,parents=True)
    (home/"access.json").write_text(json.dumps(dict(entries=[],web=True,shell=False,fixture=False,project="",library=scope*64)))
    (home/"worker.py").write_text(source,encoding="utf8")
    cmd=dict(id=1,method="tools/call",params=dict(name="browse",arguments=dict(url=url,**kwargs)))
    p=subprocess.run([sys.executable,"-I",str(home/"worker.py")],input=json.dumps(cmd)+"\n",stdout=subprocess.PIPE,encoding="utf8",check=True,timeout=20)
    r=json.loads(p.stdout)["result"]
    return None if r.get("isError") else json.loads(r["content"][0]["text"])

with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    data=root/"data"
    data.write_text("<p>first</p>")
    with ThreadPoolExecutor(max_workers=8) as pool:
        answers=list(pool.map(read,range(8)))
    assert sorted(a["source"] for a in answers)==["cache"]*7+["network"],answers
    assert len((root/"gets").read_text().splitlines())==1
    first=answers[0]["sha256"]
    assert not read(mode="snapshot",version=first,scope="b")
    assert not read(mode="snapshot",version=first,url="https://example.org/another")
    assert not read(mode="snapshot")
    assert not read(mode="unknown")
    data.write_text("<p>second</p>")
    assert read()["text"]=="first"
    assert read(mode="refresh")["text"]=="second"
    assert read(mode="snapshot",version=first)["text"]=="first"
    assert read()["text"]=="second"
    assert read(scope="b")["source"]=="network"
    for n in (1,2,1):
        doc=read(url="https://example.org/pdf#page="+str(n))
        assert doc["text"]=="page="+str(n)
    assert (root/"gets").read_text().count("/pdf")==1
    for _ in range(2):assert not read(url="https://example.org/private")["stored"]
    assert not read(url="https://example.org/bad")
    db=sqlite3.connect(root/"sources"/("a"*64)/"library.db")
    assert db.execute("SELECT count(*) FROM documents").fetchone()[0]==3
    db.execute("UPDATE documents SET expires=1")
    db.commit()
    assert read()["source"]=="refresh"
    db.close()
    print("shared reads, refresh, old snapshots, expiry, PDF pages, failure, no-store and scope boundaries: PASS")
