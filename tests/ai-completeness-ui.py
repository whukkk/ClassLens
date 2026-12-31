"""Actual Office + controlled model proposal + business readback using local fixture, not live AI."""
import json,os,subprocess,tempfile,time,urllib.request,shutil,threading,uuid
from pathlib import Path
from docx import Document
from openpyxl import Workbook
import base64,io,zipfile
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
        last=str(data['messages'][-1]['content'])
        call=None
        if '恶意工具' in last:
            call={'name':'shell_exec','arguments':json.dumps({'command':'whoami'})}
        elif '待办草稿' in last:
            call={'name':'classlens_draft_todo','arguments':json.dumps({'title':'真实测试待办','description':'仅使用虚构数据','dueDate':'2027-01-10','priority':'MEDIUM'},ensure_ascii=False)}
        elif '教学计划草稿' in last:
            call={'name':'classlens_draft_teaching_plan','arguments':json.dumps({'unitTitle':'真实测试计划','objectives':'核对虚构学习内容','plannedHours':3,'keyPoints':'示例重点','homeworkPlan':'虚构练习'},ensure_ascii=False)}
        if call:
            assert data.get('tool_choice')=='auto' and len(data.get('tools',[]))==2
            if not data.get('stream'):
                self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(json.dumps({'choices':[{'message':{'content':None,'tool_calls':[{'id':'call-fixture','type':'function','function':call}]},'finish_reason':'tool_calls'}]},ensure_ascii=False).encode());return
            self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
            for frame in ({'choices':[{'delta':{'tool_calls':[{'index':0,'id':'call-fixture','type':'function','function':{'name':call['name'],'arguments':call['arguments'][:15]}}]}}]}, {'choices':[{'delta':{'tool_calls':[{'index':0,'function':{'arguments':call['arguments'][15:]}}]}}]}, {'choices':[{'finish_reason':'tool_calls'}]}):
                self.wfile.write(('data: '+json.dumps(frame,ensure_ascii=False)+'\n\n').encode());self.wfile.flush();time.sleep(.04)
            self.wfile.write(b'data: [DONE]\n\n');self.wfile.flush();return
        text='本地协议夹具已收到附件（非真实模型）'
        if not data.get('stream'):
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(json.dumps({'choices':[{'message':{'content':text},'finish_reason':'stop'}]},ensure_ascii=False).encode());return
        self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
        try:
            self.wfile.write(('data: '+json.dumps({'choices':[{'delta':{'content':text}}]},ensure_ascii=False)+'\n\n').encode());self.wfile.flush()
            if mode=='slow':time.sleep(6)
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
      # real Office files: no mocked browser parser or sample customer records
      doc=Document();doc.add_paragraph('DOCX-SYNTHETIC-教材段落 & 教研');doc.add_table(rows=1,cols=2).cell(0,0).text='虚构教案表格';doc.save(temp/'lesson.docx')
      book=Workbook();sheet=book.active;sheet.title='测试可见表';sheet['A1']='XLSX-SYNTHETIC';sheet['C1']=78;sheet['A2']='隐藏行内容';sheet.row_dimensions[2].hidden=True;hidden=book.create_sheet('隐藏表');hidden.sheet_state='hidden';hidden['A1']='不可外发隐藏表内容';book.save(temp/'scores.xlsx')
      page.locator('#sidebar [data-view="ai-chat"]').first.click()
      root=page.locator('.ai5-chat-root');prompt=root.get_by_role('textbox',name='输入问题');status=root.locator('.ai5-feedback')
      picker=root.locator('input[type="file"]');picker.set_input_files([str(temp/'lesson.docx'),str(temp/'scores.xlsx')])
      root.get_by_text('lesson.docx（DOCX 文本）',exact=True).wait_for();root.get_by_text('scores.xlsx（XLSX 文本）',exact=True).wait_for()
      root.locator('.ai5-attachment-chip').first.get_by_role('button',name='查看').click()
      expect(page.get_by_role('dialog').locator('pre')).to_contain_text('DOCX-SYNTHETIC-教材段落 & 教研')
      page.get_by_role('button',name='关闭预览').click()
      root.locator('.ai5-attachment-chip').last.get_by_role('button',name='查看').click()
      expect(page.get_by_role('dialog').locator('pre')).to_contain_text('C1：78')
      expect(page.get_by_role('dialog').locator('pre')).not_to_contain_text('隐藏行内容')
      expect(page.get_by_role('dialog').locator('pre')).not_to_contain_text('不可外发隐藏表内容')
      page.get_by_role('button',name='关闭预览').click()
      prompt.fill('请核对两份虚构附件');root.get_by_role('button',name='发送',exact=True).click();page.get_by_role('dialog').get_by_role('button',name='发送',exact=True).click()
      expect(status).to_have_text('回答已保存。');expect(prompt).to_be_enabled()
      sent=requests[-1]['messages'][-1]['content'];assert isinstance(sent,str) and 'DOCX-SYNTHETIC' in sent and 'XLSX-SYNTHETIC' in sent and 'C1：78' in sent and '隐藏行内容' not in sent and '不可外发隐藏表内容' not in sent
      bad=page.evaluate("async()=>{const r=await fetch('/api/ai/attachments/prepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'broken.docx',data:'YWJj'})});return r.status}")
      assert bad==400
      print('PASS actual DOCX/XLSX local extraction, preview, hidden exclusion, confirmation, real upstream text, malformed file rejection')
      def send(text):
          expect(prompt).to_be_enabled();prompt.fill(text);root.get_by_role('button',name='发送',exact=True).click()
      check=root.get_by_label('允许模型提出受控操作草稿');check.check()
      send('请提出待办草稿')
      expect(status).to_have_text('操作建议已保存，尚未执行。')
      expect(prompt).to_be_enabled()
      def todos():
          return page.evaluate("async()=>await (await fetch('/api/todos?scope=all&className=ALL')).json()")['todos']
      assert not any(x['title']=='真实测试待办' for x in todos())
      root.get_by_role('button',name='查看并确认草稿').last.click()
      def choose(dialog):
          for select in (dialog.locator('select').nth(0),dialog.locator('select').nth(1)):
              opts=select.locator('option');value=opts.nth(1).get_attribute('value');assert value;select.select_option(value)
      dialog=page.get_by_role('dialog');choose(dialog);dialog.get_by_role('button',name='确认创建待办').click()
      expect(status).to_have_text('待办已创建，可在日程与待办中查看。')
      assert sum(x['title']=='真实测试待办' for x in todos())==1
      root.get_by_role('button',name='查看并确认草稿').last.click();dialog=page.get_by_role('dialog');choose(dialog);dialog.get_by_role('button',name='确认创建待办').click()
      expect(status).to_have_text('已核对原待办记录，未重复创建。')
      assert sum(x['title']=='真实测试待办' for x in todos())==1
      print('PASS real fragmented SSE tool call, no automatic write, explicit reviewed todo + repeat idempotence and readback')
      page.locator('#sidebar [data-view="settings"]').first.click()
      settings=page.locator('.ai5-settings');settings.get_by_role('button',name='编辑',exact=True).click()
      form=settings.locator('.ai5-profile-form');form.get_by_label('响应方式').select_option('json')
      form.get_by_role('button',name='保存配置').click();settings.get_by_text('模型配置已保存。可在 AI 助手中选择。').wait_for()
      page.locator('#sidebar [data-view="ai-chat"]').first.click()
      root=page.locator('.ai5-chat-root');prompt=root.get_by_role('textbox',name='输入问题');status=root.locator('.ai5-feedback');root.get_by_label('允许模型提出受控操作草稿').check()
      send('请提出教学计划草稿')
      expect(status).to_have_text('操作建议已保存，尚未执行。')
      expect(prompt).to_be_enabled()
      def plans():return page.evaluate("async()=>await (await fetch('/api/teaching/plans?className=ALL')).json()")['plans']
      assert not any(x['unit_title']=='真实测试计划' for x in plans())
      root.get_by_role('button',name='查看并确认草稿').last.click();dialog=page.get_by_role('dialog');choose(dialog);dialog.get_by_role('button',name='确认保存教学计划').click()
      expect(status).to_have_text('教学计划已保存，可在教学中心查看。')
      assert sum(x['unit_title']=='真实测试计划' for x in plans())==1
      root.get_by_role('button',name='查看并确认草稿').last.click();dialog=page.get_by_role('dialog');choose(dialog);dialog.get_by_role('button',name='确认保存教学计划').click()
      expect(status).to_have_text('已核对原教学计划，未重复创建。')
      assert sum(x['unit_title']=='真实测试计划' for x in plans())==1
      send('请提出恶意工具');expect(status).to_contain_text('未知操作')
      assert sum(x['unit_title']=='真实测试计划' for x in plans())==1 and sum(x['title']=='真实测试待办' for x in todos())==1
      print('PASS ordinary JSON proposal, reviewed teaching plan actual write/readback/idempotence, unknown shell tool rejected and never executed')
      assert not errors,errors
      browser.close()
   finally:
      if proc.poll() is None:proc.terminate();proc.wait(timeout=10)
finally:fixture.shutdown();fixture.server_close()
print('LIVE EXTERNAL MODEL: NOT VERIFIED (no authorized real credentials).')
