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
 a=post(path+'/draft',dict(class_name=cl,subject='数学',topic='原课题',content='原目标',duration_min=45))['prep']
 route=path+'/'+a['prep_id']
 def current():return get(path,className=cl)['preps'][0]
 def count():return get('/api/workbench/summary',className=cl)['teaching']['pendingPrepCount']
 put(route,dict(status='READY'))
 put(route,dict(topic='新课题'))
 print('rename READY',current()['topic'],current()['status'],count())
 assert current()['topic']=='新课题' and current()['status']=='DRAFT' and count()==1
 assert current()['sections']['objectives']=='原目标'
 for invalid in ['  ','长'*201]:
  assert raw('PUT',route,dict(topic=invalid,sections={'objectives':'不应写入'}))[0]==400
 assert current()['sections']['objectives']=='原目标'
 put(route,dict(status='READY'))
 pg=admin.new_page()
 pg.set_default_timeout(7000)
 pg.goto(base)
 pg.select_option('#global-class-select',cl)
 def go(view,tab=''):pg.evaluate("([v,t])=>window.app.navigate(v,{subTab:t})",[view,tab])
 def row(text):return pg.locator('.inset').filter(has_text=text).last
 dlg=pg.locator('dialog[open]').last
 def save():dlg.get_by_role('button',name='保存',exact=True).click()
 go('teaching','prep')
 row('新课题').locator('button[onclick*="v4EditPrep"]').click()
 dlg.get_by_label('课题').fill('新课题二')
 dlg.get_by_label('教学目标').fill('新目标')
 save()
 expect(row('新课题二')).to_be_visible()
 assert current()['sections']['objectives']=='新目标' and current()['status']=='DRAFT' and count()==1
 put(route,dict(status='READY'))
 assert count()==0
 print('PASS rename, atomic validation, preserve sections, UI edit, workbench and reapproval')
 b.close()
