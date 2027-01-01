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
with tempfile.TemporaryDirectory(prefix='班镜 R25 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 path='/api/teaching/assessments'
 item=dict(no='1',type='填空题',points=10,stem='求二加三的和。',answer='5',analysis='2+3=5',source_kind='教师原题')
 def make(name,total):
  a=post(path,dict(class_name=cl,subject='数学',title=name,total_score=total,items=[item]))['assessment']
  return path+'/'+a['assessment_id']
 route=make('一号卷',10)
 other=make('二号卷',20)
 def cur(name):return next(a for a in get(path,className=cl)['assessments'] if a['title']==name)
 pg.on('dialog',lambda d:d.accept())
 go('teaching','assessments')
 def approve():row('一号卷').get_by_text('教师人工审核通过',exact=True).click()
 expect(row('一号卷')).to_contain_text('求二加三')
 put(route,dict(items=[dict(item,stem='求五加五的和。',answer='10',analysis='5+5=10')]))
 s=write(route,approve)
 case('旧页面不能审定已换题试卷',s==409 and not cur('一号卷')['teacher_approved'])
 if s!=409:put(route,dict(teacher_approved=False))
 go('teaching','assessments')
 expect(row('一号卷')).to_contain_text('求五加五')
 s=write(route,approve)
 case('核对最新卷可审定',s==200 and cur('一号卷')['teacher_approved'])
 expect(row('一号卷')).to_contain_text('已通过教师人工审定')
 put(other,dict(items=[dict(item,points=20)]))
 s=write(other,lambda:row('二号卷').get_by_role('button',name='一键对齐',exact=False).click())
 case('旧对齐按钮不改新版总分',s==409 and cur('二号卷')['total_score']==20)
 finish()
