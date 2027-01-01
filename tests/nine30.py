from pathlib import Path
import runpy, tempfile,json,os,urllib.parse,time,sys
from playwright.sync_api import sync_playwright, expect
wd=Path(__file__).resolve().parents[1]
art=Path(os.environ['CL_REPORT_DIR']) if 'CL_REPORT_DIR' in os.environ else None
out=wd/'tests'
os.environ['PATH']=str(wd/'runtime')+os.pathsep+os.environ['PATH']
h=runpy.run_path(str(wd/'tests/audit005-frontend-regression.py'))
server,request,newuser=[h[k] for k in ('server','request','newuser')]
server.__wrapped__.__globals__['ROOT']=wd
cl,cl2='初一甲班','初一乙班'
pwd=h['USER_PASSWORD']
with tempfile.TemporaryDirectory(prefix='班镜 R30 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 def reopen(view,tab=''):
  pg.reload()
  choose('global-class-select',cl)
  go(view,tab)
 import csv,zipfile,xml.etree.ElementTree as ET
 def wait():
  pg.locator('#page-root:not([aria-busy="true"])').wait_for()
  pg.wait_for_timeout(440)
 labels=['起点测验','中段测验','期末测验']
 ids=[exam(n,d,cl,list(zip([uid,ua,ub],marks)),full=full) for n,d,marks,full in zip(labels,[3,11,23],[[90,50,None],[None,None,None],[120,90,None]],[100,100,150])]
 reopen('class-analysis')
 wait()
 def pick(mode):
  btn=pg.locator('[data-mode="'+mode+'"]')
  if btn.get_attribute('aria-pressed')!='true':btn.click();wait()
  if mode=='multi':
   pg.evaluate('window.app.v44OpenPicker()')
   for n in labels:dlg.get_by_label(n,exact=True).check()
   click('应用并分析')
   wait()
  else:
   pg.locator('select[aria-label="考试"]').select_option(ids[-1])
   wait()
  pg.locator('select[aria-label="学科"]').select_option('数学')
  wait()
 def download(kind,stem):
  pg.get_by_role('button',name='导出成绩分析',exact=True).first.click()
  dlg.get_by_role('button',name={'html':'图文报告','xlsx':'Excel 工作簿','docx':'Word 报告','csv':'CSV 数据'}[kind]).click()
  dlg.get_by_label('学生明细导出范围').select_option('anonymous')
  with pg.expect_download(timeout=18000) as ev:dlg.get_by_role('button',name='确认导出').click()
  p=(art or Path(tmp))/(stem+'.'+kind)
  ev.value.save_as(str(p))
  return p
 def report(stem):
  page=admin.new_page()
  page.set_content(download('html',stem).read_text('utf8'))
  page.set_default_timeout(4500)
  return page
 def rows(r):
  return r.locator('table tr').evaluate_all("rs=>rs.map(r=>Array.from(r.cells,c=>c.innerText))")

 for i in range(6):
  labels.append('七年级数学第'+str(i+1)+'单元练习')
  exam(labels[-1],12+i,cl,[(uid,80),(ua,60),(ub,None)])
 reopen('class-analysis')
 wait()
 pick('multi')
 page=report('nine')
 sec=page.locator('section').filter(has_text='所选考试逐次对比').first
 chart=sec.locator('svg')
 areas=chart.evaluate('''svg=>[...svg.querySelectorAll("text")].map(t=>{let r=t.getBBox();return [t.textContent,r.x,r.y,r.x+r.width,r.y+r.height]})''')
 overlaps=[(a[0],b[0]) for i,a in enumerate(areas) for b in areas[:i] if min(a[3],b[3])-max(a[1],b[1])>1 and min(a[4],b[4])-max(a[2],b[2])>1]
 print('OVERLAPS',overlaps,flush=True)
 if art:sec.screenshot(path=str(art/'nine.png'))
 case('九场报告图中文字不重叠',not overlaps)
 case('所选九场都能从表格核对',len([r for r in rows(page) if r and r[0] in labels])==9)
 page.close()
 finish()
