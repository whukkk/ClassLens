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

 def item(no,points,stem,answer='2',analysis='1+1=2',type='填空题',source_kind='教师原题'):
  return {'no':no,'type':type,'points':points,'stem':stem,'answer':answer,'analysis':analysis,'source_kind':source_kind}
 def asm(title,total,items,cls=cl,sub='数学'):
  return post('/api/teaching/assessments',{'class_name':cls,'subject':sub,'title':title,'scope':'单元复习','total_score':total,'duration_min':40,'items':items})['assessment']
 def one(aid,cls=cl):
  return next(x for x in get('/api/teaching/assessments',className=cls)['assessments'] if x['assessment_id']==aid)
 def approve(aid):
  return put('/api/teaching/assessments/'+aid,{'teacher_approved':True})['assessment']

 findings=[]

 # ===== S1：教师确认后改题 → 过审失效 → 修复总分 → 重新人工审定 =====
 a1=asm('S1过审后改题试卷',10,[item('1',5,'S1题一：计算一加一的值','2'),item('2',5,'S1题二：计算二加二的值','4')])
 aid1=a1['assessment_id']
 print('S1 create',a1['teacher_approved'],a1['review']['passed_deterministic'],a1['review']['error_count'],a1['review']['sum_points'],a1['total_score'],flush=True)
 assert a1['teacher_approved'] is False and a1['review']['passed_deterministic'] is True and a1['review']['error_count']==0
 a=approve(aid1)
 print('S1 approve',a['teacher_approved'],bool(a.get('approved_at')),bool(a.get('approved_by')),flush=True)
 assert a['teacher_approved'] is True and a.get('approved_at') and a.get('approved_by')
 assert one(aid1)['teacher_approved'] is True
 s,res=raw('PUT','/api/teaching/assessments/'+aid1,{'items':[item('1',5,'S1题一：计算一加一的值','2'),item('2',6,'S1题二：计算二加二的值','4')]})
 ea=res['assessment']
 print('S1 edit items',s,ea['teacher_approved'],ea.get('approved_at'),ea.get('approved_by'),ea['review']['error_count'],ea['review']['sum_points'],ea['total_score'],flush=True)
 assert s==200
 assert ea['teacher_approved'] is False and ea.get('approved_at') is None and ea.get('approved_by') is None, '改题后过审状态/审批时间未失效'
 assert ea['review']['passed_deterministic'] is False and ea['review']['error_count']==1 and ea['review']['sum_points']==11
 ctx=one(aid1)
 assert ctx['teacher_approved'] is False and ctx['review']['error_count']==1 and ctx['review']['sum_points']==11
 s,res=raw('PUT','/api/teaching/assessments/'+aid1,{'teacher_approved':True})
 print('S1 approve blocked',s,res.get('error'),flush=True)
 assert s==400 and '校验错误' in res.get('error','')
 assert one(aid1)['teacher_approved'] is False
 fix=put('/api/teaching/assessments/'+aid1,{'total_score':11})['assessment']
 print('S1 fix total',fix['teacher_approved'],fix['review']['passed_deterministic'],fix['review']['sum_points'],fix['total_score'],flush=True)
 assert fix['review']['passed_deterministic'] is True and fix['review']['error_count']==0 and fix['teacher_approved'] is False
 re=approve(aid1)
 print('S1 reapprove',re['teacher_approved'],bool(re.get('approved_at')),re['review']['passed_deterministic'],flush=True)
 assert re['teacher_approved'] is True and re.get('approved_at') and re['review']['passed_deterministic'] is True

 # ===== S2：更改总分/标题后过审失效；修改与审定同一请求被拒绝 =====
 a2=asm('S2过审后改总分试卷',10,[item('1',5,'S2题一：计算三加三的值','6'),item('2',5,'S2题二：计算四加四的值','8')])
 aid2=a2['assessment_id']
 assert approve(aid2)['teacher_approved'] is True
 s,res=raw('PUT','/api/teaching/assessments/'+aid2,{'total_score':12})
 ea=res['assessment']
 print('S2 change total',s,ea['teacher_approved'],ea.get('approved_at'),ea['review']['error_count'],ea['review']['sum_points'],ea['total_score'],flush=True)
 assert s==200 and ea['teacher_approved'] is False and ea.get('approved_at') is None and ea.get('approved_by') is None
 assert ea['review']['passed_deterministic'] is False and ea['review']['error_count']==1
 assert one(aid2)['teacher_approved'] is False
 s,res=raw('PUT','/api/teaching/assessments/'+aid2,{'total_score':10,'teacher_approved':True})
 print('S2 total+approve same request',s,res.get('error'),flush=True)
 assert s==400 and '先保存修改' in res.get('error','')
 now=one(aid2)
 assert now['total_score']==12 and now['teacher_approved'] is False
 put('/api/teaching/assessments/'+aid2,{'total_score':10}); assert approve(aid2)['teacher_approved'] is True
 s,res=raw('PUT','/api/teaching/assessments/'+aid2,{'items':[item('1',4,'S2题一：计算三加三的值','6'),item('2',6,'S2题二：计算四加四的值','8')],'teacher_approved':True})
 print('S2 items+approve same request',s,res.get('error'),flush=True)
 assert s==400 and '先保存修改' in res.get('error','')
 now=one(aid2)
 assert now['teacher_approved'] is True and now['items'][0]['points']==5, '合并请求被拒后不应改动原题'
 s,res=raw('PUT','/api/teaching/assessments/'+aid2,{'title':'S2改标题后试卷'})
 ea=res['assessment']
 print('S2 change title',s,ea['title'],ea['teacher_approved'],ea.get('approved_at'),flush=True)
 assert s==200 and ea['title']=='S2改标题后试卷' and ea['teacher_approved'] is False and ea.get('approved_at') is None
 s,res=raw('PUT','/api/teaching/assessments/'+aid2,{'title':'S2再改标题试卷','teacher_approved':True})
 print('S2 title+approve same request',s,res.get('error'),flush=True)
 assert s==400 and '先保存修改' in res.get('error','')
 assert one(aid2)['title']=='S2改标题后试卷'
 re=approve(aid2); assert re['teacher_approved'] is True

 # ===== S3：分数相加含小数（0.1 + 0.2 = 0.30000000000000004） =====
 a3=asm('S3小数求和试卷',0.3,[item('1',0.1,'S3题一：零点一加零点二','0.3'),item('2',0.2,'S3题二：零点二加零点一','0.3')])
 aid3=a3['assessment_id']
 rv=a3['review']
 print('S3 api',repr(rv['sum_points']),repr(a3['total_score']),rv['passed_deterministic'],rv['error_count'],[i['code'] for i in rv['issues']],flush=True)
 if rv['sum_points'] != a3['total_score']:
  findings.append(('S3-API', '0.1+0.2 的 sum_points=%r 与 total_score=%r 不相等（review 用 0.001 容差判过，但返回原始浮点）' % (rv['sum_points'], a3['total_score'])))
 if not rv['passed_deterministic']:
  findings.append(('S3-API', '0.1+0.2 总额 0.3 被判为不一致：%s' % rv['issues']))

 # S3b：容差边界 10 vs 10.0005（差 0.0005<0.001 被判一致）
 a3b=asm('S3b容差边界试卷',10,[item('1',5.0005,'S3b题一：容差边界题','10'),item('2',5,'S3b题二：容差边界补','10')])
 rvb=a3b['review']
 print('S3b tolerance',repr(rvb['sum_points']),repr(a3b['total_score']),rvb['passed_deterministic'],rvb['error_count'],flush=True)

 # 页面核对：三张卡片的显示与状态
 page=admin.new_page(); page.set_default_timeout(20000)
 page.goto(base); page.locator('body.cl-authenticated.cl-workspace-ready').wait_for()
 page.evaluate("async (c)=>{ await window.app.setActiveClass(c); await window.app.navigate('teaching'); }", cl)
 page.locator('.seg-tab').filter(has_text='出题与试卷审核').click()
 page.get_by_text('试卷草稿与基础格式校验').first.wait_for()
 card1=page.locator('.inset').filter(has_text='S1过审后改题试卷').first
 card2=page.locator('.inset').filter(has_text='S2改标题后试卷').first
 card3=page.locator('.inset').filter(has_text='S3小数求和试卷').first
 print('UI S1',card1.inner_text().replace('\n',' | '),flush=True)
 print('UI S2',card2.inner_text().replace('\n',' | '),flush=True)
 print('UI S3',card3.inner_text().replace('\n',' | '),flush=True)
 assert '教师已审定 ✓' in card1.inner_text() and '教师已审定 ✓' in card2.inner_text()
 if '0.30000000000000004' in card3.inner_text():
  findings.append(('S3-UI', '页面各题分值合计显示 0.30000000000000004（浮点尾差），与标称总分 0.3 按严格相等比较'))
 if card3.get_by_role('button',name='一键对齐总分').count()>0:
  bt=card3.get_by_role('button',name='一键对齐总分').first.inner_text()
  findings.append(('S3-UI', '页面出现“%s”按钮：review 已判通过，但界面严格比较仍提示总分不一致（0.1+0.2）' % bt))
 if '0.30000000000000004' in card3.inner_text() or card3.get_by_role('button',name='一键对齐总分').count()>0:
  findings.append(('S3-UI', 'S3 卡片浏览器实测显示 float 尾差/错误对齐按钮（见 UI S3 日志）'))
 print('FINDINGS', json.dumps(findings,ensure_ascii=False),flush=True)
 if findings:
  print('FOUND', len(findings), 'decimal-sum findings; core approval invalidation/re-approval passed',flush=True)
 else:
  print('PASS S1 edit->approval invalid->reapprove; S2 total/title change invalid & combined rejected; S3 decimal sums clean',flush=True)
 sys.exit(1 if findings else 0)
