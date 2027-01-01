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
 path='/api/teaching/preps'
 p=post(path+'/draft',dict(class_name=cl,subject='数学',topic='多行教案',content='甲\r\n乙',duration_min=45))['prep']
 route=path+'/'+p['prep_id']
 go('teaching','prep')
 row('多行教案').locator('button[onclick*="v4EditPrep"]').click()
 dlg.get_by_label('导入').fill('新导入')
 put(route,dict(sections={'objectives':'更新的目标'}))
 s=write(route,save)
 p=get(path,className=cl)['preps'][0]
 case('教案换行不引起误冲突',s==200 and p['sections']['objectives']=='更新的目标' and p['sections']['warmup']=='新导入')
 cancel()
 path='/api/teaching/assessments'
 item=dict(no='1',type='填空题',points=10,stem='求二加三的和。',answer='5',analysis='2+3=5',source_kind='教师原题')
 a=post(path,dict(class_name=cl,subject='数学',title='冲突试卷',total_score=10,items=[item]))['assessment']
 route=path+'/'+a['assessment_id']
 go('teaching','assessments')
 pg.locator('#asm-title').fill('旁边在写的草稿')
 row('冲突试卷').get_by_text('编辑题目',exact=True).click()
 dlg.locator('[name=stem]').fill('本窗口修改的题目')
 put(route,dict(items=[dict(item,stem='另一端的新题目')]))
 s=write(route,lambda:dlg.get_by_text('保存题目',exact=True).click())
 case('试卷编辑冲突保留输入',s==409 and dlg.count() and dlg.locator('[name=stem]').input_value()=='本窗口修改的题目' and pg.locator('#asm-title').input_value()=='旁边在写的草稿')
 cancel()
 path='/api/teaching/assignments'
 text='项'*90000
 payload=dict(class_name=cl,subject='数学',title='多段笔记',tasks_text=text,answer_guide=text)
 result=admin.request.post(base+path,data=json.dumps(payload,ensure_ascii=False).encode('utf8'),headers={'Content-Type':'application/json'})
 assert result.ok,result.status
 a=result.json()['assignment']
 route=path+'/'+a['assignment_id']
 go('teaching','assignments')
 row('多段笔记').get_by_role('button',name='编辑作业').click()
 dlg.get_by_label('分级任务内容').fill(text+'甲')
 dlg.get_by_label('参考答案').fill(text+'乙')
 s=write(route,save)
 a=get(path,className=cl)['assignments'][0]
 print('long assignment status',s)
 case('两段长文本可同时正常编辑',s==200 and a['tasks_text']==text+'甲' and a['answer_guide']==text+'乙')
 finish()
