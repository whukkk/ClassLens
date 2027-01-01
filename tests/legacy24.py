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
 path='/api/teaching/assessments'
 item=dict(no='1',type='填空题',points=0.1,stem='求二加三的和。',answer='5',analysis='2+3=5',source_kind='教师原题')
 other=dict(item,no='2',stem='求三加三的和。',answer='6',analysis='3+3=6',points=0.2)
 def paper(title,total):return post(path,dict(class_name=cl,subject='数学',title=title,total_score=total,items=[item,other]))['assessment']
 a=paper('历史小数总分',0.1+0.2)
 c=paper('核实小数差异',0.3005)
 assert a['review']['passed_deterministic'] and not c['review']['passed_deterministic']
 pg=admin.new_page()
 pg.set_default_timeout(7000)
 pg.goto(base)
 pg.select_option('#global-class-select',cl)
 def go(view,tab=''):pg.evaluate("([v,t])=>window.app.navigate(v,{subTab:t})",[view,tab])
 def row(text):return pg.locator('.inset').filter(has_text=text).last
 dlg=pg.locator('dialog[open]').last
 def save():dlg.get_by_role('button',name='保存',exact=True).click()
 go('teaching','assessments')
 legacy=row('历史小数总分')
 expect(legacy).to_be_visible()
 print('legacy',legacy.inner_text()[:380])
 assert '一键对齐' not in legacy.inner_text() and '0.30000000000000004' not in legacy.inner_text()
 expect(row('核实小数差异')).to_contain_text('一键对齐')
 row('核实小数差异').get_by_role('button',name='一键对齐',exact=False).click()
 expect(row('核实小数差异')).not_to_contain_text('一键对齐')
 updated=next(x for x in get(path,className=cl)['assessments'] if x['assessment_id']==c['assessment_id'])
 assert updated['total_score']==0.3 and updated['review']['passed_deterministic'] and not updated['teacher_approved']
 print('PASS historical 0.30000000000000004 normalized in UI, 0.3005 shows alignment and applies unapproved correction')
 b.close()
