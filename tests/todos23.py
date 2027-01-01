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
 def add(t,status,n):
  item=post('/api/todos',dict(title=t,class_name=cl,subject='数学',due_date=(day+timedelta(days=n)).isoformat()))['todo']
  put('/api/todos/'+item['todo_id'],dict(status=status))
 for title,status,n in [('取消任务甲','CANCELLED',-1),('取消任务乙','CANCELLED',0),('进行任务','IN_PROGRESS',0),('受阻任务','BLOCKED',1),('普通任务','TODO',2),('完成任务','DONE',0)]:add(title,status,n)
 pg=admin.new_page()
 pg.set_default_timeout(7000)
 pg.goto(base)
 pg.select_option('#global-class-select',cl)
 def go(view,tab):pg.evaluate("([v,t])=>window.app.navigate(v,{subTab:t})",[view,tab])
 def row(text):return pg.locator('.inset').filter(has_text=text).last
 def dialogSave():pg.locator('dialog').get_by_role('button',name='保存',exact=True).click()
 go('schedule','todos')
 for t in ['取消任务甲','取消任务乙']:
  expect(row(t)).to_be_visible()
  print(t,row(t).inner_text())
  assert '已取消' in row(t).inner_text() and not row(t).locator('.todo-check').count() and not row(t).get_by_text('延期').count()
 expect(row('进行任务')).to_contain_text('进行中')
 expect(row('受阻任务')).to_contain_text('受阻')
 assert get('/api/todos',className=cl)['todos'][2]['title']=='普通任务'
 assert get('/api/workbench/summary',className=cl)['todos']['pending']==3
 row('普通任务').locator('.todo-check').click()
 expect(row('普通任务')).to_contain_text('已完成')
 row('普通任务').locator('.todo-check').click()
 expect(row('普通任务')).to_contain_text('待处理')
 print('PASS cancelled rows, blocked and ongoing status, pending order, toggling')
 b.close()
