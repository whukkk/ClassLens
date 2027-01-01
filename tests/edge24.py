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
 path='/api/teaching/preps'
 a=post(path+'/draft',dict(class_name=cl,subject='数学',topic='演算',content='目录',duration_min=40))['prep']
 route=path+'/'+a['prep_id']
 put(route,dict(status='READY'))
 st,_=raw('PUT',route,dict(topic='改后标题',status='READY'))
 now=get(path,className=cl)['preps'][0]
 print('same request rename+ready',st,now['topic'],now['status'])
 ok1=st in (400,409) and now['topic']=='演算' or st==200 and now['topic']=='改后标题' and now['status']=='DRAFT'
 path='/api/teaching/assessments'
 item=dict(no='1',type='填空题',points=0.1,stem='求二加三的和。',answer='5',analysis='2+3=5',source_kind='教师原题')
 other=dict(item,no='2',stem='求三加三的和。',answer='6',analysis='3+3=6',points=0.2)
 data=dict(class_name=cl,subject='数学',title='检查精度',items=[item,other])
 a=post(path,data)['assessment']
 print('auto',a['total_score'],a['review']['sum_points'])
 ok2=a['total_score']==a['review']['sum_points']==0.3 and a['review']['passed_deterministic']
 c=post(path,dict(data,title='确实有偏差',total_score=0.3005))['assessment']
 st,_=raw('PUT',path+'/'+c['assessment_id'],dict(teacher_approved=True))
 print('real mismatch',c['review']['sum_points'],c['total_score'],c['review']['passed_deterministic'],st)
 ok3=not c['review']['passed_deterministic'] and st==400
 assert ok1 and ok2 and ok3,(ok1,ok2,ok3)
 print('PASS no simultaneous READY override, automatic decimal sum and real mismatch blocked')
 b.close()
