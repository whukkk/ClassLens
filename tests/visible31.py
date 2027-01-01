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
with tempfile.TemporaryDirectory(prefix='班镜 R31 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 uc=student(cl,'方宁','90103')
 students=[uid,ua,ub,uc]
 def record(title,day,marks):
  data={'title':title,'date':'2026-12-'+day,'classes':[cl],'subjects':[dict(name=s,full=100) for s in ['数学','语文']],'scores':[dict(uid=u,subject=s,status='ABSENT' if v is None else 'PRESENT',score=v) for u,pair in zip(students,marks) for s,v in zip(['数学','语文'],pair)]}
  return post('/api/v45/intake/save',data)['exam']['exam_id']
 first=record('数学语文第一单元','10',[(60,90),(90,60),(0,50),(None,70)])
 last=record('数学语文第二单元','24',[(90,60),(60,90),(0,None),(None,80)])
 reopen('class-analysis')
 wait()
 one=pg.locator('[data-mode="single"]')
 if one.get_attribute('aria-pressed')!='true':one.click();wait()
 pg.locator('select[aria-label="考试"]').select_option(last)
 wait()
 root=pg.locator('#v43-students')
 search=pg.get_by_label('搜索学生名单',exact=True)
 trend=pg.get_by_label('学生名单趋势',exact=True)
 scale=pg.get_by_label('显示标准分、百分位与等级',exact=True)
 def subject(name):
  pg.locator('select[aria-label="学科"]').select_option(name)
  wait()
 def table():
  return root.locator('tr:visible').evaluate_all("rs=>rs.map(r=>Array.from(r.cells,c=>c.innerText.trim()))")
 def names(rows):return sorted(r[0] for r in rows[1:])
 def export(label):
  with pg.expect_download(timeout=14000) as ev:click('导出可见明细 CSV')
  p=(art or Path(tmp))/(label+'.csv')
  ev.value.save_as(str(p))
  with p.open('r',encoding='utf-8-sig',newline='') as buf:rs=list(csv.reader(buf))
  print(label,'table',table(),'csv',rs,flush=True)
  return rs
 def capture(k):
  if art:
   root.scroll_into_view_if_needed()
   pg.wait_for_timeout(650)
   root.screenshot(path=str(art/(k+'.png')),animations='disabled')
 def run(team):
  subject('ALL' if team in ['Claude','Codex'] else '数学')
  if team=='AGY':
   search.fill('陈苗')
   expect(root.locator('.v42-search-count')).to_contain_text('显示 1 / 3 人')
   rs=export('name')
   case('姓名筛选只导出可见学生',names(rs)==names(table())==['陈苗'])
   search.fill('无匹配')
   case('无匹配时名单为空',not names(table()) and root.get_by_text('没有匹配的学生名单').is_visible())
   search.fill(cl)
   rs=export('class')
   case('班级搜索恢复该班三名数学实考学生',names(rs)==names(table())==sorted(['陈苗','程雨桐','周天']))
  elif team=='DSH':
   scale.check()
   wait()
   rows=table()
   rs=export('scale')
   case('展开后页面有三项换算指标',all(k in rows[0] for k in ['标准分Z','百分位','等级']))
   case('导出包含展开的三个可见列',all(k in rs[0] for k in ['标准分Z','百分位','等级']))
   def same(k):
    return k in rs[0] and {r[0]:r[rs[0].index(k)] for r in rs[1:]}=={r[0]:r[rows[0].index(k)] for r in rows[1:]}
   case('标准分与页面一致',same('标准分Z'))
   case('百分位与页面一致',same('百分位'))
   case('等级与页面一致',same('等级'))
   expected={'程雨桐':'A（优秀 ≥85%）','陈苗':'C（及格 60-74%）','周天':'D（待夯实 <60%）'}
   case('页面完整显示等级文字',all(r[rows[0].index('等级')]==expected[r[0]] for r in rows[1:]))
   case('导出标准分为可计算数值', '标准分Z' in rs[0] and all(float(r[rs[0].index('标准分Z')])==float(next(x[rows[0].index('标准分Z')] for x in rows if x[0]==r[0])) for r in rs[1:]))
  elif team=='Kimi':
   for value,n in [('UP','程雨桐'),('DOWN','陈苗')]:
    trend.select_option(value)
    wait()
    rs=export(value)
    case(value+'数学进退步按本科筛选',names(rs)==names(table())==[n])
    case(value+'名单筛选保持全班均分','50 (50%)' in pg.locator('#page-root').inner_text())
  elif team=='Buddy':
   scale.check()
   wait()
   search.fill('周天')
   rows=table()
   rs=export('zero')
   case('单科实考零分可见并导出',names(rs)==['周天'] and rs[1][rs[0].index('数学')]=='0')
   case('零分筛选后百分位保留全班口径',len(rows)==2 and rows[1][rows[0].index('百分位')].startswith('P33'))
   click('重置筛选')
   wait()
   case('重置恢复全科全名单并关闭换算',not scale.is_checked() and search.input_value()=='' and len(names(table()))==4 and '语文' in table()[0])
  elif team=='Claude':
   rows=table()
   rs=export('all')
   case('综合名单保留部分缺考学生',len(names(rs))==4 and names(rs)==names(rows))
   for n,s in [('方宁','数学'),('周天','语文')]:
    screen=next(r[rows[0].index(s)] for r in rows if r[0]==n)
    file=next(r[rs[0].index(s)] for r in rs if r[0]==n)
    case(n+s+'缺考显示与导出一致',screen==file=='缺考')
   case('未展开时不附加换算列',not any(k in rs[0] for k in ['标准分Z','百分位','等级']))
  elif team=='Codex':
   scale.check()
   wait()
   search.fill('陈苗')
   rs=export('scaled-filter')
   case('全科展开换算后只导出筛选行',names(rs)==names(table())==['陈苗'])
   case('全科筛选保留换算列',all(k in rs[0] for k in ['标准分Z','百分位','等级']))
   search.fill('')
   scale.uncheck()
   wait()
   rs=export('collapsed')
   case('关闭换算后导出不含换算列',not any(k in rs[0] for k in ['标准分Z','百分位','等级']))
  capture(team)

 for t in ['AGY','DSH','Kimi','Buddy','Claude','Codex']:
  click('重置筛选')
  wait()
  run(t)
 case('页面无脚本异常',not errors)
 finish()
