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
with tempfile.TemporaryDirectory(prefix='班镜 R27 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 path='/api/resources'
 statuses=[];errors=[];prompts=[]
 pg.on('pageerror',lambda e:errors.append(e.message))
 pg.on('response',lambda r:statuses.append(r.status) if r.request.method=='DELETE' and r.url==base+route else None)
 def current():
  return next((item for item in get(path,className=cl)['resources'] if item['resource_id']==ident),None)
 def answer(d):
  prompts.append(d.message)
  if mode=='取消':d.dismiss()
  else:d.accept()
 pg.on('dialog',answer)
 for mode in ['取消','过期','正常']:
  label='知识库'+mode+'删除测试'
  ident=post(path,dict(title=label,class_name=cl,subject='数学',content='初始内容'))['resource']['resource_id']
  route=path+'/'+ident
  pg.reload()
  pg.select_option('#global-class-select',cl)
  go('teaching','resources')
  btn=row(label).get_by_role('button',name='删除',exact=True)
  expect(btn).to_be_visible()
  statuses.clear();prompts.clear()
  if mode=='过期':
   patch=dict(title=label,class_name=cl,subject='数学',content='另一端新正文',shared=False)
   put(route,patch)
   assert get(route)['resource']['content']==patch['content']
  if mode=='取消':
   btn.click()
   pg.wait_for_timeout(400)
   case('知识库取消删除不发请求',prompts and not statuses and current() is not None)
  else:
   code=write(route,btn.click,'DELETE')
   rec=current()
   if mode=='过期':
    case('知识库旧页面不能删除新版',code==409 and rec and get(route)['resource']['content']==patch['content'])
   else:
    case('知识库确认删除当前记录',code==200 and rec is None and len(statuses)==1)
 assert not errors,errors
 finish()
