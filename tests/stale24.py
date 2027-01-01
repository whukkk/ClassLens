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
 lead=ctx()
 newuser(base,admin,lead,'lead24test','grade_lead',[],[])
 recipient=get('/api/collabs/recipients',className=cl)['users'][0]
 path='/api/collabs'
 a=post(path,dict(class_name=cl,subject='数学',title='新旧窗口',to_user_id=recipient['user_id']))['collab']
 route=path+'/'+a['collab_id']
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
 go('class-affairs','collab')
 row('新旧窗口').get_by_text('提交协作反馈',exact=True).click()
 dlg.locator('textarea').fill('过期回复')
 put(route,dict(status='FEEDBACK',feedback='已记录完成情况'))
 put(route,dict(status='CLOSED'))
 with pg.expect_response(lambda r:r.request.method=='PUT' and route in r.url) as rr:save()
 print('old tab submit',rr.value.status)
 assert rr.value.status in [400,409]
 expect(row('新旧窗口')).to_contain_text('已记录完成情况',timeout=3800)
 expect(row('新旧窗口').get_by_text('提交协作反馈',exact=True)).to_have_count(0)
 expect(row('新旧窗口').get_by_text('结束协作',exact=True)).to_have_count(0)
 assert get('/api/workbench/summary',className=cl)['collabs']['openCount']==0
 go('students')
 pg.get_by_label('选择学生档案').select_option(uid)
 pg.get_by_role('button',name='添加成长记录',exact=True).click()
 dlg.locator('textarea').fill('保留观察')
 dlg.get_by_label('观察日期').fill('2026-12-23')
 dlg.get_by_label('复查日期').fill('2026-12-22')
 save()
 pg.wait_for_timeout(350)
 assert not errors,errors
 expect(dlg.locator('textarea')).to_have_value('保留观察')
 dlg.get_by_label('复查日期').fill('2026-12-24')
 save()
 expect(row('保留观察')).to_contain_text('2026-12-24')
 print('PASS stale tab refresh, preserved last feedback and invalid observation retry')
 b.close()
