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
 today=get('/api/workbench/summary',className=cl)['today']
 nextweek=(date.fromisoformat(today)+timedelta(days=7)).isoformat()
 a=post('/api/activities',dict(class_name=cl,title='本周班会',date=today,outline='旧流程'))['activity']
 d=post('/api/duties',dict(class_name=cl,group_name='一组',duty_day='周一',student_uids=[uid,ua]))['duty']
 act='/api/activities/'+a['activity_id']
 duty='/api/duties/'+d['duty_id']
 def report():return get('/api/class-weekly-report',className=cl,mode='internal')['fullText']
 assert '本周班会' in report()
 put(act,dict(title='下周班会',date=nextweek,outline='新流程',owner='李老师',kind='主题活动'))
 put(duty,dict(group_name='二组',duty_day='周三',rotation_rule='按日',student_uids=[ua,ub],completed=True))
 def dutyrow():return get('/api/duties',className=cl)['duties'][0]
 r=get('/api/activities',className=cl)['activities'][0]
 x=dutyrow()
 print('activity',r['title'],r['date'],r['outline'],'duty',x['group_name'],x['member_names'],x['rotation_rule'])
 assert (r['title'],r['date'],r['outline'],r['owner'],r['kind'])==('下周班会',nextweek,'新流程','李老师','主题活动')
 assert '本周班会' not in report() and '下周班会' not in report()
 assert (x['group_name'],x['member_names'],x['rotation_rule'],x['completed'])==('二组',['陈苗','周天'],'按日',True)
 for bad in [dict(group_name=' '),dict(student_uids=[uid,uid]),dict(student_uids=[]),dict(student_uids=None),dict(student_uids=[uid,'']),dict(student_uids=12)]:
  assert raw('PUT',duty,dict(completed=False,**bad))[0]==400
 assert x==dutyrow()
 put(duty,dict(studentUids=[uid,ub]))
 assert dutyrow()['member_names']==['程雨桐','周天']
 pg=admin.new_page()
 pg.set_default_timeout(7000)
 pg.goto(base)
 pg.select_option('#global-class-select',cl)
 def go(view,tab):pg.evaluate("([v,t])=>window.app.navigate(v,{subTab:t})",[view,tab])
 def row(text):return pg.locator('.inset').filter(has_text=text).last
 def dialogSave():pg.locator('dialog').get_by_role('button',name='保存',exact=True).click()
 go('class-affairs','activities')
 row('下周班会').get_by_text('编辑',exact=True).click()
 pg.locator('dialog input[type=date]').fill(today)
 pg.locator('dialog').get_by_label('活动名称').fill('今日班会')
 dialogSave()
 expect(row('今日班会')).to_contain_text('新流程')
 assert '今日班会' in report()
 go('class-affairs','duty')
 row('二组').get_by_text('编辑',exact=True).click()
 dlg=pg.locator('dialog')
 dlg.get_by_label('组名').fill('值日新组')
 dlg.get_by_label('程雨桐').uncheck()
 dlg.get_by_label('陈苗').check()
 dialogSave()
 expect(row('值日新组')).to_contain_text('陈苗')
 assert set(dutyrow()['member_names'])=={'陈苗','周天'} and dutyrow()['completed']
 assert len(get('/api/attendance',className=cl)['records'])==3
 print('PASS activity update, weekly report, duty validation, roster selection, UI save and readback')
 b.close()
