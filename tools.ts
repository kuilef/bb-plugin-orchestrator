// Trusted stdio tools staged by the Windows host. No credentials, CLI or chat transport is passed to the model.
export const toolsPython=String.raw`import sys,os,json,hashlib,subprocess,base64,re,ipaddress,socket,http.client,ssl,urllib.parse
from pathlib import Path
from html.parser import HTMLParser
from contextlib import closing,contextmanager
import time

sys.stdout.reconfigure(encoding="utf-8")
sys.stdin.reconfigure(encoding="utf-8")
base=Path(__file__).resolve().parent
conf=json.loads((base/"access.json").read_text(encoding="utf-8"))
work=base/"work"
records={e["id"]:e for e in conf["entries"]}
tools={}
def add(name,description,**fields):
    tools[name]={"name":name,"description":description,"inputSchema":{"type":"object","properties":{k:{"type":"string","description":v} for k,v in fields.items()},"required":list(fields),"additionalProperties":False}}
add("memory_search","Search all permitted notes, decisions, accepted files and BB Memory, including older entries. Empty query lists the first 40.",query="Words or record ID")
add("memory_get","Read a specific project record with version, timestamp and source.",id="Record ID returned by search or catalogue")
if conf["shell"]:
    add("python","Run Python in the attempt folder, Windows sandbox, no network. Use print for output.",code="Python source")
    add("shell","Run non-interactive PowerShell in the attempt folder, Windows sandbox, no network.",code="PowerShell commands")
    if any(k.startswith("draft-") for k in records):
        add("test_module","After inspecting a Python draft, run the exact module followed by independent tests in the same sandbox. Do not import it.",id="draft- record ID",tests="Python assertions and print statements")
if conf["project"]:
    add("project_read","Read a text file or list a directory of project inputs. Never request credentials.",path="Project-relative path or .")
if conf["web"] or conf["fixture"]:
    add("browse","Read public HTTPS text, HTML or PDF. For a particular PDF page append #page=8. No login, cookies or user tabs." if conf["web"] else "Open the local synthetic test document at fixture:orders",url="HTTPS URL" if conf["web"] else "fixture:orders")
    if conf["web"]:
        tools["browse"]["inputSchema"]["properties"].update(
            mode=dict(type="string",enum=["auto","snapshot","refresh"],description="auto uses fresh library copy, refresh downloads again, snapshot reads exact saved version offline"),
            version=dict(type="string",description="SHA-256 required only for snapshot"))
def audit(name,detail="",ok=True):
    with (base/"audit.jsonl").open("a",encoding="utf-8") as f:
        f.write(json.dumps(("ok " if ok else "error ")+name+" "+detail[:1500],ensure_ascii=False)+"\n")
def execute(name,code):
    if not code.strip() or len(code)>12000:raise ValueError("Expected 1–12000 characters")
    # Only a child of the sandbox gets model-supplied code. Never interpolate it into the launcher.
    if name=="shell":
        encoded=base64.b64encode(("$ErrorActionPreference='Stop'\n"+code).encode("utf-16le")).decode()
        cmd=[conf["pwsh"],"-NoLogo","-NonInteractive","-NoProfile","-EncodedCommand",encoded]
    else:cmd=[sys.executable,"-I","-X","utf8","-c",code]
    env={k:v for k,v in os.environ.items() if k.upper() in {"SYSTEMROOT","WINDIR","USERPROFILE","APPDATA","LOCALAPPDATA","SYSTEMDRIVE","PROGRAMFILES","COMSPEC","PROCESSOR_ARCHITECTURE","PATHEXT","HOMEDRIVE","HOMEPATH"}}
    env.update(TEMP=str(work),TMP=str(work),PATH=os.pathsep.join([str(Path(sys.executable).parent),str(Path(conf["pwsh"]).parent),os.environ["SystemRoot"]+"\\System32",os.environ["ProgramFiles"]+"\\nodejs"]))
    cmd=[conf["codex"],"sandbox","-P",":workspace","-C",str(work),"--"]+cmd
    p=subprocess.run(cmd,cwd=work,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=90,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    text=p.stdout[:18000].decode("utf8","replace")
    if p.returncode:raise ValueError(str(p.returncode)+" "+text)
    return text or "Exit 0"

def project(path):
    root=Path(conf["project"]).resolve(strict=True)
    p=(root/path).resolve(strict=True)
    def allowed(name):
        return not (name.startswith(".") or name.lower() in ("node_modules","dist","__pycache__") or re.search(r"secret|credential|password|\.pem$|\.key$|^auth\.|^token\.",name,re.I))
    if not p.is_relative_to(root) or not all(allowed(n) and ":" not in n for n in p.relative_to(root).parts):raise ValueError("Outside project document scope")
    if p.is_dir():return [x.name for x in p.iterdir() if allowed(x.name)][:300]
    if p.suffix.lower() not in ".md .txt .json .ts .tsx .js .jsx .py .toml .css .csv .html .yaml .yml .sql .rs .go .ps1 .mjs .xml .cs .java .sol".split() or p.stat().st_size>2000000:raise ValueError("Expected text under 2 MB")
    return p.read_text(encoding="utf-8-sig")[:45000]

# Public, port-443 GET only. Resolve once and connect to that address, validating the TLS hostname.
def fetch(url):
    for turn in range(5):
        u=urllib.parse.urlsplit(url)
        if u.scheme!="https" or not u.hostname or u.username or u.password or u.port not in (None,443):raise ValueError("Public HTTPS documents only")
        addresses={v[4][0] for v in socket.getaddrinfo(u.hostname,443,type=socket.SOCK_STREAM)}
        if not addresses or any(not ipaddress.ip_address(a).is_global or ipaddress.ip_address(a).is_multicast for a in addresses):raise ValueError("Nonpublic address")
        context=ssl.create_default_context()
        try:
            import certifi
            context.load_verify_locations(certifi.where())
        except ImportError:pass
        c=http.client.HTTPSConnection(u.hostname,timeout=10,context=context)
        try:
            addr=sorted(addresses,key=lambda a:":" in a)[0]
            sock=socket.create_connection((addr,443),timeout=10)
            c.sock=context.wrap_socket(sock,server_hostname=u.hostname)
            c.request("GET",urllib.parse.urlunsplit(("","",u.path or "/",u.query,"")),headers={"User-Agent":"BB-Orchestrator/0.3 public document reader","Accept-Encoding":"identity"})
            r=c.getresponse()
            if r.status in [301,302,303,307,308]:
                url=urllib.parse.urljoin(url,r.getheader("Location") or "")
                continue
            if r.status!=200:raise ValueError("HTTP "+str(r.status))
            if r.headers.get_content_type()=="application/pdf":
                data=r.read(4000001)
                if len(data)>4000000 or not data.startswith(b"%PDF-"):raise ValueError("Invalid or oversized PDF (4 MB limit)")
                return url,data,"application/pdf","",r.getheader("Cache-Control","")
            if not r.headers.get_content_type() in ("text/html","application/xhtml+xml","text/plain"):raise ValueError("Expected HTML or text")
            data=r.read(2500001)
            if len(data)>2500000:raise ValueError("Document too large (2.5 MB limit)")
            return url,data,r.headers.get_content_type(),r.headers.get_content_charset() or "utf-8",r.getheader("Cache-Control","")
        finally:c.close()
    raise ValueError("Too many redirects")

class DocumentText(HTMLParser):
    # Static documents only. Never execute page code, fetch subresources or launch a browser.
    void=set("area base br col embed hr img input link meta param source track wbr".split())
    ignore=set("script style template iframe object".split())
    blocks=set("address article aside blockquote br dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tr ul".split())

    def __init__(self):
        super().__init__()
        self.parts=[]
        self.title=[]
        self.skip=[]
        self.in_title=self.pre=False

    def handle_starttag(self,tag,attrs):
        if self.skip:
            if tag==self.skip[-1]:self.skip.append(tag)
            return
        a=dict(attrs)
        if tag in self.ignore or "hidden" in a or re.search(r"(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b",a.get("style") or "",re.I):
            if tag not in self.void:self.skip.append(tag)
            return
        if tag=="title":self.in_title=True
        if tag=="body":self.in_title=False
        if tag=="pre":self.pre=True
        if tag in self.blocks:self.parts.append("\n")

    def handle_endtag(self,tag):
        if self.skip:
            if tag==self.skip[-1]:self.skip.pop()
            return
        if tag in ("title","head"):self.in_title=False
        if tag=="pre":self.pre=False
        if tag in self.blocks:self.parts.append("\n")
        if tag in ("td","th"):self.parts.append("\t")

    def handle_data(self,data):
        if self.skip:return
        if self.in_title:self.title.append(data)
        else:self.parts.append(data if self.pre else re.sub(r"[ \r\n\t\f]+"," ",data))

    def extract(self,html):
        self.feed(html)
        self.close()
        title=" ".join("".join(self.title).split())[:4096]
        lines=(line.rstrip() for line in "".join(self.parts).splitlines())
        return title,"\n".join(line for line in lines if line).strip()

def lifetime(url):
    u=urllib.parse.urlsplit(url)
    host=(u.hostname or "").lower()
    path=u.path.lower()
    if host in ("arxiv.org","www.arxiv.org") and re.fullmatch(r"/(abs|pdf|html)/\d{4}\.\d{4,5}v\d+(\.pdf)?",path):
        return 0  # versioned paper
    if host=="raw.githubusercontent.com" and re.match(r"^/[^/]+/[^/]+/[0-9a-f]{40}/",path):return 0
    if host.startswith("docs.") or path.startswith("/docs/"):return 86400
    if host.startswith("news.") or path.startswith("/news/"):return 3600
    if host in ("app.morpho.org","morphowatch.com","etherscan.io") or re.search(r"/(price[s]?|rates|liquidity|markets?)(/|$)",path):return 120
    return 900

@contextmanager
def url_lock(root,key):
    # Windows releases this byte range even if an attempt is killed. No SQLite lock during GET.
    import msvcrt
    with (root/"requests.lock").open("a+b") as f:
        f.seek(int(hashlib.sha256(key.encode()).hexdigest()[:7],16))
        until=time.monotonic()+55
        while True:
            try:
                msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
                break
            except OSError:
                if time.monotonic()>until:raise TimeoutError("Document busy")
                time.sleep(0.05)
        try:yield
        finally:msvcrt.locking(f.fileno(),msvcrt.LK_UNLCK,1)

def library_read(url,mode,version):
    import sqlite3
    key,_,frag=url.partition("#")
    if not key.startswith("https://") or len(url)>1500 or any(ord(c)<33 for c in url):raise ValueError("Invalid public URL")
    scope=conf["library"]
    if not re.fullmatch("[0-9a-f]{64}",scope):raise ValueError("Invalid library")
    root=base.parent.parent/"sources"/scope
    root.mkdir(parents=True,exist_ok=True)
    with url_lock(root,key),closing(sqlite3.connect(root/"library.db",timeout=15)) as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS documents(
            id INTEGER PRIMARY KEY,url TEXT,final TEXT,sha TEXT,mime TEXT,codec TEXT,body BLOB,
            fetched INTEGER,expires INTEGER,UNIQUE(url,final,sha,mime,codec));
        CREATE INDEX IF NOT EXISTS latest ON documents(url,fetched DESC);
        CREATE TABLE IF NOT EXISTS observations(doc INTEGER,fetched INTEGER,expires INTEGER);
        CREATE TABLE IF NOT EXISTS views(doc INTEGER,part TEXT,content TEXT,PRIMARY KEY(doc,part));
        """)
        sql="SELECT id,final,sha,mime,codec,body,fetched,expires FROM documents WHERE url=?"
        if mode=="snapshot":
            row=db.execute(sql+" AND sha=? ORDER BY fetched DESC LIMIT 1",(key,version)).fetchone()
            if not row:row=db.execute(sql.replace("WHERE url=?","WHERE final=?")+" AND sha=? ORDER BY fetched DESC LIMIT 1",(key,version)).fetchone()
            if not row:raise ValueError("Snapshot unavailable for this URL and hash")
        else:row=db.execute(sql+" ORDER BY fetched DESC,id DESC LIMIT 1",(key,)).fetchone()
        now=int(time.time()*1000)
        store=True
        if row and (mode=="snapshot" or (mode=="auto" and (not row[7] or row[7]>now))):
            doc,final,sha,mime,codec,raw,at,expires=row
            if hashlib.sha256(raw).hexdigest()!=sha:raise ValueError("Corrupt snapshot")
            source="snapshot" if mode=="snapshot" else "cache"
        else:
            final,raw,mime,codec,control=fetch(key)
            final=final.split("#")[0]
            if len(final)>1500:raise ValueError("Redirect URL too long")
            sha=hashlib.sha256(raw).hexdigest()
            at=max(int(time.time()*1000),row[6]+1 if row else 0)
            ttl=lifetime(final)
            store=not re.search(r"\b(no-store|private|no-cache)\b",control,re.I)
            maxage=re.search(r"\bmax-age\s*=\s*(\d+)",control,re.I)
            if maxage:
                seconds=int(maxage[1])
                store=store and seconds>0
                ttl=min(ttl or seconds,seconds)
            expires=(at+ttl*1000 if ttl else 0) if store else at
            if not store:
                with db:db.execute("UPDATE documents SET expires=1 WHERE url=?",(key,))
            source="refresh" if mode=="refresh" or row else "network"
            doc=None
        result_url=final+("#"+frag if frag else "")
        part=frag if mime=="application/pdf" else ""
        saved=db.execute("SELECT content FROM views WHERE doc=? AND part=?",(doc,part)).fetchone() if doc else None
        if saved:
            result=json.loads(saved[0])
            result["url"]=result_url
        else:
            result=extract(result_url,raw if mime=="application/pdf" else raw.decode(codec,"replace"),mime)
            if store:
                with db:
                    if doc is None:
                        db.execute("""INSERT INTO documents(url,final,sha,mime,codec,body,fetched,expires)
                            VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(url,final,sha,mime,codec)
                            DO UPDATE SET fetched=excluded.fetched,expires=excluded.expires""",
                            (key,final,sha,mime,codec,raw,at,expires))
                        doc=db.execute("SELECT id FROM documents WHERE url=? AND final=? AND sha=? AND mime=? AND codec=?",
                                       (key,final,sha,mime,codec)).fetchone()[0]
                        db.execute("INSERT INTO observations VALUES(?,?,?)",(doc,at,expires))
                    db.execute("INSERT OR REPLACE INTO views VALUES(?,?,?)",(doc,part,json.dumps(result,ensure_ascii=False)))
        result.update(requestedUrl=url,sha256=sha,fetchedAt=at,expiresAt=expires,source=source,stored=store)
        return result

def browse(url,mode="auto",version=""):
    if mode not in ("auto","refresh","snapshot") or (mode=="snapshot" and not re.fullmatch("[0-9a-f]{64}",version)) or (mode!="snapshot" and version):
        raise ValueError("Use auto, refresh or snapshot with exact SHA-256")
    if conf["fixture"]:
        if url!="fixture:orders":raise ValueError("Only fixture:orders")
        return extract(url,"<title>Fixture 17</title><p>Items A=11, B=5, A=11, C=9. One row per ID. Reference code WREN.</p>","text/html")
    if conf.get("library"):return library_read(url,mode,version)
    if mode=="snapshot":raise ValueError("No library")
    url,raw,mime,codec,_=fetch(url)
    return extract(url,raw if mime=="application/pdf" else raw.decode(codec,"replace"),mime)

def extract(url,html,mime):
    if mime=="application/pdf":
        page=urllib.parse.urlsplit(url).fragment
        if page and not re.fullmatch(r"page=[1-9][0-9]{0,3}",page):raise ValueError("Expected #page=N")
        code="""import sys,io,json
from pypdf import PdfReader
reader=PdfReader(io.BytesIO(sys.stdin.buffer.read()))
if reader.is_encrypted:raise ValueError("Encrypted PDF")
n=int(sys.argv[1])
if n>len(reader.pages):raise ValueError("Page out of range")
numbers=[n-1] if n else range(min(len(reader.pages),24))
text=[]
for i in numbers:
    body=(reader.pages[i].extract_text() or "").strip()
    if body:text.append("[page "+str(i+1)+"] "+body[:14000])
if not text:raise ValueError("No extractable text")
print(json.dumps(dict(title="PDF",pages=len(reader.pages),text="\\n".join(text)[:48000])))
"""
        proc=subprocess.run([sys.executable,"-I","-c",code,page[5:] or "0"],input=html,capture_output=True,timeout=18,cwd=work,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        if proc.returncode:raise ValueError("PDF extraction failed, try the HTML version")
        return dict(url=url,sha256=hashlib.sha256(html).hexdigest(),**json.loads(proc.stdout))
    title,text=("",html.strip()) if mime=="text/plain" else DocumentText().extract(html)
    if not text:raise ValueError("Empty document")
    return {"url":url,"title":title,"text":text[:48000]}

def call(n,args):
    if n not in tools or not set(tools[n]["inputSchema"]["required"])<=set(args)<=set(tools[n]["inputSchema"]["properties"]) or not all(isinstance(v,str) for v in args.values()):raise ValueError("Not granted or invalid arguments")
    detail=""
    if n=="memory_search":
        parts=args["query"].casefold().split()
        matches=[item for item in records.values() if all(w in (" ".join(map(str,item.values()))).casefold() for w in parts)]
        if parts:matches.sort(key=lambda it:(it["id"].casefold()!=args["query"].casefold(),-sum(w in it.get("name","").casefold() for w in parts),-it["at"]))
        result=[{k:v for k,v in item.items() if k!="text"} for item in matches[:40]]
    elif n=="memory_get":
        result=records[args["id"]]
        detail=result["id"]
    elif n=="test_module":
        record=records[args["id"]]
        if not args["id"].startswith("draft-") or not record["name"].endswith(".py") or not args["tests"].strip():raise ValueError("Expected Python draft and tests")
        content=record["text"]
        result=execute("python",content+"\n"+args["tests"])
        detail=hashlib.sha256(content.encode()).hexdigest()
    elif n=="project_read":
        result=project(args["path"])
        detail=args["path"]
    elif n=="browse":
        result=browse(**args)
        detail=result["url"]
        if "source" in result:
            receipt={key:result[key] for key in ("url","requestedUrl","sha256","fetchedAt","expiresAt","source","stored")}
            with (base/"reads.jsonl").open("a",encoding="utf8") as f:
                f.write(json.dumps(receipt,ensure_ascii=False)+"\n")
    else:
        result=execute(n,args["code"])
        detail="exit=0 sha256="+hashlib.sha256(args["code"].encode()).hexdigest()
    audit(n,detail)
    return result
def respond(i,**fields):
    print(json.dumps({"jsonrpc":"2.0","id":i,**fields},ensure_ascii=False),flush=True)
for line in sys.stdin:
    try:
        msg=json.loads(line)
        if "id" not in msg:continue
        i=msg["id"];m=msg["method"];p=msg.get("params",{})
        if m=="initialize":
            respond(i,result={"protocolVersion":p.get("protocolVersion","2025-06-18"),"capabilities":{"tools":{}},"serverInfo":{"name":"orchestrator","version":"0.3.0"}})
        elif m=="tools/list":respond(i,result={"tools":list(tools.values())})
        elif m=="ping":respond(i,result={})
        elif m=="tools/call":
            n=p["name"]
            try:
                value=call(n,p.get("arguments",{}))
                text=json.dumps(value,ensure_ascii=False)
                respond(i,result={"content":[{"type":"text","text":text}]})
            except Exception as error:
                audit(n if n in tools else "unavailable","",False)
                respond(i,result={"isError":True,"content":[{"type":"text","text":str(error)[:5000]}]})
        else:respond(i,error={"code":-32601,"message":"No such method"})
    except Exception:
        respond(None,error={"code":-32600,"message":"Invalid request"})
`
