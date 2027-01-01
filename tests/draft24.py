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
 a=post(path,dict(class_name=cl,subject='数学',title='旧作业',tasks_text='原文',answer_guide='第一版',learning_goal='第一行\n第二行',check_focus='检查一\n检查二'))['assignment']
 route=path+'/'+a['assignment_id']
 pg=admin.new_page()
 errors=[]
 pg.on('pageerror',lambda e: errors.append(e.message))
 pg.set_default_timeout(7000)
 pg.goto(base)
 pg.select_option('#global-class-select',cl)
 def go(view,tab=''):pg.evaluate("([v,t])=>window.app.navigate(v,{subTab:t})",[view,tab])
 def row(text):return pg.locator('.inset').filter(has_text=text).last
 dlg=pg.locator('dialog[open]').last
 def save():dlg.get_by_role('button',name='保存',exact=True).click()
 go('teaching','assignments')
 pg.locator('#asg-title').fill('未提交草稿')
 pg.locator('#asg-answer').fill('草稿答案')
 row('旧作业').get_by_role('button',name='编辑作业').click()
 put(route,dict(answer_guide='另一窗口刚保存'))
 dlg.get_by_label('作业标题').fill('修订作业')
 save()
 expect(row('修订作业')).to_be_visible()
 updated=get(path,className=cl)['assignments'][0]
 note=pg.locator('#asg-title').input_value()
 print('saved',updated['answer_guide'],repr(updated['learning_goal']),repr(updated['check_focus']),'pending draft',note)
 assert updated['answer_guide']=='另一窗口刚保存' and updated['learning_goal']==a['learning_goal'] and updated['check_focus']==a['check_focus']
 assert note=='未提交草稿' and pg.locator('#asg-answer').input_value()=='草稿答案'
 row('修订作业').get_by_role('button',name='编辑作业').click()
 dlg.get_by_label('作业标题').fill('   ')
 dlg.get_by_label('参考答案').fill('保留本次修改')
 save()
 pg.wait_for_timeout(350)
 assert not errors,errors
 expect(dlg.get_by_label('参考答案')).to_have_value('保留本次修改')
 dlg.get_by_label('作业标题').fill('重试成功')
 save()
 expect(row('重试成功')).to_be_visible()
 go('teaching','assessments')
 pg.locator('#asm-total').fill('0.3')
 assert pg.locator('#asm-total').evaluate('x=>x.checkValidity()')
 pg.locator('#asm-title').fill('小数应用')
 pg.locator('#asm-scope').fill('运算')
 pg.get_by_role('button',name='录入题目并执行基础校验').click()
 expect(dlg.get_by_text('录入与编辑试卷题目',exact=True)).to_be_visible()
 print('PASS multi-window edits, retained new draft, invalid title retry, decimal total UI')
 b.close()
