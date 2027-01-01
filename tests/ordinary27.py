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
 errors=[]
 pg.on('pageerror',lambda e:errors.append(e.message))
 def fill(key,value):pg.locator('#'+key).fill(value)
 def choose(key,value):pg.locator('#'+key).select_option(value)
 def click(name):pg.get_by_role('button',name=name,exact=True).click()
 def inrow(text,name):row(text).get_by_role('button',name=name,exact=True).click()
 def reopen(view,tab,label):
  pg.reload()
  choose('global-class-select',cl)
  go(view,tab)
  expect(row(label)).to_be_visible()
 def check_delete(label,name):
  replies=[]
  pg.once('dialog',lambda d:(replies.append('cancel'),d.dismiss()))
  inrow(label,name)
  expect(row(label)).to_be_visible()
  pg.once('dialog',lambda d:(replies.append('confirm'),d.accept()))
  inrow(label,name)
  expect(row(label)).to_have_count(0)
  assert replies==['cancel','confirm'],replies
 go('schedule','timetable')
 fill('sch-topic','三角形基础')
 choose('sch-cls',cl)
 choose('sch-sub','数学')
 click('保存课程')
 expect(row('三角形基础')).to_be_visible()
 inrow('三角形基础','编辑')
 dlg.get_by_label('课题名称').fill('三角形复习')
 save()
 expect(row('三角形复习')).to_be_visible()
 reopen('schedule','timetable','三角形复习')
 check_delete('三角形复习','删')
 case('课表新增修改与删除确认',True)
 go('schedule','todos')
 fill('td-title','批改练习册')
 choose('td-cls',cl)
 click('保存待办到工作台')
 expect(row('批改练习册')).to_be_visible()
 row('批改练习册').locator('.todo-check').click()
 expect(row('批改练习册')).to_contain_text('已完成')
 reopen('schedule','todos','批改练习册')
 expect(row('批改练习册')).to_contain_text('已完成')
 check_delete('批改练习册','删')
 case('待办登记完成和删除确认',True)
 go('class-affairs','duty')
 fill('duty-group','周三一组')
 fill('duty-day','周三')
 fill('duty-rule','每周')
 pg.locator('#duty-members input[type=checkbox]').first.check()
 click('保存值日安排')
 inrow('周三一组','标记值日完成')
 expect(row('周三一组')).to_contain_text('重置为待值日')
 reopen('class-affairs','duty','周三一组')
 expect(row('周三一组')).to_contain_text('重置为待值日')
 check_delete('周三一组','删除')
 case('值日排班完成和删除确认',True)
 go('teaching','resources')
 fill('res-title','三角形讲义')
 fill('res-content','先画图，再整理已知信息。')
 choose('res-class',cl)
 choose('res-subject','数学')
 click('保存到知识库')
 inrow('三角形讲义','编辑 / 绑定范围')
 dlg.get_by_label('文档标题').fill('三角形讲义修订稿')
 save()
 expect(row('三角形讲义修订稿')).to_be_visible()
 reopen('teaching','resources','三角形讲义修订稿')
 check_delete('三角形讲义修订稿','删除')
 case('文档新增改名和删除确认',True)
 go('teaching','plans')
 fill('pln-unit','三角形单元')
 choose('pln-cls',cl)
 choose('pln-sub','数学')
 fill('pln-obj','掌握全等判定')
 click('保存教学计划')
 inrow('三角形单元','修改计划')
 dlg.get_by_label('预计课时').fill('4')
 save()
 expect(row('三角形单元')).to_contain_text('0 / 4 课时')
 inrow('三角形单元','写教学反思')
 dlg.locator('textarea').fill('下节课补充作图练习')
 save()
 expect(row('三角形单元')).to_contain_text('下节课补充作图练习')
 reopen('teaching','plans','三角形单元')
 expect(row('三角形单元')).to_contain_text('下节课补充作图练习')
 expect(row('三角形单元')).to_contain_text('0 / 4 课时')
 check_delete('三角形单元','删除计划')
 case('教学计划修改课时和反思后重新打开',True)
 assert not errors,errors
 finish()
