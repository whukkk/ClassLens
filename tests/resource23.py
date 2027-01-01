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
with tempfile.TemporaryDirectory(prefix='班镜 R23 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 short=student(cl,'陶月','71001')
 long=student(cl,'陶月秋','71002')
 first=post('/api/resources',dict(title='前缀回归',class_name=cl,content='陶月秋 陶月 陶月 陶月秋'))['resource']
 one=post('/api/resources/'+first['resource_id']+'/reuse',dict(className=cl,studentUid=long))['result']
 assert one['content']=='陶月秋 陶月秋 陶月秋 陶月秋' and one['stripped_old_names']==2
 for i,name in enumerate(['张伟','张伟明','陈苗苗','班级','学生姓名']):student(cl,name,'7000'+str(i))
 text='张伟明、张伟、张伟明、陈苗苗、陈苗、孟晴。{{学生姓名}} {{班级}} {{考试名称}}'
 r=post('/api/resources',dict(title='虚构素材',class_name=cl,subject='数学',content=text))['resource']
 route='/api/resources/'+r['resource_id']
 def bind(student):return post(route+'/reuse',dict(className=cl,studentUid=student,examTitle='期中$&{{学生姓名}}'))['result']
 x=bind(ua)
 print(x['content'],x['stripped_old_names'])
 assert x['content']=='陈苗、陈苗、陈苗、陈苗、陈苗、陈苗。陈苗 '+cl+' 期中$&{{学生姓名}}'
 assert x['stripped_old_names']==5
 x=bind(None)
 assert x['stripped_old_names']==6 and x['content'].count('【待绑定学生】')==7
 assert get(route)['resource']['content']==text
 assert raw('POST',route+'/reuse',dict(className=cl,examTitle='考'*201))[0]==400
 assert '【待绑定考试】' in post(route+'/reuse',dict(className=cl,examTitle=''))['result']['content']
 assert len(post(route+'/reuse',dict(className=cl,examTitle='考'*200))['result']['content'])>200
 pg=admin.new_page()
 pg.set_default_timeout(7000)
 pg.goto(base)
 pg.select_option('#global-class-select',cl)
 def go(view,tab):pg.evaluate("([v,t])=>window.app.navigate(v,{subTab:t})",[view,tab])
 def row(text):return pg.locator('.inset').filter(has_text=text).last
 def dialogSave():pg.locator('dialog').get_by_role('button',name='保存',exact=True).click()
 go('teaching','resources')
 row('虚构素材').get_by_role('button',name='安全复用并重新绑定对象').click()
 pg.locator('dialog').get_by_label('绑定学生学号').fill('90101')
 pg.locator('dialog').get_by_label('考试名称').fill('期末回顾')
 dialogSave()
 box=pg.locator('#reuse-preview-box')
 expect(box).to_contain_text('仅匹配当前可见名册')
 expect(box).to_contain_text('已清理旧学生姓名 5 处')
 expect(box.locator('pre')).to_have_text('陈苗、陈苗、陈苗、陈苗、陈苗、陈苗。陈苗 '+cl+' 期末回顾')
 resource_id=r['resource_id']
 logs=[r for r in get('/api/rbac/users')['auditLogs'] if r['action']=='RESOURCE_REUSE' and r['resource']==resource_id]
 assert len(logs)==5,len(logs)
 print('PASS visible-roster note, empty/200/201 exam titles, five reuse records, UI preview')
 print('PASS longest names, repeated matches, placeholders, literal binding, unchanged source')
 b.close()
