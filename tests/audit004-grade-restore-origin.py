"""Actual restore warning and imported history origin labels, isolated fictional DB."""
from pathlib import Path
import tempfile,json,uuid
from playwright.sync_api import sync_playwright,expect
source=Path(__file__).with_name('audit-e2e.py').read_text(encoding='utf8')
ns={'__file__':str(Path(__file__))};exec(source[:source.index('def first_setup():')],ns);server=ns['server']
with tempfile.TemporaryDirectory(prefix='cl004-origin-ui-') as tmp,server(tmp) as base,sync_playwright() as pw:
 b=pw.chromium.launch(channel='chrome',headless=True);ctx=b.new_context(extra_http_headers={'Origin':base})
 def req(method,path,body=None):
  r=ctx.request.fetch(base+path,method=method,data=body);assert r.ok,r.text();return r.json()
 req('POST','/api/auth/setup',{'username':'originroot','password':'Origin-Ui-294!','confirmPassword':'Origin-Ui-294!','displayName':'来源校方','organization':'测试学校','gradeName':'高一','classNames':['甲班']})
 uid=req('POST','/api/students/roster',{'name':'来源学生','no':'OR01','className':'甲班'})['student']['student_uid']
 ex=req('POST','/api/v45/intake/save',{'title':'来源考试','date':'2026-12-31','classes':['甲班'],'subjects':[{'name':'数学','full':100}],'scores':[{'uid':uid,'subject':'数学','status':'PRESENT','score':78}]})['exam']['exam_id']
 req('PUT','/api/scores',{'examId':ex,'studentUid':uid,'subject':'数学','status':'PRESENT','score':79,'reason':'本机真实记录'})
 backup=req('GET','/api/data/backup');backup.pop('authentication',None)
 orig=backup['analytics']['scoreHistory'][0];backup['analytics']['scoreHistory'].append({**orig,'id':'external_'+str(uuid.uuid4()),'reason':'外部改分历史'})
 log=backup['analytics']['auditLogs'][0];backup['analytics']['auditLogs'].append({**log,'log_id':'external_'+str(uuid.uuid4()),'detail':'外部审计历史'})
 p=ctx.new_page();messages=[];errors=[];p.on('dialog',lambda d:(messages.append(d.message),d.accept()));p.on('pageerror',lambda e:errors.append(str(e)));p.goto(base);p.locator('body.cl-authenticated').wait_for()
 def go(name):p.locator('#nav-list [data-view="'+name+'"]').click();expect(p.locator('#page-root')).not_to_have_attribute('aria-busy','true')
 go('settings')
 inp=p.locator('input[accept=".json"]').filter(visible=False) if False else p.locator('input[onchange*="restoreJsonBackup"]')
 expect(inp).to_have_count(1)
 with p.expect_response(lambda r:r.url.endswith('/api/data/restore') and r.request.method=='POST') as rr:inp.set_input_files({'name':'外部无签名.json','mimeType':'application/json','buffer':json.dumps(backup,ensure_ascii=False).encode('utf8')})
 assert rr.value.ok,rr.value.text();assert rr.value.json()['sourceVerified'] is False
 expect(p.get_by_text('已恢复备份数据 · 来源未核验',exact=False).first).to_be_visible()
 assert any('来源未核验' in m for m in messages),messages
 go('score-approvals');ext=p.locator('tr').filter(has_text='外部改分历史');expect(ext.get_by_text('导入历史·来源未核验',exact=True)).to_be_visible()
 local=p.locator('tr').filter(has_text='本机真实记录');expect(local.get_by_text('本机记录',exact=True)).to_be_visible()
 go('rbac');expect(p.locator('tr').filter(has_text='外部审计历史').get_by_text('导入历史·来源未核验',exact=False)).to_be_visible()
 assert not errors,errors
 print('PASS 未签名恢复实际返回false；确认、结果、外来成绩历史与审计标示未核验，正常本机历史保留',flush=True);b.close()
