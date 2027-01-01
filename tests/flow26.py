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
with tempfile.TemporaryDirectory(prefix='班镜 R26 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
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
 e=exam('沟通练习',22,cl,[(uid,87),(ua,80),(ub,81)])
 path='/api/comms'
 a=post(path+'/draft',dict(examId=e,className=cl,studentUid=uid,scenario='post_exam',style='warm',content='家长您好，请复习例题。'))
 route=path+'/'+a['comm_id']
 def current():return get(path,examId=e)['communications'][0]
 def openDraft():
  pg.reload()
  pg.select_option('#global-class-select',cl)
  go('communications')
  expect(pg.locator('#comm-editor')).to_be_visible()
 edit=pg.locator('#comm-editor')
 def btn(name):return pg.get_by_role('button',name=name,exact=True)
 def click(name):
  btn(name).click()
  pg.wait_for_timeout(600)
 put(route,dict(approved=True))
 openDraft()
 put(route,dict(content='另一份已核实的记录',approved=True))
 pg.evaluate("window.clCopyText=async txt=>{window.testCopied=txt;return true}")
 click('复制到剪贴板（不会发送）')
 case('旧稿复制不改远程已审内容',current()['content']=='另一份已核实的记录' and current()['approved'] and not pg.evaluate('window.testCopied'))
 put(route,dict(approved=True))
 openDraft()
 put(route,dict(content='再次调整后的正式沟通稿',approved=True))
 pg.locator('select').filter(has=pg.locator('option[value="已跟进"]')).select_option('已跟进')
 pg.wait_for_timeout(500)
 case('旧页面不能为新稿标记已跟进',current()['workflow_status']=='已审核')
 openDraft()
 dateInput=pg.get_by_title('设置后续跟进时间')
 for v in ['2027-05-02','2027-05-09']:
  dateInput.fill(v)
  pg.wait_for_timeout(500)
 case('连续修改跟进日期可保存',current()['follow_up_date']=='2027-05-09')
 openDraft()
 edit.fill('修改后暂不审核的内容')
 click('保存修改并复查合规')
 case('修改已审稿后重置审核',current()['content']=='修改后暂不审核的内容' and not current()['approved'])
 openDraft()
 pg.once('dialog',lambda d:d.accept())
 click('人工审核通过')
 pg.evaluate("window.clCopyText=async txt=>{window.testCopied=txt;return true}")
 click('复制到剪贴板（不会发送）')
 case('已审稿模拟复制可更新状态',current()['workflow_status']=='已复制' and pg.evaluate('window.testCopied')==current()['content'])
 openDraft()
 put(route,dict(workflow_status='已跟进'))
 pg.locator('select').filter(has=pg.locator('option[value="已跟进"]')).select_option('待审核')
 pg.wait_for_timeout(500)
 case('同稿旧窗口不能回退新跟进状态',current()['workflow_status']=='已跟进')
 put(route,dict(approved=True))
 openDraft()
 edit.fill('仍在编辑尚未保存的新草稿')
 pg.locator('select').filter(has=pg.locator('option[value="已跟进"]')).select_option('已跟进')
 pg.wait_for_timeout(500)
 case('切换状态不丢未保存草稿',edit.input_value()=='仍在编辑尚未保存的新草稿')
 finish()
