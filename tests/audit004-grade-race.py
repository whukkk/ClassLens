"""Actual score editing race: stale dialog must not overwrite intervening real save."""
from pathlib import Path
import tempfile
from playwright.sync_api import sync_playwright,expect
source=Path(__file__).with_name('audit-e2e.py').read_text(encoding='utf8');ns={'__file__':str(Path(__file__))};exec(source[:source.index('def first_setup():')],ns);server=ns['server']
with tempfile.TemporaryDirectory(prefix='cl004-edit-race-') as tmp,server(tmp) as base,sync_playwright() as pw:
 b=pw.chromium.launch(channel='chrome',headless=True);a=b.new_context(extra_http_headers={'Origin':base})
 def req(method,path,body=None):
  r=a.request.fetch(base+path,method=method,data=body);assert r.ok,r.text();return r.json()
 req('POST','/api/auth/setup',{'username':'raceadmin','password':'Race-Ui-294!','confirmPassword':'Race-Ui-294!','displayName':'并发校方','organization':'测试学校','gradeName':'高一','classNames':['甲班']})
 uid=req('POST','/api/students/roster',{'name':'并发生','no':'R1','className':'甲班'})['student']['student_uid']
 ex=req('POST','/api/v45/intake/save',{'title':'并发考试','date':'2026-12-31','classes':['甲班'],'subjects':[{'name':'数学','full':100}],'scores':[{'uid':uid,'subject':'数学','status':'PRESENT','score':78}]})['exam']['exam_id']
 p=a.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.on('dialog',lambda d:d.accept());p.goto(base);p.locator('body.cl-authenticated').wait_for();p.locator('#nav-list [data-view=scores]').click()
 # Server changes while user sees original 78 on screen; opening dialog must fetch 80.
 req('PUT','/api/scores',{'examId':ex,'studentUid':uid,'subject':'数学','status':'PRESENT','score':80,'reason':'另一窗口第一次修改'})
 p.get_by_role('button',name='78',exact=True).click();d=p.locator('dialog[open]').last;expect(d.locator('input[type=number]')).to_have_value('80')
 d.locator('input[type=number]').fill('90');d.locator('textarea').fill('本窗口修改')
 req('PUT','/api/scores',{'examId':ex,'studentUid':uid,'subject':'数学','status':'PRESENT','score':85,'reason':'另一窗口第二次修改'})
 with p.expect_response(lambda r:r.url.endswith('/api/scores') and r.request.method=='PUT') as rr:d.get_by_role('button',name='确认改分').click()
 assert rr.value.status==409,rr.value.text()
 assert req('GET','/api/v45/intake/context?examId='+ex)['scores'][0]['score']==85
 expect(p.get_by_role('button',name='85',exact=True)).to_be_visible()
 assert not errors,errors
 print('PASS dialog fetches actual 80; concurrent update 85 not overwritten by stale 90, 409 and UI refresh',flush=True);b.close()
