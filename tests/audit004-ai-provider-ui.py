"""Real browser/provider boundary integration; temporary profile and two loopback fixtures only."""
import json,os,shutil,subprocess,tempfile,threading,time,urllib.request
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright,expect

ROOT=Path(__file__).resolve().parents[1]
seen={'A':[],'B':[]}

def provider(name):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args):pass
        def do_POST(self):
            data=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            seen[name].append(data)
            if name=='A':
                self.send_response(500);self.end_headers();return
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
            self.wfile.write(json.dumps({'choices':[{'message':{'content':'Fixture B result'},'finish_reason':'stop'}]}).encode())
    s=ThreadingHTTPServer(('127.0.0.1',0),Handler)
    threading.Thread(target=s.serve_forever,daemon=True).start()
    return s

a,b=provider('A'),provider('B')
try:
    with tempfile.TemporaryDirectory(prefix='classlens-provider-ui-') as d:
        d=Path(d);ready=d/'ready.json'
        env=dict(os.environ,CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS=f'{a.server_port},{b.server_port}')
        with (d/'server.log').open('w',encoding='utf-8') as log:
            proc=subprocess.Popen([shutil.which('node'),str(ROOT/'server/server.cjs'),'--data-dir',str(d/'data'),'--port','0','--ready-file',str(ready)],cwd=ROOT,env=env,stdin=subprocess.PIPE,stdout=log,stderr=log,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            try:
                base=None
                for _ in range(200):
                    if proc.poll() is not None:raise RuntimeError((d/'server.log').read_text(encoding='utf-8',errors='replace'))
                    try:
                        base=json.loads(ready.read_text(encoding='utf-8'))['url']
                        with urllib.request.urlopen(base+'/api/health',timeout=2):break
                    except Exception:base=None
                    time.sleep(.1)
                assert base
                with sync_playwright() as pw:
                    browser=pw.chromium.launch(channel='chrome',headless=True)
                    page=browser.new_page(viewport={'width':1440,'height':1000});page.set_default_timeout(15000)
                    errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
                    page.goto(base,wait_until='domcontentloaded');page.locator('#cl-auth').wait_for()
                    for k,v in {'username':'provider-fixture','password':'Fixture-Only-123','confirmPassword':'Fixture-Only-123','displayName':'虚构管理员','organization':'虚构学校','gradeName':'虚构年级','classNames':'虚构一班'}.items():page.locator('[name='+k+']').fill(v)
                    page.get_by_role('button',name='建立管理员账号').click();page.locator('body.cl-authenticated').wait_for()
                    for name,port in [('A',a.server_port),('B',b.server_port)]:
                        result=page.evaluate("""async ([name,port])=>{const r=await fetch('/api/ai/profiles',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,baseUrl:'http://localhost:'+port+'/v1',allowLocal:true,models:[name],responseMode:'json'})});return {status:r.status,data:await r.json()}}""",[name,port])
                        assert result['status']==201,result
                    page.locator('#sidebar [data-view="ai-chat"]').first.click()
                    root=page.locator('.ai5-chat-root');pick=root.get_by_role('combobox',name='当前对话模型')
                    prompt=root.get_by_role('textbox',name='输入问题');status=root.locator('.ai5-feedback')
                    expect(pick).to_be_enabled();expect(prompt).to_be_enabled()
                    def chats():
                        return page.evaluate("async()=>{const r=await fetch('/api/ai/chats');return (await r.json()).chats}")
                    def send(text):
                        prompt.fill(text);root.get_by_role('button',name='发送',exact=True).click()
                    def failed():
                        root.get_by_role('button',name='重试',exact=True).wait_for()
                        expect(prompt).to_be_enabled()
                    def succeeded():
                        expect(status).to_have_text('回答已保存。');expect(prompt).to_be_enabled()
                    pick.select_option(label='A');send('failed confidential original');failed()
                    old=chats();assert len(old)==1 and not old[0]['providerLocked']
                    pick.select_option(label='B');send('new recipient message')
                    dlg=page.get_by_role('dialog');expect(dlg).to_contain_text('不发送失败的历史问题')
                    dlg.get_by_role('button',name='确认切换并发送').click();succeeded()
                    new=chats();assert len(new)==1 and old[0]['id']==new[0]['id'] and new[0]['providerLocked']
                    assert seen['B'][-1]['messages']==[{'role':'user','content':'new recipient message'}],seen
                    pick.select_option(label='A');root.get_by_role('button',name='重新生成',exact=True).click()
                    expect(status).to_contain_text('必须使用原会话所属的模型服务');assert len(seen['A'])==1
                    send('new service new chat');expect(dlg).to_contain_text('新建会话')
                    dlg.get_by_role('button',name='新建会话',exact=True).click();failed()
                    retries=chats();assert len(retries)==2
                    pick.select_option(label='B');root.get_by_role('button',name='重试',exact=True).click()
                    expect(dlg).to_contain_text('上次问题与附件将发送至新模型服务')
                    dlg.get_by_role('button',name='确认切换并发送').click();succeeded()
                    assert seen['B'][-1]['messages']==[{'role':'user','content':'new service new chat'}],seen
                    assert len(chats())==2
                    assert not errors,errors
                    browser.close()
                    print('PASS browser: same-chat empty failure confirmation, no failed history forwarded, completed provider locked, explicit fresh chat and cross-provider retry confirmed; 0 JS errors')
            finally:
                if proc.poll() is None:proc.terminate();proc.wait(timeout=10)
finally:
    for s in [a,b]:s.shutdown();s.server_close()
