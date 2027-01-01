from pathlib import Path
import runpy, tempfile,json,os,urllib.parse,time,sys
from playwright.sync_api import sync_playwright, expect
wd=Path(__file__).resolve().parents[1]
out=wd/'tests'
os.environ['PATH']=str(wd/'runtime')+os.pathsep+os.environ['PATH']
h=runpy.run_path(str(wd/'tests/audit005-frontend-regression.py'))
server,request,newuser=[h[k] for k in ('server','request','newuser')]
server.__wrapped__.__globals__['ROOT']=wd
cl,cl2='初一甲班','初一乙班'
pwd=h['USER_PASSWORD']
with tempfile.TemporaryDirectory(prefix='班镜 R25 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 path='/api/attendance'
 day=get(path,className=cl)['date']
 def mark(who,status,note):post(path,dict(className=cl,date=day,marks=[dict(student_uid=who,status=status,note=note)]))
 def record(who):return next(r for r in get(path,className=cl,date=day)['records'] if r['student_uid']==who)
 mark(uid,'LATE','校车延误')
 mark(ua,'LEAVE','手工请假')
 go('class-affairs','attendance')
 def field():return pg.locator('tr').filter(has_text='程雨桐').locator('select').first
 expect(field()).to_have_value('LATE')
 s=write(path,lambda:pg.locator('button[onclick*="markAllPresent"]').click(),'POST')
 case('批量点名保留迟到和请假备注',s==200 and record(uid)['status']=='LATE' and record(uid)['note']=='校车延误' and record(ua)['note']=='手工请假')
 case('批量点名只补未记录学生',record(ub)['status']=='PRESENT' and get(path,className=cl,date=day)['history'][0]['count']==1)
 mark(uid,'LATE','进校登记')
 pg.reload()
 pg.select_option('#global-class-select',cl)
 go('class-affairs','attendance')
 expect(field()).to_have_value('LATE')
 s=write(path,lambda:field().select_option('PENDING'),'POST')
 case('个人点名不丢备注',s==200 and record(uid)['note']=='进校登记')
 expect(field()).to_have_value('PENDING')
 mark(uid,'ABSENT','最新登记')
 s=write(path,lambda:field().select_option('PRESENT'),'POST')
 case('过期考勤回读最新状态',s==409 and record(uid)['status']=='ABSENT' and field().input_value()=='ABSENT')
 finish()
