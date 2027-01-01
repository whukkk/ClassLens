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
 path='/api/teaching/assignments'
 a=post(path,dict(class_name=cl,subject='数学',title='初始作业',tier_type='重点提升',estimated_minutes=15,completion_note='已批5份',tasks_text='计算',answer_guide='原参考'))['assignment']
 route=path+'/'+a['assignment_id']
 def current():return get(path,className=cl)['assignments'][0]
 for n in [0,4,1441]:assert raw('PUT',route,dict(estimated_minutes=n))[0]==400
 pg=admin.new_page()
 pg.set_default_timeout(7000)
 pg.goto(base)
 pg.select_option('#global-class-select',cl)
 def go(view,tab=''):pg.evaluate("([v,t])=>window.app.navigate(v,{subTab:t})",[view,tab])
 def row(text):return pg.locator('.inset').filter(has_text=text).last
 dlg=pg.locator('dialog[open]').last
 def save():dlg.get_by_role('button',name='保存',exact=True).click()
 go('teaching','assignments')
 m=pg.locator('#asg-min')
 m.wait_for()
 print('minutes',m.get_attribute('min'),m.get_attribute('max'),m.get_attribute('required'))
 assert m.get_attribute('min')=='5' and m.get_attribute('max')=='1440' and m.get_attribute('required') is not None
 row('初始作业').get_by_role('button',name='编辑作业',exact=True).click()
 dlg.get_by_label('作业标题').fill('修改作业')
 dlg.get_by_label('分级任务内容').fill('练习一、二')
 dlg.get_by_label('预计时长').fill('35')
 dlg.get_by_label('参考答案').fill('示范答案')
 save()
 expect(row('修改作业')).to_be_visible()
 a=current()
 assert (a['title'],a['tasks_text'],a['estimated_minutes'],a['tier_type'],a['completion_note'],a['answer_guide'])==('修改作业','练习一、二',35,'重点提升','已批5份','示范答案'),a
 print('PASS minutes, UI edit, answer, tier and completion preserved')
 b.close()
