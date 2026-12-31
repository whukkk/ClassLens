"""Actual ClassLens browser/profile/chat UI using a local HTTP protocol fixture ONLY."""
import json,os,subprocess,tempfile,time,urllib.request,shutil,threading,uuid
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
token='CL-'+uuid.uuid4().hex[:12]; separate='NEW-'+uuid.uuid4().hex[:8]; requests=[]; mode='normal'
class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
        self.wfile.write(b'{"data":[{"id":"fixture"}]}')
    def do_POST(self):
        global mode
        if self.path!='/v1/chat/completions' or self.headers.get('Authorization')!='Bearer browser-fixture-only':
            self.send_response(401);self.end_headers();return
        data=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        requests.append(data)
        if mode=='balance':self.send_response(402);self.end_headers();return
        text=token if any(token in str(m.get('content')) for m in data['messages']) else separate
        if not data.get('stream'):
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
            self.wfile.write(json.dumps({'choices':[{'message':{'content':text},'finish_reason':'stop'}]}).encode());return
        self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
        try:
            for part in (text[:4],text[4:]):
                self.wfile.write(('data: '+json.dumps({'choices':[{'delta':{'content':part}}]})+'\n\n').encode());self.wfile.flush()
                time.sleep(1.3 if mode=='slow' else .08)
            self.wfile.write(b'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');self.wfile.flush()
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):pass
fixture=ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=fixture.serve_forever,daemon=True).start()
try:
 with tempfile.TemporaryDirectory(prefix='classlens-ai-rbac-ui-') as temp:
  temp=Path(temp);ready=temp/'ready.json'
  env=dict(os.environ,CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS=str(fixture.server_port))
  with (temp/'server.log').open('w',encoding='utf8') as log:
   proc=subprocess.Popen([shutil.which('node'),str(ROOT/'server/server.cjs'),'--data-dir',str(temp/'data'),'--port','0','--ready-file',str(ready)],env=env,cwd=ROOT,stdin=subprocess.PIPE,stdout=log,stderr=log,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
   try:
    base=None
    for _ in range(150):
       if proc.poll() is not None:raise RuntimeError((temp/'server.log').read_text(encoding='utf8',errors='replace'))
       try:
          info=json.loads(ready.read_text(encoding='utf8'));base=info.get('url') or f"http://127.0.0.1:{info['port']}"
          with urllib.request.urlopen(base+'/api/health',timeout=2):break
       except Exception:base=None
       time.sleep(.1)
    assert base
    with sync_playwright() as pw:
      browser=pw.chromium.launch(channel='chrome',headless=True)
      context=browser.new_context(viewport={'width':1440,'height':1000},permissions=['clipboard-read','clipboard-write'])
      page=context.new_page();page.set_default_timeout(15000)
      errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
      passphrase='Protocol-Test-Only!99'
      page.goto(base,wait_until='domcontentloaded')
      page.locator('#cl-auth').wait_for()
      for k,v in {'username':'fixture-school-root','password':passphrase,'confirmPassword':passphrase,'displayName':'协议验收校方','organization':'虚构测试学校','gradeName':'虚构年级','classNames':'虚构一班,虚构二班'}.items():
          page.locator('[name='+k+']').fill(v)
      page.get_by_role('button',name='建立管理员账号').click()
      try:page.locator('body.cl-authenticated').wait_for()
      except Exception:
          print('AUTH UI diagnostics:',page.locator('body').inner_text()[:500],errors,flush=True);raise
      page.locator('#sidebar [data-view="settings"]').first.click()
      settings=page.locator('.ai5-settings')
      settings.get_by_role('button',name='添加模型配置').click()
      form=settings.locator('.ai5-profile-form')
      form.get_by_label('方案名称').fill('仅测试夹具')
      form.get_by_label('API Base URL').fill(f'http://127.0.0.1:{fixture.server_port}/v1')
      form.get_by_label('API Key').fill('browser-fixture-only')
      form.get_by_label('此接口是本机运行的模型服务').check()
      form.get_by_label('候选模型').fill('fixture')
      form.get_by_label('响应方式').select_option('auto')
      form.get_by_role('button',name='保存配置').click()
      settings.get_by_text('模型配置已保存。可在 AI 助手中选择。').wait_for()
      page.locator('#sidebar [data-view="ai-chat"]').first.click()
      root=page.locator('.ai5-chat-root')
      prompt=root.get_by_role('textbox',name='输入问题')
      status=root.locator('.ai5-feedback');assistant=root.locator('.ai5-assistant .ai5-message-text')
      def send(text):
         prompt.fill(text);root.get_by_role('button',name='发送',exact=True).click()
      send('记住代号 '+token)
      expect(status).to_have_text('回答已保存。');expect(assistant.last).to_have_text(token)
      send('请问刚才的代号')
      expect(status).to_have_text('回答已保存。');expect(assistant.last).to_have_text(token)
      assert requests[-1]['messages'][0]['content'].endswith(token)
      assert len(requests[-1]['messages'])==3
      count=len(requests);root.get_by_role('button',name='重新生成',exact=True).click()
      expect(status).to_have_text('回答已保存。');expect(assistant.last).to_have_text(token)
      assert len(requests)==count+1 and len(requests[-1]['messages'])==3
      assert root.locator('.ai5-user').count()==2
      root.get_by_role('button',name='复制回复').last.click()
      expect(status).to_have_text('回复已复制。');assert page.evaluate('navigator.clipboard.readText()')==token
      print('PASS: actual UI streaming random token, context, retry without duplicate message, real browser clipboard')
      root.get_by_role('button',name='＋ 新建会话').click()
      send('这个新会话有旧代号吗？')
      expect(status).to_have_text('回答已保存。');expect(assistant.last).to_have_text(separate)
      assert len(requests[-1]['messages'])==1 and token not in str(requests[-1])
      mode='slow';send('停止测试')
      root.get_by_role('button',name='停止生成').wait_for();root.get_by_role('button',name='停止生成').click()
      expect(status).to_have_text('已停止生成。');mode='normal'
      # Stop may happen in preflight, so ensure a saved failure in the next turn.
      mode='balance';send('余额测试')
      expect(status).to_contain_text('余额不足')
      mode='normal';root.get_by_role('button',name='重试',exact=True).click()
      expect(status).to_have_text('回答已保存。')
      assert requests[-1]['messages'][-1]['content']=='余额测试'
      print('PASS: UI new-chat isolation, stop, provider balance message and retry')
      page.locator('#sidebar [data-view="settings"]').first.click()
      settings=page.locator('.ai5-settings')
      settings.get_by_role('button',name='编辑',exact=True).click()
      form=settings.locator('.ai5-profile-form');form.get_by_label('响应方式').select_option('json')
      form.get_by_role('button',name='保存配置').click()
      settings.get_by_text('模型配置已保存。可在 AI 助手中选择。').wait_for()
      page.locator('#sidebar [data-view="ai-chat"]').first.click()
      root=page.locator('.ai5-chat-root');prompt=root.get_by_role('textbox',name='输入问题');status=root.locator('.ai5-feedback');assistant=root.locator('.ai5-assistant .ai5-message-text')
      send('普通响应测试')
      expect(status).to_have_text('回答已保存。');expect(assistant.last).to_have_text(separate)
      assert requests[-1]['stream'] is False
      assert not errors,errors
      print('PASS: user-selected ordinary response, actual non-stream request and rendered answer; no UI errors')
      browser.close()
   finally:
      if proc.poll() is None:proc.terminate();proc.wait(timeout=10)
finally:fixture.shutdown();fixture.server_close()
print('LIVE EXTERNAL MODEL: NOT VERIFIED (no authorized real credentials).')
