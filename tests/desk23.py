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
 today=get('/api/workbench/summary',className=cl)['today']
 e=exam('数学回归',15,cl,[(uid,85),(ua,87),(ub,91)])
 post('/api/comms/draft',dict(examId=e,className=cl,studentUid=uid,subject='数学',scenario='post_exam',style='warm',content='本周观察到作业书写工整。'))
 def wb(name):return get('/api/workbench/summary',className=name,examId=e)
 def record(ids):post('/api/attendance',dict(className=cl,date=today,marks=[dict(student_uid=i,status='PRESENT') for i in ids]))
 record([uid])
 a,c=wb(cl),wb(cl2)
 print('comms by class',a['commsSummary'],c['commsSummary'],'partial roll call',a['attendanceToday']['summary'],'actions',[v['id'] for v in a['nextActions']])
 assert c['commsSummary']['total']==0 and a['commsSummary']['pendingReview']==1 and wb('ALL')['commsSummary']['total']==1
 assert any(x['id'].startswith('act_att_') and '2人未记录' in x['reason'] for x in a['nextActions'])
 record([uid,ua,ub])
 assert not any(x['id'].startswith('act_att_') for x in wb(cl)['nextActions'])
 print('PASS class-specific communication totals and partial roll call reminder')
 b.close()
