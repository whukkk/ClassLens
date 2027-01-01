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
 def fileRows(kind):
  f=download(kind,kind+'-multi')
  if kind=='csv':
   with f.open('r',encoding='utf-8-sig',newline='') as buf:return list(csv.reader(buf))
  with zipfile.ZipFile(f) as z:
   assert z.testzip() is None
   if kind=='xlsx':
    return [[''.join(c.itertext()) for c in r.findall('{*}c')] for n in z.namelist() if n.startswith('xl/worksheets/sheet') for r in ET.fromstring(z.read(n)).findall('.//{*}row')]
   return [[''.join(c.itertext()) for c in r.findall('{*}tc')] for r in ET.fromstring(z.read('word/document.xml')).findall('.//{*}tr')]
 def tableCheck(kind,rs):
  head=[r for r in rs if len(r)==2 and r[0] in ['实考人次','综合平均得分率 (%)','及格率 (%)','优秀率 (%)']]
  people=[r for r in rs if r and r[0].startswith('学生 ')]
  trend=[r for r in rs if r and r[0] in labels]
  print(kind,head,trend,people,flush=True)
  case(kind+'汇总按四个实考人次统计',dict(head)=={'实考人次':'4','综合平均得分率 (%)':'70','及格率 (%)':'75','优秀率 (%)':'25'})
  case(kind+'逐次保留全缺考场次',len(trend)==3 and [r[2] for r in trend]==['70','暂无','70'] and [r[3] for r in trend]==['2','0','2'])
  case(kind+'个人变化按不同满分折算',len(people)==3 and sorted(r[-1] for r in people)==['-10','10','不可比'])
 def htmlCheck():
  page=report('series')
  tableCheck('HTML',rows(page))
  section=page.locator('section').filter(has_text='所选考试逐次对比').first
  svg=section.locator('svg')
  pts=svg.locator('circle').count()
  paths=svg.locator('polyline').evaluate_all("ns=>ns.map(n=>n.getAttribute('points'))")
  print('chart',pts,paths,section.locator('figcaption').all_text_contents(),page.locator('.pie-wrap').all_inner_texts(),flush=True)
  case('趋势图只标出两场有效成绩',pts==2)
  case('缺考场次在图上保留位置和标识','中段测验' in svg.text_content() or '暂无' in svg.text_content() or '缺考' in svg.text_content())
  case('不跨缺考场次连线',not any(len(p.strip().split())>=2 for p in paths))
  case('多次报告及格率图明确综合口径','综合及格率' in page.locator('.pie-wrap').inner_text())
  if art:section.screenshot(path=str(art/'multi.png'))
  page.close()
 def singleCheck():
  pick('single')
  page=report('single')
  print('single',rows(page)[:12],page.locator('figcaption').all_text_contents(),flush=True)
  case('单次报告仅包含当前考试',labels[-1] in page.locator('body').inner_text() and labels[0] not in page.locator('body').inner_text())
  case('单次报告不称历次走势',not page.locator('svg[aria-label*="历次"]').count() and '横轴按考试时间' not in page.locator('body').inner_text())
  page.close()

 pick('multi')
 live=pg.locator('svg[aria-label="所选考试成绩趋势"]').first
 expect(live).to_be_visible()
 print('live',live.locator('.v46-exam-hit').count(),live.locator('.v46-data-dot').count(),flush=True)
 case('页面三场考试保留三处位置',live.locator('.v46-exam-hit').count()==3 and live.locator('.v46-data-dot').count()==2)
 if art:
  live.scroll_into_view_if_needed()
  pg.wait_for_timeout(1700)
  live.screenshot(path=str(art/'live.png'))
 page=report('gap')
 chart=page.locator('section').filter(has_text='所选考试逐次对比').first.locator('svg')
 print('export',chart.evaluate("e=>e.outerHTML")[:2000],flush=True)
 page.close()
 # A present score of zero must still appear in the adjacent results.
 labels.append('加练测验')
 ids.append(exam(labels[-1],27,cl,[(uid,0),(ua,0),(ub,None)]))
 reopen('class-analysis')
 wait()
 pick('multi')
 page=report('adjacent')
 sec=page.locator('section').filter(has_text='所选考试逐次对比').first
 fig=sec.locator('svg')
 dots=fig.locator('circle').evaluate_all("ns=>ns.map(n=>[Number(n.getAttribute('cx')),Number(n.getAttribute('cy'))])")
 lines=fig.locator('polyline,path,line').evaluate_all("ns=>ns.map(n=>[n.tagName,n.getAttribute('points')||n.getAttribute('d')||n.getAttribute('x1')+','+n.getAttribute('y1')+' '+n.getAttribute('x2')+','+n.getAttribute('y2')])")
 print('adjacent',dots,lines,flush=True)
 case('实考零分在报告中保留数值点',len(dots)==3 and dots[-1][1]>dots[-2][1] and any(r[0]==labels[-1] and r[2]=='0' for r in rows(page)))
 if art:sec.screenshot(path=str(art/'adjacent.png'))
 page.close()
 finish()
