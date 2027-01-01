from pathlib import Path
import runpy, tempfile,json,os,urllib.parse,time,sys
from playwright.sync_api import sync_playwright, expect
wd=Path(__file__).resolve().parents[1]
art=Path(os.environ['CL_REPORT_DIR']) if 'CL_REPORT_DIR' in os.environ else None
out=wd/'tests'
os.environ['PATH']=str(wd/'runtime')+os.pathsep+os.environ['PATH']
h=runpy.run_path(str(wd/'tests/audit005-frontend-regression.py'))
server,request,newuser=[h[k] for k in ('server','request','newuser')]
server.__wrapped__.__globals__['ROOT']=wd
cl,cl2='初一甲班','初一乙班'
pwd=h['USER_PASSWORD']
with tempfile.TemporaryDirectory(prefix='班镜 R28 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
 b=pw.chromium.launch(channel="chrome",headless=True)
 def ctx():return b.new_context(viewport={'width':1440,'height':920},extra_http_headers={'Origin':base})
 admin=ctx()
 def post(p,d):return request(admin,base,'POST',p,d)
 def get(p,**q):return request(admin,base,'GET',p+'?'+urllib.parse.urlencode(q))
 post('/api/auth/setup',{'username':'demo_school','password':pwd,'confirmPassword':pwd,'displayName':'虚构校方','organization':'虚构学校','gradeName':h['GRADE'],'classNames':[cl,cl2]})
 post('/api/auth/login',{'username':'demo_school','password':pwd})
 def student(cl,name,no):return post('/api/students/roster',{'name':name,'no':no,'className':cl})['student']['student_uid']
 uid=student(cl,'程雨桐','00123')
 uid2=student(cl2,'孟晴','00124')
 def exam(t,day,cls,scores,sub='数学',full=100):
  return post('/api/v45/intake/save',{'title':t,'date':'2026-12-%02d'%day,'classes':[cls],'subjects':[{'name':sub,'full':full}],'scores':[{'uid':u,'subject':sub,'status':'PRESENT' if v!=None else 'ABSENT','score':v} for u,v in scores]})['exam']['exam_id']
 def profile(e):return get('/api/students/'+uid,examId=e)
 ua=student(cl,'陈苗','90101')
 ub=student(cl,'周天','90102')

 def put(p,d):return request(admin,base,'PUT',p,d)
 def raw(m,p,d=None):
  r=admin.request.fetch(base+p,method=m,data=d)
  return r.status,r.json()
 results={}
 def case(label,ok):
  assert label not in results
  results[label]=bool(ok)
  print('CASE',label,'PASS' if ok else 'FAIL',flush=True)
 def finish():
  b.close()
  assert all(results.values()),[k for k,v in results.items() if not v]
 pg=admin.new_page()
 pg.set_default_timeout(12000)
 pg.goto(base)
 pg.select_option('#global-class-select',cl)
 def go(view,tab=''):pg.evaluate("([v,t])=>window.app.navigate(v,{subTab:t})",[view,tab])
 def row(text):return pg.locator('.inset').filter(has_text=text).last
 dlg=pg.locator('dialog[open]').last
 def save():dlg.get_by_role('button',name='保存',exact=True).click()
 def write(path,action,method='PUT'):
  with pg.expect_response(lambda r:r.request.method==method and r.url.split('?')[0]==base+path) as rr:action()
  code=rr.value.status
  pg.wait_for_timeout(300)
  return code
 def cancel():
  if dlg.count():dlg.get_by_role('button',name='取消',exact=True).click()
 def failVisible():
  return dlg.count() and any(t in dlg.inner_text() for t in ['刷新','重新打开','更新','修改','冲突'])
 errors=[]
 pg.on('pageerror',lambda e:errors.append(e.message))
 def fill(key,value):pg.locator('#'+key).fill(value)
 def choose(key,value):pg.locator('#'+key).select_option(value)
 def click(name):pg.get_by_role('button',name=name,exact=True).click()
 def reopen(view,tab=''):
  pg.reload()
  choose('global-class-select',cl)
  go(view,tab)
 uc=student(cl,'林河','90103')
 ud=student(cl,'方宁','90104')
 first=exam('数学第一单元',10,cl,[(uid,90),(ua,75),(ub,65),(uc,50),(ud,None)])
 last=exam('数学第二单元',24,cl,[(uid,95),(ua,75),(ub,70),(uc,60),(ud,None)])
 pg.reload()
 choose('global-class-select',cl)
 go('class-analysis')
 def wait():
  pg.locator('#page-root:not([aria-busy="true"])').wait_for()
  pg.wait_for_timeout(460)
 def capture(n):
  wait()
  body=pg.locator('#page-root').inner_text()
  if art:
   (art/(n+'.txt')).write_text(body,'utf8')
   pg.screenshot(path=str(art/(n+'.png')),animations='disabled')
  return body
 wait()
 one=pg.locator('[data-mode="single"]')
 if one.get_attribute('aria-pressed')!='true':one.click();wait()
 pg.locator('select[aria-label="考试"]').select_option(last)
 wait()
 pg.locator('select[aria-label="学科"]').select_option('数学')
 single=capture('single')
 case('均分与缺考口径', '75 (75%)' in single and '实考 4 人 · 缺考/免考 1 人' in single)
 case('及格优秀和中位数','100% / 25%' in single and '67.5 / 72.5 / 80' in single)
 card=pg.locator('#ca-radar').locator('..')
 def comparison():return card.locator('.section-sub').first.inner_text()
 def showcard(n):
  card.scroll_into_view_if_needed()
  if art:card.screenshot(path=str(art/(n+'.png')),animations='disabled')
  print(n,comparison(),flush=True)
 showcard('one-subject')
 case('单科不同时列为优势和需加强',bool(comparison().strip()) and '优势：数学' not in comparison() and '需加强：数学' not in comparison())
 pg.locator('[data-mode="multi"]').click()
 wait()
 if '请先选择至少两次考试' in pg.locator('#page-root').inner_text():
  pg.evaluate('window.app.v44OpenPicker()')
  for name in ['数学第一单元','数学第二单元']:dlg.get_by_label(name,exact=True).check()
  click('应用并分析')
 multi=capture('multi')
 case('两场均分与及格率','4 / 5\t70.0%\t75.0%' in multi and '4 / 5\t75.0%\t100.0%' in multi)
 case('综合得分率及格率优秀率','72.5%' in multi and '87.5% / 25.0%' in multi and '8 人次' in multi)
 case('个人变化与缺考不可比',any('林河' in line and '+10.0 个百分点' in line for line in multi.splitlines()) and any('方宁' in line and '不可比' in line for line in multi.splitlines()))
 # Make sure a normal two-subject report still distinguishes the subjects.
 extra=post('/api/v45/intake/save',{'title':'两科练习','date':'2026-12-28','classes':[cl],'subjects':[{'name':sub,'full':100} for sub in ['数学','语文']],'scores':[{'uid':u,'subject':sub,'status':'PRESENT','score':score} for u in [uid,ua,ub,uc,ud] for sub,score in [('数学',75),('语文',85)]]})['exam']['exam_id']
 pg.reload()
 choose('global-class-select',cl)
 go('class-analysis')
 wait()
 if one.get_attribute('aria-pressed')!='true':one.click();wait()
 pg.locator('select[aria-label="考试"]').select_option(extra)
 wait()
 pg.locator('select[aria-label="学科"]').select_option('ALL')
 wait()
 showcard('two-subjects')
 case('两科比较不重复列名',comparison().count('数学')==1 and comparison().count('语文')==1 and comparison().index('语文')<comparison().index('数学'))
 assert not errors,errors
 finish()