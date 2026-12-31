"""Real teacher report preview/download/type scope: other teacher record excluded."""
from pathlib import Path
import tempfile,zipfile,json
from playwright.sync_api import sync_playwright,expect
source=Path(__file__).with_name('audit-e2e.py').read_text(encoding='utf8');ns={'__file__':str(Path(__file__))};exec(source[:source.index('def first_setup():')],ns);server=ns['server']
with tempfile.TemporaryDirectory(prefix='cl004-report-ui-') as tmp,server(tmp) as base,sync_playwright() as pw:
 b=pw.chromium.launch(channel='chrome',headless=True);a=b.new_context(extra_http_headers={'Origin':base});t=b.new_context(extra_http_headers={'Origin':base});l=b.new_context(extra_http_headers={'Origin':base});m=b.new_context(extra_http_headers={'Origin':base});other=b.new_context(extra_http_headers={'Origin':base})
 pwd='Report-Ui-999!'
 def req(ctx,method,path,body=None):
  r=ctx.request.fetch(base+path,method=method,data=body);assert r.ok,r.text();return r.json()
 def create(ctx,name,role,classes,subs,target):
  req(ctx,'POST','/api/auth/users',{'username':name,'password':pwd,'confirmPassword':pwd,'displayName':name,'role_code':role,'allowed_grades':['高一'],'allowed_classes':classes,'allowed_subjects':subs})
  req(target,'POST','/api/auth/login',{'username':name,'password':pwd})
 req(a,'POST','/api/auth/setup',{'username':'reportroot','password':pwd,'confirmPassword':pwd,'displayName':'报告校方','organization':'测试学校','gradeName':'高一','classNames':['甲班']})
 create(a,'reportlead','grade_lead',[],[],l);create(l,'reportmgr','homeroom_teacher',['甲班'],[],m);create(m,'reportteach','subject_teacher',['甲班'],['数学'],t);create(m,'reportother','subject_teacher',['甲班'],['数学'],other)
 uid=req(a,'POST','/api/students/roster',{'name':'测试学生','no':'RP01','className':'甲班'})['student']['student_uid']
 ex=req(a,'POST','/api/v45/intake/save',{'title':'报告考试','date':'2026-12-31','classes':['甲班'],'subjects':[{'name':'数学','full':100}],'scores':[{'uid':uid,'subject':'数学','status':'PRESENT','score':78}]})['exam']['exam_id']
 for ctx,txt in [(t,'本人沟通文本记录'),(other,'另一教师沟通文本')]:
  req(ctx,'POST','/api/comms/draft',{'examId':ex,'className':'甲班','studentUid':uid,'subject':'数学','scenario':'post_exam','style':'warm','content':txt})
 p=t.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto(base);p.locator('body.cl-authenticated').wait_for();p.locator('#nav-list [data-view=reports]').click()
 expect(p.get_by_text('本人沟通记录表',exact=True)).to_be_visible()
 with p.expect_response(lambda r:'/api/reports/preview?' in r.url and 'comm_log' in r.url) as rr:p.get_by_text('本人沟通记录表',exact=True).click()
 assert rr.value.ok,rr.value.text()
 expect(p.get_by_text('本人沟通文本记录',exact=True)).to_be_visible();expect(p.get_by_text('另一教师沟通文本',exact=True)).to_have_count(0)
 with p.expect_download() as dw:p.get_by_role('button',name='Word (.docx)',exact=True).click()
 with zipfile.ZipFile(dw.value.path()) as z:raw=z.read('word/document.xml').decode('utf8')
 assert '本人沟通文本记录' in raw and '另一教师沟通文本' not in raw
 expect(p.locator('#nav-list [data-view=communications]')).not_to_be_visible()
 p.locator('#nav-list [data-view=templates]').click();p.locator('#tpl-name').fill('本人沟通模板');p.locator('#tpl-report-type').select_option(label='本人沟通记录表');p.locator('#tpl-report-title').fill('本人报告模板标题')
 with p.expect_response(lambda r:r.url.endswith('/api/templates') and r.request.method=='POST') as rr:p.get_by_role('button',name='保存模板',exact=True).click()
 assert rr.value.ok,rr.value.text()
 expect(p.get_by_text('本人沟通模板',exact=True)).to_be_visible()
 assert not errors,errors
 print('PASS 教师本人报告实际预览/下载只含本人已授权记录，未开放家校工作台',flush=True);b.close()
