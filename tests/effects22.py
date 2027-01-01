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
with tempfile.TemporaryDirectory(prefix='班镜 R9 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 results=[]
 e=exam('干预基线',1,cl,[(uid,70),(ua,70),(ub,70)])
 person=[uid,ua,ub]
 post('/api/interventions',dict(class_name=cl,subject='数学',baseline_exam_id=e,student_uids=person,intervention_date='2026-12-02',measures='专项复习'))
 def summary():return get('/api/interventions',className=cl)['interventions'][0]['effectSummary']
 for day,values in [(3,[70.04,70.06,69.94]),(4,[72.96]*3),(5,[73]*3)]:
  exam('干预复测'+str(day),day,cl,list(zip(person,values)))
  v=summary()
  print(day,v)
  if day==3:results.append(0.01<=v['avgDeltaRate']<0.02 and v['improvedCount']==2)
  if day==4:results.append(v['avgDeltaRate']<3 and '效果显著' not in v['verdict'])
  if day==5:results.append(v['avgDeltaRate']==3 and '效果显著' in v['verdict'])
 assert all(results),results
 print('PASS small change and verdict precision')
 b.close()
