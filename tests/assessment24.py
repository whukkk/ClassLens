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
with tempfile.TemporaryDirectory(prefix='班镜 R24 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 path='/api/teaching/assessments'
 item=dict(no='1',type='填空题',points=10,stem='求二加三的和。',answer='5',analysis='2+3=5',source_kind='教师原题')
 a=post(path,dict(class_name=cl,subject='数学',title='小测',total_score=10,duration_min=30,items=[item]))['assessment']
 route=path+'/'+a['assessment_id']
 def current():return get(path,className=cl)['assessments'][0]
 put(route,dict(teacher_approved=True))
 put(route,dict(duration_min=40))
 a=current()
 print('duration edit',a['duration_min'],a['teacher_approved'],bool(a.get('approved_by')))
 assert a['duration_min']==40 and not a['teacher_approved'] and not a.get('approved_at') and not a.get('approved_by')
 put(route,dict(teacher_approved=True))
 put(route,dict(teacher_approved=False))
 a=current()
 assert not a['teacher_approved'] and not a.get('approved_at') and not a.get('approved_by')
 assert raw('PUT',route,dict(duration_min=50,teacher_approved=True))[0]==400 and current()['duration_min']==40
 put(route,dict(teacher_approved=True))
 put(route,dict(items=[dict(item,answer='')]))
 assert not current()['teacher_approved']
 assert raw('PUT',route,dict(teacher_approved=True))[0]==400
 print('PASS duration updates, reapproval, withdrawn approval metadata, changed items')
 b.close()
