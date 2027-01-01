from pathlib import Path
import runpy, tempfile,json,os,urllib.parse,time,sys
from datetime import date, timedelta
from playwright.sync_api import sync_playwright, expect
wd=Path(__file__).resolve().parents[1]
out=wd/'tests'
os.environ['PATH']=str(wd/'runtime')+os.pathsep+os.environ['PATH']
h=runpy.run_path(str(wd/'tests/audit005-frontend-regression.py'))
server,request,newuser=[h[k] for k in ('server','request','newuser')]
server.__wrapped__.__globals__['ROOT']=wd
cl,cl2='初一甲班','初一乙班'
pwd=h['USER_PASSWORD']
with tempfile.TemporaryDirectory(prefix='班镜 R21 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
 b=pw.chromium.launch(channel="chrome",headless=True)
 def ctx():return b.new_context(viewport={'width':1440,'height':920},extra_http_headers={'Origin':base})
 admin=ctx()
 def post(p,d):return request(admin,base,'POST',p,d)
 def get(p,**q):return request(admin,base,'GET',p+'?'+urllib.parse.urlencode(q))
 def call(method,path,data=None):
  r=admin.request.fetch(base+path,method=method,data=data)
  try:j=r.json()
  except Exception:j=None
  return r.status,j
 post('/api/auth/setup',{'username':'demo_school','password':pwd,'confirmPassword':pwd,'displayName':'虚构校方','organization':'虚构学校','gradeName':h['GRADE'],'classNames':[cl,cl2]})
 post('/api/auth/login',{'username':'demo_school','password':pwd})
 def student(cl,name,no):return post('/api/students/roster',{'name':name,'no':no,'className':cl})['student']['student_uid']
 uid=student(cl,'程雨桐','00123')
 uid2=student(cl2,'孟晴','00124')
 ua=student(cl,'苏星星','00125')
 ub=student(cl,'夏晨','00126')
 uc=student(cl,'林小满','00127')
 ud=student(cl,'周知远','00128')
 today=date.fromisoformat(get('/api/attendance',className=cl)['date'])
 def d(n):return (today+timedelta(days=n)).isoformat()
 def att(cls,day,session=None):
  q=dict(className=cls,date=day)
  if session:q['session']=session
  return get('/api/attendance',**q)
 def rec(cls,day,who,session=None):return next(r for r in att(cls,day,session)['records'] if r['student_uid']==who)
 def leaves(cls=cl):return get('/api/leaves',className=cls)['leaves']
 def leave(lid):return next((l for l in leaves('ALL') if l['leave_id']==lid),None)
 def mark(cls,day,marks,**kw):
  return call('POST','/api/attendance',dict(className=cls,date=day,marks=marks,**kw))
 def mk(cls,who,start,end,**kw):
  return call('POST','/api/leaves',dict(student_uid=who,class_name=cls,leave_type='事假',start_date=start,end_date=end,note='虚构检查',**kw))
 print('TODAY',today.isoformat(),flush=True)

 st,j=mk(cl,uid,d(1),d(2))
 assert st==200
 lid=j['leave']['leave_id']
 route='/api/leaves/'+lid
 st,j=call('PUT',route,{'returned':True,'start_date':d(2),'end_date':d(3)})
 print('return with changed dates',st,leave(lid)['returned'],rec(cl,d(2),uid)['status'])
 assert st==400 and not leave(lid)['returned'] and rec(cl,d(2),uid)['status']=='LEAVE'
 st,j=call('PUT',route,{'returned':True})
 assert st==200 and leave(lid)['returned'] and rec(cl,d(2),uid)['status']=='UNRECORDED'
 b.close()
 print('PASS conflicting return blocked without clearing attendance; normal return works')
