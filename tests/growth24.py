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
 path='/api/students/'+uid+'/growth-notes'
 def notes():return get(path)['growthNotes']
 def add(content,day,follow):return post(path,dict(content=content,subject='数学',date=day,next_check_date=follow))
 add('近期观察','2026-12-30','2027-01-03')
 add('历史补记','2026-12-12','2026-12-18')
 assert raw('POST',path,dict(content='日期矛盾',date='2026-12-12',next_check_date='2026-12-10'))[0]==400
 print('order',[(n['content'],n['date'],n['next_check_date']) for n in notes()])
 assert [n['content'] for n in notes()]==['近期观察','历史补记']
 pg=admin.new_page()
 pg.set_default_timeout(7000)
 pg.goto(base)
 pg.select_option('#global-class-select',cl)
 def go(view,tab=''):pg.evaluate("([v,t])=>window.app.navigate(v,{subTab:t})",[view,tab])
 def row(text):return pg.locator('.inset').filter(has_text=text).last
 dlg=pg.locator('dialog[open]').last
 def save():dlg.get_by_role('button',name='保存',exact=True).click()
 go('students')
 pg.get_by_label('选择学生档案').select_option(uid)
 expect(row('近期观察')).to_contain_text('2027-01-03')
 pg.get_by_role('button',name='添加成长记录',exact=True).click()
 dlg.locator('textarea').fill('补录观察')
 dlg.get_by_label('观察日期').fill('2026-12-15')
 dlg.get_by_label('复查日期').fill('2026-12-22')
 save()
 expect(row('补录观察')).to_contain_text('2026-12-22')
 assert [n['content'] for n in notes()]==['近期观察','补录观察','历史补记']
 e=exam('成长观察测验',28,cl,[(uid,86),(ua,89),(ub,78)])
 assert [n['content'] for n in profile(e)['growthNotes']]==['近期观察','补录观察','历史补记']
 pg.reload()
 pg.select_option('#global-class-select',cl)
 go('students')
 pg.locator('button[data-v42-student]').filter(has_text='程雨桐').click()
 expect(pg.get_by_text('近期观察',exact=True)).to_be_visible()
 expect(pg.locator('body')).to_contain_text('2027-01-03')
 print('PASS growth chronology and follow-up dates, before and after exam')
 b.close()
