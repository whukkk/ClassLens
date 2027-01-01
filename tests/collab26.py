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
with tempfile.TemporaryDirectory(prefix='班镜 R26 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 lead=ctx()
 newuser(base,admin,lead,'round26lead','grade_lead',[],[])
 recipient=get('/api/collabs/recipients',className=cl)['users'][0]
 path='/api/collabs'
 a=post(path,dict(class_name=cl,subject='数学',title='课堂协作',to_user_id=recipient['user_id']))['collab']
 route=path+'/'+a['collab_id']
 def current():return get(path,className=cl)['collabs'][0]
 def start():
  pg.reload()
  pg.select_option('#global-class-select',cl)
  go('class-affairs','collab')
  expect(row('课堂协作')).to_be_visible()
 def act(label):row('课堂协作').get_by_role('button',name=label).click()
 start()
 act('提交协作反馈')
 dlg.locator('textarea').fill('本地修改一')
 put(route,dict(status='FEEDBACK',feedback='远程反馈一'))
 s=write(route,save)
 case('过期反馈不覆盖远端',s==409 and current()['feedback']=='远程反馈一')
 case('协作冲突保留输入',dlg.count() and dlg.locator('textarea').input_value()=='本地修改一')
 start()
 put(route,dict(status='FEEDBACK',feedback='远程反馈二'))
 s=write(route,lambda:act('结束协作'))
 case('未读新反馈不能直接结案',s==409 and current()['status']=='FEEDBACK' and current()['feedback']=='远程反馈二')
 if current()['status']!='CLOSED':
  start()
  s=write(route,lambda:act('结束协作'))
  ok=s==200 and current()['status']=='CLOSED'
 else:
  a=post(path,dict(class_name=cl,subject='数学',title='第二协作',to_user_id=recipient['user_id']))['collab']
  route=path+'/'+a['collab_id']
  start()
  ok=write(route,lambda:row('第二协作').get_by_role('button',name='结束协作').click())==200 and any(x['status']=='CLOSED' and x['collab_id']==a['collab_id'] for x in get(path,className=cl)['collabs'])
 case('最新协作可正常结案',ok)
 finish()
