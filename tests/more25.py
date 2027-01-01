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
 at='/api/attendance'
 day=get(at,className=cl)['date']
 def notes():return {r['student_uid']:r for r in get(at,className=cl,date=day)['records']}
 post(at,dict(className=cl,date=day,marks=[dict(student_uid=ua,status='ABSENT',note='补记')]))
 s,_=raw('POST',at,dict(className=cl,date=day,marks=[dict(student_uid=uid,status='PRESENT',expectedStatus='UNRECORDED'),dict(student_uid=ua,status='PRESENT',expectedStatus='UNRECORDED')]))
 case('考勤批量发现冲突整批不写',s==409 and notes()[uid]['status']=='UNRECORDED' and notes()[ua]['note']=='补记')
 path='/api/schedules'
 a=post(path,dict(class_name=cl,subject='数学',topic='同步习题',feedback='原反馈'))['schedule']
 route=path+'/'+a['schedule_id']
 go('schedule','timetable')
 row('同步习题').locator('button[onclick*="recordLessonFeedback"]').click()
 dlg.get_by_label('反馈内容').fill('旧窗回复')
 put(route,dict(feedback='已更新的反馈'))
 s=write(route,save)
 case('课堂反馈保留另一端保存结果',s==409 and failVisible() and get(path,className=cl)['schedules'][0]['feedback']=='已更新的反馈')
 cancel()
 path='/api/activities'
 a=post(path,dict(class_name=cl,title='活动总结测试',outline='本周统计'))['activity']
 route=path+'/'+a['activity_id']
 go('class-affairs','activities')
 row('活动总结测试').locator('button[onclick*="completeActivity"]').click()
 dlg.get_by_label('活动总结').fill('旧窗总结')
 put(route,dict(summary='最新总结',status='COMPLETED'))
 s=write(route,save)
 case('防止重复结案覆盖活动总结',s==409 and failVisible() and get(path,className=cl)['activities'][0]['summary']=='最新总结')
 cancel()
 path='/api/duties'
 for day in ['周三','周四']:post(path,dict(class_name=cl,group_name='同名小组',duty_day=day,student_uids=[uid,ub]))
 go('class-affairs','duty')
 expect(row('同名小组')).to_be_visible()
 case('重复组名提醒不影响排班',pg.get_by_text('同班有同名组',exact=True).count()==2 and len(get(path,className=cl)['duties'])==2)
 finish()
