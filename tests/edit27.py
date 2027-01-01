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
 path='/api/teaching/plans'
 a=post(path,dict(class_name=cl,subject='数学',unit_title='计划甲',planned_hours=5,completed_hours=0,objectives='原目标',key_points='重点'))['plan']
 route=path+'/'+a['plan_id']
 def current():return get(path,className=cl)['plans'][0]
 errors=[]
 pg.on('pageerror',lambda e:errors.append(e.message))
 def start():
  pg.reload()
  pg.select_option('#global-class-select',cl)
  go('teaching','plans')
 def action(name):row('计划甲').get_by_role('button',name=name).click()
 start()
 action('修改计划')
 goal=dlg.get_by_label('教学目标')
 goal.fill('待核对目标')
 put(route,dict(completed_hours=1))
 code=write(route,save)
 case('计划冲突保留新版进度',code==409 and current()['completed_hours']==1 and current()['objectives']=='原目标')
 case('计划冲突保留草稿并提示',failVisible() and goal.input_value()=='待核对目标')
 start()
 action('写教学反思')
 reflection=dlg.locator('textarea')
 reflection.fill('未提交的反思')
 put(route,dict(reflection='远端反思'))
 code=write(route,save)
 case('反思冲突保留远端内容',code==409 and current()['reflection']=='远端反思')
 case('反思冲突保留输入并提示',failVisible() and reflection.input_value()=='未提交的反思')
 case('处理冲突无未捕获异常',not errors)
 start()
 action('修改计划')
 goal.fill('修改目标')
 dlg.locator('input[type=number]').fill('0')
 save()
 pg.wait_for_timeout(300)
 case('课时无效仍可在原弹窗修正',dlg.count() and goal.input_value()=='修改目标')
 start()
 action('修改教学反思')
 reflection.fill('已核对反思')
 s=write(route,save)
 case('核对后可保存新反思',s==200 and current()['reflection']=='已核对反思' and not dlg.count())
 finish()
