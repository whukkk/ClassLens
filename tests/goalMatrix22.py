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
with tempfile.TemporaryDirectory(prefix='班镜 R9 测试-') as tmp, server(Path(tmp)) as base,sync_playwright() as pw:
 b=pw.chromium.launch(channel="chrome",headless=True)
 def ctx():return b.new_context(viewport={'width':1440,'height':920},extra_http_headers={'Origin':base})
 admin=ctx()
 def post(p,d):return request(admin,base,'POST',p,d)
 def get(p,**q):return request(admin,base,'GET',p+'?'+urllib.parse.urlencode(q))
 post('/api/auth/setup',{'username':'demo_school','password':pwd,'confirmPassword':pwd,'displayName':'虚构校方','organization':'虚构学校','gradeName':h['GRADE'],'classNames':[cl,cl2]})
 post('/api/auth/login',{'username':'demo_school','password':pwd})
 def student(cl,name,no):return post('/api/students/roster',{'name':name,'no':no,'className':cl})['student']['student_uid']
 uid=student(cl,'程雨桐','00123')
 ua=student(cl,'苏星星','00125')
 def exam(t,day,cls,scores,sub='数学',full=100):
  return post('/api/v45/intake/save',{'title':t,'date':'2026-12-%02d'%day,'classes':[cls],'subjects':[{'name':sub,'full':full}],'scores':[{'uid':u,'subject':sub,'status':'PRESENT' if v!=None else 'ABSENT','score':v} for u,v in scores]})['exam']['exam_id']
 def profile(e):return get('/api/students/'+uid,examId=e)
 def page(view):
  p=admin.new_page();p.set_default_timeout(9000);p.goto(base);p.locator('body.cl-authenticated.cl-workspace-ready').wait_for()
  p.evaluate('v=>window.app.navigate(v)',view)
  p.locator('#page-root:not([aria-busy="true"])').wait_for()
  return p
 def flag(e,**v):request(admin,base,'PUT','/api/exams/'+e,v)
 def group(e,subject='ALL'):return get('/api/analysis/class',examId=e,className=cl,subject=subject)
 def roster(e):return get('/api/students',examId=e,className=cl)['students'][0]
 def report(e):return get('/api/reports/preview',type='student_report',examId=e,className=cl,studentUid=uid,hideExactScore='false')['sections'][0]['paragraphs'][0]
 def effect():return get('/api/interventions',className=cl)['interventions'][0]['effectSummary']['avgDeltaRate']
 def changes(e):
  p=profile(e);a=group(e)
  return [p['compositeDelta'],a['overview']['avgRateDelta'],a['heatmap'][0]['deltaPrev'],roster(e)['deltaRate'],p['subjectDetails'][0]['deltaRate']]
 # ---------------- probe below: stage goal achievement boundary ----------------
 results=[]
 def check(name,cond,detail):
  results.append((name,bool(cond)));print(('PASS' if cond else 'FAIL'),name,json.dumps(detail,ensure_ascii=False),flush=True)
 def goal(subject,base_exam,target,note=''):
  return post('/api/students/'+uid+'/goals',{'subject':subject,'baseline_exam_id':base_exam,'target_value':target,'note':note})['goal']
 def goalOf(e,subject):
  gs=profile(e)['goals']
  return next(g for g in gs if g['subject']==subject)
 def brief(g):
  return {k:g.get(k) for k in ('subject','target_value','baseline_full','baseline_value','baseline_date','actual_score','actual_full','actual_value','achieved','comparison_note')}

 # Scenario 1: 单科 -- 基线满分100、目标60；后测满分250、得分149.9 => 折算59.96 不得达标
 base1=exam('基线月考',5,cl,[(uid,70),(ua,80)],full=100)
 g1=goal('数学',base1,60,'单科基线100目标60')
 p1=exam('后测250',20,cl,[(uid,149.9),(ua,200)],full=250)
 r1=goalOf(p1,'数学')
 print('S1 goal',json.dumps(brief(g1),ensure_ascii=False),flush=True)
 print('S1 post',json.dumps(brief(r1),ensure_ascii=False),flush=True)
 check('S1 单科149.9/250折算应等于59.96',str(r1['actual_value'])=='59.96',brief(r1))
 check('S1 单科59.96不得判定达成(目标60)',r1['achieved'] is False,brief(r1))
 check('S1 单科后测原始分149.9/250原样返回',r1['actual_score']==149.9 and r1['actual_full']==250,brief(r1))
 # 对照1：149.8/250=59.92 -> 59.9 不达成；150/250=60 达成
 p1b=exam('后测149.8',21,cl,[(uid,149.8),(ua,200)],full=250)
 r1b=goalOf(p1b,'数学');print('S1b 149.8/250',json.dumps(brief(r1b),ensure_ascii=False),flush=True)
 check('S1b 对照149.8/250=59.92不达成',r1b['achieved'] is False,brief(r1b))
 p1c=exam('后测150',22,cl,[(uid,150),(ua,200)],full=250)
 r1c=goalOf(p1c,'数学');print('S1c 150/250',json.dumps(brief(r1c),ensure_ascii=False),flush=True)
 check('S1c 对照150/250=60恰好达成',r1c['achieved'] is True,brief(r1c))
 # 对照2：同分制后测 59.96/100（若可录小数）——仅当接口接受小数
 # Scenario 2: 综合 ALL -- 同一后测 149.9/250 综合得分率59.96，目标60
 g2=goal('ALL',base1,60,'综合目标60')
 r2=goalOf(p1,'ALL')
 print('S2 goal',json.dumps(brief(g2),ensure_ascii=False),flush=True)
 print('S2 post',json.dumps(brief(r2),ensure_ascii=False),flush=True)
 print('S2 compositeRate',profile(p1)['current']['compositeRate'],'subjectRate',profile(p1)['current']['subjects']['数学']['rate'],flush=True)
 check('S2 综合得分率59.96不得达成',r2['achieved'] is False,brief(r2))
 check('S2 综合actual_value应为59.96',str(r2['actual_value'])=='59.96',brief(r2))
 # Scenario 2b: 综合两科加权平均=59.96（数学150/250=60? 否）——数学149.9/250=59.96 与 语文59.96/100 不可分开小数，改为数学149.9/250 + 语文149.8/250? 权均=59.94
 try:
  e2b=post('/api/v45/intake/save',{'title':'综合两科','date':'2026-12-23','classes':[cl],'subjects':[{'name':'数学','full':250},{'name':'语文','full':250}],'scores':[{'uid':uid,'subject':'数学','status':'PRESENT','score':149.9},{'uid':uid,'subject':'语文','status':'PRESENT','score':149.9},{'uid':ua,'subject':'数学','status':'PRESENT','score':200},{'uid':ua,'subject':'语文','status':'PRESENT','score':200}]})['exam']['exam_id']
  g2b=goal('ALL',base1,60,'综合两科目标60')
  r2b=goalOf(e2b,'ALL');pm=goalOf(e2b,'数学');pr=profile(e2b)
  print('S2b comp',pr['current']['compositeRate'],'math',pr['current']['subjects']['数学']['rate'],'goalALL',json.dumps(brief(r2b),ensure_ascii=False),'goalMath',json.dumps(brief(pm),ensure_ascii=False),flush=True)
  check('S2b 两科综合59.96不达成(ALL)',r2b['achieved'] is False,brief(r2b))
  check('S2b 两科中单科数学59.96不达成',pm['achieved'] is False,brief(pm))
 except Exception as ex:
  print('S2b skipped',repr(ex),flush=True)

 # Scenario 3: 同日多场与基线日期
 d0=exam('同日晨测',10,cl,[(uid,55),(ua,60)],full=100)
 d1=exam('同日基线场',10,cl,[(uid,60),(ua,60)],full=100)
 d2=exam('同日提高场',10,cl,[(uid,75),(ua,60)],full=100)
 g3=goal('数学',d1,70,'同日多场基线目标70')
 for label,e in [('同日晨测(录入在基线前)',d0),('基线场本身',d1),('同日提高场(录入在基线后)',d2)]:
  pr=profile(e);g=goalOf(e,'数学')
  print('S3',label,'exam_date',pr['exam']['exam_date'],'history',[(x['exam_id']==d0 and 'D0' or x['exam_id']==d1 and 'D1' or x['exam_id']==d2 and 'D2') for x in pr['history']],'prev',pr['prev'] and (pr['prev']['exam_id']==d2 and 'D2' or pr['prev']['exam_id']==d1 and 'D1' or pr['prev']['exam_id']==d0 and 'D0'),json.dumps(brief(g),ensure_ascii=False),flush=True)
 print('S3 goal baseline',json.dumps(brief(goalOf(d1,'数学')),ensure_ascii=False),'created',json.dumps(brief(g3),ensure_ascii=False),flush=True)
 r_d0=goalOf(d0,'数学');r_d1=goalOf(d1,'数学');r_d2=goalOf(d2,'数学')
 check('S3 基线场本身actual等于基线值60且不达成',r_d1['actual_value']==60 and r_d1['achieved'] is False,brief(r_d1))
 check('S3 同日在基线之前的场次(55)不应被当作基线后达标',r_d0['achieved'] is False,brief(r_d0))
 print('S3 observed same_day_eligible D0/D2:',r_d0['actual_value'],r_d2['actual_value'],r_d2['achieved'],flush=True)
 # Scenario 3b: 同一日期里排在基线场之前的另一场（已达标分数75），是否被当作基线后达标
 e0=exam('同日前置场',11,cl,[(uid,75),(ua,60)],full=100)
 e1=exam('同日基线场二',11,cl,[(uid,60),(ua,60)],full=100)
 goal('数学',e1,70,'同日多场-前置于基线的场次')
 pr0=profile(e0);g0=goalOf(e0,'数学')
 print('S3b prev-order-exam-profile',json.dumps(brief(g0),ensure_ascii=False),'history_ids',[('E0' if x['exam_id']==e0 else 'E1' if x['exam_id']==e1 else x['exam_id']) for x in pr0['history']],'prev',pr0['prev'] and ('E0' if pr0['prev']['exam_id']==e0 else 'E1' if pr0['prev']['exam_id']==e1 else '?'),'e0_created_before_e1',True,flush=True)
 check('S3b 与基线同日但排在基线之前的场次75分不应算作基线后达标',g0['achieved'] is False,brief(g0))

 print('SUMMARY',json.dumps({'pass':sum(1 for _,c in results if c),'fail':sum(1 for _,c in results if not c),'fails':[n for n,c in results if not c]},ensure_ascii=False),flush=True)
 b.close()
 assert all(c for _,c in results),[n for n,c in results if not c]
