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
with tempfile.TemporaryDirectory(prefix='班镜 R29 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 def wait():
  pg.locator('#page-root:not([aria-busy="true"])').wait_for()
  pg.wait_for_timeout(380)
 def run(team):
  specs={
   'AGY':[(100,90,70)],
   'DSH':[(100,80,80),(100,90,70)],
   'Buddy':[(100,80,80),(100,80,60),(100,None,None)],
   'Kimi':[(150,105,105),(100,85,75),(120,84,60)],
   'Claude':[(100,90,70),(100,80,80),(100,55,65)],
   'Low':[(100,80,80),(100,60,60),(100,60,60)],
   'Empty':[(100,None,None),(100,None,None),(100,None,None)],
   'Codex':[(100,0,0),(100,85,75),(100,None,None),(100,70,70)]}
  subs=['数学','语文','英语','物理']
  spec=specs[team]
  data={'title':'单元练习'+team,'date':'2026-12-23','classes':[cl],'subjects':[dict(name=s,full=f) for s,(f,x,y) in zip(subs,spec)],'scores':[dict(uid=k,subject=s,status='ABSENT' if v is None else 'PRESENT',score=v) for s,(f,x,y) in zip(subs,spec) for k,v in [(uid,x),(ua,y),(ub,None)]]}
  key=post('/api/v45/intake/save',data)['exam']['exam_id']
  reopen('class-analysis')
  wait()
  one=pg.locator('[data-mode="single"]')
  if one.get_attribute('aria-pressed')!='true':one.click();wait()
  pg.locator('select[aria-label="考试"]').select_option(key)
  wait()
  pg.locator('select[aria-label="学科"]').select_option('ALL')
  wait()
  graph=pg.locator('#ca-radar')
  graph.scroll_into_view_if_needed()
  pg.mouse.move(0,0)
  graph.focus()
  tip=pg.locator('#v41-tip')
  expect(tip).to_be_visible()
  title=graph.locator('..').locator('.section-sub').inner_text()
  msg=tip.inner_text()
  pts=graph.locator('svg circle').evaluate_all("nodes=>nodes.map(n=>n.getAttribute('aria-label'))")
  print(team,spec,title,msg.replace(chr(10),' / '),pts,flush=True)
  if pts:pg.wait_for_timeout(1800)
  if art:pg.screenshot(path=str(art/(team+'.png')),animations='disabled')
  return title,msg,pts

 title,msg,pts=run('AGY')
 case('单科摘要提示不可比','无法跨科比较' in title)
 case('单科图表提示不列两极','无法跨科比较' in msg and '最高' not in msg and '最低' not in msg)
 title,msg,pts=run('DSH')
 case('同分摘要持平','持平' in title)
 case('同分提示不人为区分高低','持平' in msg and '最高' not in msg and '最低' not in msg)
 title,msg,pts=run('Buddy')
 case('全缺考科目不参与摘要','英语' not in title and '语文' in title)
 case('缺考不作零分求差距','英语' not in msg and '语文' in msg and '10.0 个百分点' in msg)
 case('两科有效不画三轴雷达图',len(pts)==0)
 title,msg,pts=run('Kimi')
 case('满分不同比较得分率','语文' in msg and '英语' in msg and '20.0 个百分点' in msg)
 case('满分不同图点与学科匹配',len(pts)==3 and all(any(s in p and '平均得分率：'+str(v)+'.0%' in p for p in pts) for s,v in [('数学',70),('语文',80),('英语',60)]))
 title,msg,pts=run('Claude')
 case('并列最高摘要完整','数学、语文' in title)
 case('并列最高提示完整','数学、语文' in msg and '英语' in msg)
 title,msg,pts=run('Low')
 case('并列最低提示完整','语文、英语' in msg and '数学' in msg)
 title,msg,pts=run('Codex')
 case('零分实考仍排最低','数学' in msg and '英语' not in msg)
 case('保留实考零分图点',any('数学' in p and '平均得分率：0.0%' in p for p in pts))
 case('剔除缺考图点后标签保持对应',len(pts)==3 and any('物理' in p and '平均得分率：70.0%' in p for p in pts) and all('英语' not in p for p in pts))
 title,msg,pts=run('Empty')
 case('全缺考无有效学科','暂无有效' in title and '暂无有效' in msg and '最高' not in msg)
 case('全缺考不画雷达点',not pts)
 case('切换考试无页面错误',not errors)
 finish()
