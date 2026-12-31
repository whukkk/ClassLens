# Additional frontend audit: same-browser cookie/account switch and stale report download.
# Only synthetic fixtures; never open the installed profile.
from pathlib import Path
import tempfile,csv,io
from playwright.sync_api import sync_playwright,expect
source=Path(__file__).with_name('audit-e2e.py').read_text(encoding='utf8');ns={'__file__':str(Path(__file__))};exec(source[:source.index('def first_setup():')],ns);server=ns['server']
with tempfile.TemporaryDirectory(prefix='cl004-ui-extra-') as tmp,server(tmp) as base,sync_playwright() as pw:
 b=pw.chromium.launch(channel='chrome',headless=True)
 a=b.new_context(extra_http_headers={'Origin':base});lead=b.new_context(extra_http_headers={'Origin':base});mgr=b.new_context(extra_http_headers={'Origin':base})
 pwd='AuditExtra-Ui-789!'
 def req(ctx,method,path,body=None):
  r=ctx.request.fetch(base+path,method=method,data=body);assert r.ok,r.text();return r.json()
 def create(ctx,name,role,classes,subs,target):
  req(ctx,'POST','/api/auth/users',{'username':name,'password':pwd,'confirmPassword':pwd,'displayName':name,'role_code':role,'allowed_grades':['高一'],'allowed_classes':classes,'allowed_subjects':subs})
  if target:req(target,'POST','/api/auth/login',{'username':name,'password':pwd})
 req(a,'POST','/api/auth/setup',{'username':'extraadmin','password':pwd,'confirmPassword':pwd,'displayName':'合成校方','organization':'合成学校','gradeName':'高一','classNames':['甲班','乙班']})
 create(a,'extralead','grade_lead',[],[],lead);create(lead,'extramgr','homeroom_teacher',['甲班'],[],mgr);create(mgr,'extrateach','subject_teacher',['甲班'],['数学'],None)
 uid1=req(a,'POST','/api/students/roster',{'name':'甲班普通学生','no':'A01','className':'甲班'})['student']['student_uid']
 uid2=req(a,'POST','/api/students/roster',{'name':'乙班保密学生','no':'B01','className':'乙班'})['student']['student_uid']
 longname='非常长的学生名称'+('Unicode汉字🌱&<>'*4)
 uid3=req(a,'POST','/api/students/roster',{'name':longname,'no':'LONG03','className':'甲班'})['student']['student_uid']
 ex=req(a,'POST','/api/v45/intake/save',{'title':'审计考试','date':'2026-12-31','classes':['甲班','乙班'],'subjects':[{'name':'数学','full':100}],'scores':[{'uid':uid1,'subject':'数学','status':'PRESENT','score':78},{'uid':uid2,'subject':'数学','status':'PRESENT','score':99},{'uid':uid3,'subject':'数学','status':'ABSENT','score':None}]})['exam']['exam_id']
 # Deliberately simulate a platform where BroadcastChannel is unavailable; actor verification must still prevent stale operations.
 p=a.new_page();p.set_viewport_size({'width':1440,'height':900});p.add_init_script('globalThis.BroadcastChannel=undefined')
 errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto(base);p.locator('body.cl-workspace-ready').wait_for();p.locator('#nav-list [data-view=class-analysis]').click();button=p.locator('[data-heatmap-export]');button.wait_for()
 expect(p.get_by_text('乙班保密学生',exact=True).first).to_be_visible()
 # Change score in a second authorized request while UI still shows 78; regenerated CSV must use durable 83.
 req(a,'PUT','/api/scores',{'examId':ex,'studentUid':uid1,'subject':'数学','status':'PRESENT','score':83,'reason':'隔离审计：其他窗口修改'})
 with p.expect_download(timeout=8000) as latest:
  button.click()
 rows=list(csv.reader(io.StringIO(Path(latest.value.path()).read_text(encoding='utf-8-sig'))))
 assert next(r for r in rows if r[0]=='甲班普通学生')[-1]=='83',rows
 print('PASS stale visible score 78 exported latest server-confirmed score 83 instead',flush=True)
 # Browser context request shares the persistent cookie jar just like logging in in another tab.
 req(a,'POST','/api/auth/login',{'username':'extrateach','password':pwd})
 assert req(a,'GET','/api/auth/status')['user']['role_code']=='subject_teacher'
 assert p.evaluate("window.ClassLensAuth.actorId()")!=req(a,'GET','/api/auth/status')['user']['user_id']
 downloads=[];p.on('download',lambda d:downloads.append(d))
 button.click()
 p.wait_for_timeout(1500)
 if downloads:
  contents=Path(downloads[0].path()).read_text(encoding='utf-8-sig')
  print('BUG: stale heatmap export generated previous administrator data after cookie switched to restricted teacher. Other-class record in exported CSV:', '乙班保密学生' in contents,flush=True)
  raise AssertionError('stale identity generated cached CSV')
 # If a new current account is already authenticated, session invalidation reloads into that account directly.
 expect(p.locator('body.cl-workspace-ready')).to_be_visible()
 expect(p.locator('#cl-current-user')).to_contain_text('extrateach')
 expect(p.get_by_text('乙班保密学生',exact=True)).to_have_count(0)
 assert not errors,errors
 print('PASS stale account heatmap export refused; previous administrator roster not downloaded, restricted account restored',flush=True)
 # Narrow-screen actual navigation, long mixed Unicode/markup-like student name and absent record.
 for width in [390,320]:
  p.set_viewport_size({'width':width,'height':780})
  for view in ['class-analysis','students','reports']:
   p.locator('.mobile-menu-btn').click()
   p.locator('#nav-list [data-view='+view+']').click()
   expect(p.locator('#page-root')).not_to_have_attribute('aria-busy','true')
   assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),(width,view,p.evaluate('document.documentElement.scrollWidth'))
   expect(p.get_by_text('乙班保密学生',exact=True)).to_have_count(0)
  p.keyboard.press('Control+k')
  inp=p.locator('#cmd-input');inp.fill('LONG03')
  expect(p.get_by_text(longname,exact=True)).to_be_visible()
  assert p.locator('#cmd-results img').count()==0
  p.keyboard.press('Escape')
  expect(p.locator('#cmd-backdrop')).not_to_have_class('open')
  print('PASS width',width,'three real nav views fit viewport; markup-like long name shown literally in search; restricted scope retained',flush=True)
 assert not errors,errors
 b.close()


