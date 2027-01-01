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
with tempfile.TemporaryDirectory(prefix='班镜 R31 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 import csv,zipfile,xml.etree.ElementTree as ET
 def wait():
  pg.locator('#page-root:not([aria-busy="true"])').wait_for()
  pg.wait_for_timeout(440)
 uc=student(cl,'方宁','90103')
 students=[uid,ua,ub,uc]
 def record(title,day,marks):
  data={'title':title,'date':'2026-12-'+day,'classes':[cl],'subjects':[dict(name=s,full=100) for s in ['数学','语文']],'scores':[dict(uid=u,subject=s,status='ABSENT' if v is None else 'PRESENT',score=v) for u,pair in zip(students,marks) for s,v in zip(['数学','语文'],pair)]}
  return post('/api/v45/intake/save',data)['exam']['exam_id']
 first=record('数学语文第一单元','10',[(60,90),(90,60),(0,50),(None,70)])
 last=record('数学语文第二单元','24',[(90,60),(60,90),(0,None),(None,80)])
 reopen('class-analysis')
 wait()
 one=pg.locator('[data-mode="single"]')
 if one.get_attribute('aria-pressed')!='true':one.click();wait()
 pg.locator('select[aria-label="考试"]').select_option(last)
 wait()
 root=pg.locator('#v43-students')
 search=pg.get_by_label('搜索学生名单',exact=True)
 trend=pg.get_by_label('学生名单趋势',exact=True)
 scale=pg.get_by_label('显示标准分、百分位与等级',exact=True)
 def subject(name):
  pg.locator('select[aria-label="学科"]').select_option(name)
  wait()
 def table():
  return root.locator('tr:visible').evaluate_all("rs=>rs.map(r=>Array.from(r.cells,c=>c.innerText.trim()))")
 def names(rows):return sorted(r[0] for r in rows[1:])
 def export(label):
  with pg.expect_download(timeout=14000) as ev:click('导出可见明细 CSV')
  p=(art or Path(tmp))/(label+'.csv')
  ev.value.save_as(str(p))
  with p.open('r',encoding='utf-8-sig',newline='') as buf:rs=list(csv.reader(buf))
  print(label,'table',table(),'csv',rs,flush=True)
  return rs
 def capture(k):
  if art:
   root.scroll_into_view_if_needed()
   pg.wait_for_timeout(650)
   root.screenshot(path=str(art/(k+'.png')),animations='disabled')

 for sub in ['数学','ALL']:
  subject(sub)
  if not scale.is_checked():scale.check();wait()
  r=table()
  note=root.locator('.section-sub').first.inner_text()
  print(sub,note,r,flush=True)
  capture('rule-'+sub)
  if sub=='数学':
   case('单科说明按数学得分率计算','数学得分率' in note and '综合得分率' not in note)
   case('数学90分在三名实考中处于P100',any(v[0]=='程雨桐' and v[r[0].index('百分位')]=='P100' for v in r[1:]))
  else:
   case('综合说明按综合得分率计算','综合得分率' in note)
   case('两位综合75分并列P75',sum(v[r[0].index('百分位')]=='P75' for v in r[1:])==2)
 finish()
