"""Targeted real browser UI follow-through for backend fidelity; test data only."""
from pathlib import Path
import tempfile,urllib.parse,zipfile,json
from playwright.sync_api import sync_playwright,expect
source=Path(__file__).with_name('audit-e2e.py').read_text(encoding='utf8')
ns={'__file__':str(Path(__file__))};exec(source[:source.index('def first_setup():')],ns)
server=ns['server'];pw='Fidelity-Browser-53!test';c1='虚构一班';c2='虚构二班';sub='数学';Q=urllib.parse.quote
errors=[]
def req(ctx,base,method,path,payload=None):
 r=ctx.request.fetch(base+path,method=method,data=payload,headers={'Origin':base});assert r.ok,(method,path,r.status,r.text()[:600]);return r.json()
def get(ctx,base,path):return req(ctx,base,'GET',path)
def post(ctx,base,path,payload):return req(ctx,base,'POST',path,payload)
def pagefor(ctx,base):
 p=ctx.new_page();p.set_default_timeout(12000);p.on('dialog',lambda d:d.accept());p.on('pageerror',lambda e:errors.append(str(e)));p.goto(base);p.locator('body.cl-authenticated').wait_for(state='visible');return p
def go(p,view):
 p.locator('#sidebar [data-view="'+view+'"]').first.click()
 expect(p.locator('#page-root')).not_to_have_attribute('aria-busy','true')
def tab(p,name):p.locator('.seg-tab').filter(has_text=name).first.click()
def button(p,name):return p.get_by_role('button',name=name,exact=True).first
def mut(p,m,path,fn):
 with p.expect_response(lambda r:r.request.method==m and path in r.url,timeout=12000) as info:fn()
 r=info.value;assert r.ok,(m,path,r.status,r.text()[:600]);return r.json()
with tempfile.TemporaryDirectory(prefix='classlens-fidelity-ui-') as tmp,sync_playwright() as app:
 browser=app.chromium.launch(channel='chrome',headless=True)
 with server(tmp) as base:
  a,l,m,t=[browser.new_context(extra_http_headers={'Origin':base},accept_downloads=True) for _ in range(4)]
  post(a,base,'/api/auth/setup',{'username':'schoolqa','password':pw,'confirmPassword':pw,'displayName':'校方QA','organization':'虚构学校','gradeName':'虚构年级','classNames':[c1,c2]})
  def create(ctx,actor,u,role,classes):
   post(actor,base,'/api/auth/users',{'username':u,'password':pw,'confirmPassword':pw,'displayName':u,'role_code':role,'allowed_grades':['虚构年级'],'allowed_classes':classes,'allowed_subjects':[sub] if role=='subject_teacher' else []})
   post(ctx,base,'/api/auth/login',{'username':u,'password':pw})
  create(l,a,'leadqa','grade_lead',[]);create(m,l,'managerqa','homeroom_teacher',[c1]);create(t,m,'teacherqa','subject_teacher',[c1])
  p=pagefor(t,base);go(p,'teaching');tab(p,'教师知识库');p.locator('#res-title').fill('实际知识库测试')
  p.locator('#res-class').select_option(c1);p.locator('#res-subject').select_option(sub);p.locator('#res-content').fill('真实教师正文 {{学生姓名}}')
  expect(p.locator('#res-shared')).not_to_be_checked()
  resource=mut(p,'POST','/api/resources',lambda:button(p,'保存到知识库').click())['resource']
  expect(p.get_by_text('实际知识库测试',exact=True)).to_be_visible()
  assert resource['class_name']==c1 and resource['subject']==sub and not resource['shared']
  button(p,'编辑 / 绑定范围').click();d=p.locator('dialog[open]').last;d.get_by_label('文档标题',exact=True).fill('编辑后的实际知识库');d.get_by_label('共享给绑定班科的教师（是/否）',exact=True).fill('是')
  edited=mut(p,'PUT','/api/resources/'+resource['resource_id'],lambda:d.get_by_role('button',name='保存',exact=True).click())['resource']
  assert edited['version']==2 and edited['shared'];expect(p.get_by_text('编辑后的实际知识库',exact=True)).to_be_visible()
  assert any(r['resource_id']==edited['resource_id'] and not r['canEdit'] for r in get(m,base,'/api/resources')['resources'])
  print('PASS 真实教师知识库创建回显、编辑/版本共享、班管读回不可编辑',flush=True)
  go(p,'teaching');tab(p,'教学计划');p.locator('#pln-cls').select_option(c1);p.locator('#pln-sub').select_option(sub);p.locator('#pln-unit').fill('实际课时测试');p.locator('#pln-hrs').fill('1')
  plan=mut(p,'POST','/api/teaching/plans',lambda:button(p,'保存教学计划').click())['plan'];assert plan['revision']
  done=mut(p,'PUT','/api/teaching/plans/'+plan['plan_id'],lambda:button(p,'完成 +1 课时').click())['plan'];assert done['completed_hours']==1;expect(p.get_by_role('button',name='已完成全部课时')).to_be_disabled()
  button(p,'写教学反思').click();d=p.locator('dialog[open]').last;d.locator('textarea').fill('已实际记录教学反思');updated=mut(p,'PUT','/api/teaching/plans/'+plan['plan_id'],lambda:d.get_by_role('button',name='保存',exact=True).click())['plan'];assert updated['reflection']=='已实际记录教学反思'
  expect(p.get_by_text('已实际记录教学反思',exact=False)).to_be_visible();print('PASS 真实课时完成/上限按钮、反思对话框保存和读回',flush=True)
  pm=pagefor(m,base);go(pm,'reports');expect(pm.get_by_role('heading',name='报告中心',exact=True)).to_be_visible();expect(pm.get_by_text('班级周报',exact=False).first).to_be_visible()
  with pm.expect_download(timeout=12000) as download:pm.get_by_role('button',name='Excel (.xlsx)',exact=True).click()
  target=Path(tmp)/'week.xlsx';download.value.save_as(str(target))
  with zipfile.ZipFile(target) as z:assert 'xl/worksheets/sheet1.xml' in z.namelist();assert '本周' in z.read('xl/worksheets/sheet1.xml').decode('utf8')
  print('PASS 无考试时真实班管周报打开、实际XLSX下载解析',flush=True)
  assert not errors,errors
 browser.close()
