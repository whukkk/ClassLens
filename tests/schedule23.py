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
with tempfile.TemporaryDirectory(prefix='班镜 R23 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 from datetime import date,timedelta
 day=date.fromisoformat(get('/api/workbench/summary',className=cl)['today'])
 def dt(i):return (day+timedelta(days=i)).isoformat()
 def summary():return get('/api/workbench/summary',className=cl)
 def add(topic,n,**kw):return post('/api/schedules',dict(class_name=cl,subject='数学',date=dt(n),topic=topic,**kw))['schedule']
 add('上周方程',-7)
 add('下周方程',7)
 lesson=add('今天方程',0,prep_status='DONE',feedback='已讲评')
 w=summary()
 topics=[s['topic'] for s in w['todaySchedules']]
 print('Today:',topics,'prep:',lesson['prep_status'])
 assert topics==['今天方程'] and lesson['prep_status']=='DONE'
 assert not any(a['id'].startswith('act_prep_') for a in w['nextActions'])
 edit=add('要改期',0,time_slot=' 10:00 — 10:45 ')
 assert edit['time_slot']=='10:00-10:45' and any(a['id'].endswith(edit['schedule_id']) for a in summary()['nextActions'])
 for bad in ['10:45-10:00','25:00-26:00','10:30-10:30','09:60-10:50','']:
  assert raw('PUT','/api/schedules/'+edit['schedule_id'],dict(time_slot=bad))[0]==400
 add('相交时段',0,time_slot='10:44-11:30')
 add('相邻时段',0,time_slot='11:30-12:00')
 pg=admin.new_page()
 pg.set_default_timeout(7000)
 pg.goto(base)
 pg.select_option('#global-class-select',cl)
 def go(view,tab):pg.evaluate("([v,t])=>window.app.navigate(v,{subTab:t})",[view,tab])
 def row(text):return pg.locator('.inset').filter(has_text=text).last
 def dialogSave():pg.locator('dialog').get_by_role('button',name='保存',exact=True).click()
 go('schedule','timetable')
 expect(row('今天方程')).to_contain_text('已上课')
 expect(row('要改期')).to_contain_text('同班时段重叠')
 expect(row('相交时段')).to_contain_text('同班时段重叠')
 expect(row('相邻时段')).not_to_contain_text('同班时段重叠')
 row('要改期').get_by_text('编辑',exact=True).click()
 pg.locator('dialog input[type=date]').fill(dt(7))
 pg.locator('dialog').get_by_label('课题名称').fill('改期成功')
 pg.locator('dialog').get_by_label('节次时间').fill(' 12:00 - 12:45 ')
 dialogSave()
 expect(row('改期成功')).to_contain_text(dt(7))
 expect(row('改期成功')).to_contain_text('12:00-12:45')
 assert [s['topic'] for s in summary()['todaySchedules']]==['今天方程','相交时段','相邻时段']
 expect(row('相交时段')).not_to_contain_text('同班时段重叠')
 assert len(get('/api/schedules',className=cl)['schedules'])==6
 print('PASS single-date schedules, finished lessons, time validation, edit and re-read')
 b.close()
