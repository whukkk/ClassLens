"""Isolated browser-to-Node/SQLite grade analytics, actual files and question details."""
from pathlib import Path
import importlib.util, tempfile, urllib.parse, zipfile, json, re
from playwright.sync_api import sync_playwright,expect
spec=importlib.util.spec_from_file_location('audit_helper',Path(__file__).with_name('audit-e2e.py'))
# Load only shared definitions before executable suite.
source=Path(__file__).with_name('audit-e2e.py').read_text(encoding='utf8')
prefix=source[:source.index('def first_setup():')]
ns={'__file__':str(Path(__file__))};exec(prefix,ns)
server=ns['server']
password='Grade-Suite-120!test'
Q=urllib.parse.quote
with tempfile.TemporaryDirectory(prefix='classlens-grade-complete-') as tmp,sync_playwright() as pw:
 browser=pw.chromium.launch(channel='chrome',headless=True)
 errors=[]; saved={}
 def request(ctx,base,method,path,payload=None,expected=None):
  r=ctx.request.fetch(base+path,method=method,data=payload,headers={'Origin':base})
  assert r.status==expected if expected else r.ok,(method,path,r.status,r.text()[:600])
  return r.json()
 def openpage(ctx,base):
  p=ctx.new_page();p.set_default_timeout(9000);p.on('dialog',lambda d:d.accept());p.on('pageerror',lambda e:errors.append(str(e)));p.goto(base)
  p.locator('body.cl-authenticated').wait_for(state='visible');return p
 def go(p,view):p.locator('#nav-list [data-view="'+view+'"]').click();expect(p.locator('#page-root')).not_to_have_attribute('aria-busy','true')
 def label(d,n,v):d.get_by_label(n,exact=True).fill(str(v))
 def post(ctx,base,path,body):return request(ctx,base,'POST',path,body)
 def login(ctx,base,u):return post(ctx,base,'/api/auth/login',{'username':u,'password':password})
 def scoped(ctx,base,exam,subject='数学',cls='一班'):
  return request(ctx,base,'GET','/api/analysis/class?examId='+exam+'&subject='+Q(subject)+'&className='+Q(cls))
 with server(tmp) as base:
  a=browser.new_context(extra_http_headers={'Origin':base});t=browser.new_context(extra_http_headers={'Origin':base});o=browser.new_context(extra_http_headers={'Origin':base});m=browser.new_context(extra_http_headers={'Origin':base});l=browser.new_context(extra_http_headers={'Origin':base})
  post(a,base,'/api/auth/setup',{'username':'grade_root','password':password,'confirmPassword':password,'displayName':'验收校方','organization':'验收学校','gradeName':'高一','classNames':['一班','二班']})
  def make(ctx,name,role,classes,subs):
   post(ctx,base,'/api/auth/users',{'username':name,'password':password,'confirmPassword':password,'displayName':name,'role_code':role,'allowed_grades':['高一'],'allowed_classes':classes,'allowed_subjects':subs})
  make(a,'grade_lead','grade_lead',[],[]);login(l,base,'grade_lead');make(l,'grade_manager','homeroom_teacher',['一班'],[]);login(m,base,'grade_manager');make(l,'grade_other','homeroom_teacher',['二班'],[]);login(o,base,'grade_other');make(m,'grade_teacher','subject_teacher',['一班'],['数学']);login(t,base,'grade_teacher')
  st=[]
  for no,name,cls in [('GR001','同学甲','一班'),('GR002','同学乙','一班'),('GR003','未参考同学','一班'),('GR004','隔离学生','二班')]:
   st.append(post(a,base,'/api/students/roster',{'name':name,'no':no,'className':cls})['student']['student_uid'])
  p=openpage(a,base);go(p,'students');expect(p.get_by_label('选择学生档案')).to_be_visible();p.get_by_label('选择学生档案').select_option(st[0]);expect(p.get_by_text('暂无小题数据',exact=False)).to_be_visible()
  p.get_by_role('button',name='添加成长记录',exact=True).click();obs=p.locator('dialog[open]').last;obs.locator('textarea').fill('真实课前观察记录')
  with p.expect_response(lambda r:'/growth-notes' in r.url and r.request.method=='POST') as rr:obs.get_by_role('button',name='保存',exact=True).click()
  assert rr.value.ok,rr.value.text();expect(p.get_by_text('真实课前观察记录',exact=True)).to_be_visible()
  go(p,'scores');p.get_by_role('button',name='＋ 新建考试',exact=True).click();d=p.locator('dialog[open]').last;label(d,'考试名称','专项测试一')
  for cb in d.locator('.v45-subject-list input[type=checkbox]').all():
   if cb.get_attribute('aria-label')=='选择数学':cb.check()
   else:cb.uncheck()
  label(d,'数学满分',100);d.get_by_label('一班',exact=True).check();d.get_by_label('二班',exact=True).uncheck()
  d.get_by_role('button',name='下一步').click();d.get_by_role('button',name='选择试卷文件').click()
  paper=b'%PDF-1.4\n% Synthetic test paper bytes\n%%EOF'
  picker=p.locator('dialog[open]').last;picker.locator('input[type=file]').set_input_files({'name':'验收试卷.pdf','mimeType':'application/pdf','buffer':paper});picker.get_by_role('button',name='确认上传').click()
  d.get_by_role('button',name='下一步').click()
  # Upload actual CSV from disk buffer; blank is unrecorded, 0 is genuine score.
  d.get_by_role('button',name='上传成绩表').click();picker=p.locator('dialog[open]').last
  csv='学号,姓名,班级,数学\nGR001,同学甲,一班,80\nGR002,同学乙,一班,60\nGR003,未参考同学,一班,缺考\n'.encode('utf8')
  picker.locator('input[type=file]').set_input_files({'name':'验收成绩.csv','mimeType':'text/csv','buffer':csv})
  picker.get_by_role('button',name=re.compile('确认|读取|导入')).last.click()
  expect(d.get_by_label('同学甲 数学')).to_have_value('80');expect(d.get_by_label('同学乙 数学')).to_have_value('60')
  # Same grades via genuine two-sheet workbook: choose explicitly (not implicit first sheet).
  from openpyxl import Workbook
  from io import BytesIO
  wb=Workbook();wb.active.title='说明';wb.active.append(['忽略此页'])
  # Formula values intentionally refused, not silently cached.
  fwb=Workbook();fwb.active.append(['学号','姓名','班级','数学']);fwb.active.append(['GR001','同学甲','一班','=40+40'])
  fbuf=BytesIO();fwb.save(fbuf);d.get_by_role('button',name='上传成绩表').click();picker=p.locator('dialog[open]').last
  picker.locator('input[type=file]').set_input_files({'name':'公式分数.xlsx','mimeType':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','buffer':fbuf.getvalue()});picker.get_by_role('button',name='确认上传').click()
  expect(d.locator('.v41-error')).to_contain_text('公式')
  ws=wb.create_sheet('本次成绩')
  for r in [['学号','姓名','班级','数学'],['GR001','同学甲','一班',80],['GR002','同学乙','一班',60],['GR003','未参考同学','一班','缺考']]:ws.append(r)
  buf=BytesIO();wb.save(buf)
  d.get_by_role('button',name='上传成绩表').click();picker=p.locator('dialog[open]').last
  picker.locator('input[type=file]').set_input_files({'name':'真实成绩.xlsx','mimeType':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','buffer':buf.getvalue()})
  picker.get_by_role('button',name='确认上传').click()
  picker=p.get_by_role('dialog',name='选择成绩工作表');picker.locator('select').select_option(label='本次成绩 · 4 行');picker.get_by_role('button',name='读取选中工作表').click()
  expect(d.get_by_label('同学甲 数学')).to_have_value('80')
  d.get_by_role('button',name='下一步').click()
  with p.expect_response(lambda r:r.url.endswith('/api/v45/intake/save') and r.request.method=='POST') as rr:d.get_by_role('button',name='保存并分析').click()
  assert rr.value.ok,rr.value.text();exam=rr.value.json()['exam']['exam_id'];saved['exam']=exam
  initial=scoped(a,base,exam);assert initial['overview']['avgRate']==70 and initial['overview']['presentCount']==2 and not initial['knowledgePoints']
  go(p,'scores');file=p.locator('.v42-file-row').filter(has_text='验收试卷.pdf')
  with p.expect_download() as dl:file.get_by_role('button',name='下载').click()
  assert dl.value.path().read_bytes()==paper
  print('PASS 实际试卷字节、CSV成绩、缺考排除、无小题不推断',flush=True)
  tp=openpage(t,base);go(tp,'scores');tp.get_by_role('button',name='录入小题成绩',exact=True).click();d=tp.locator('dialog[open]').last
  expect(d.get_by_label('同学甲 本题成绩')).to_be_visible();expect(d.get_by_label('未参考同学 本题成绩')).to_have_count(0);expect(d.get_by_text('隔离学生')).to_have_count(0)
  label(d,'题号','1');label(d,'知识点','一元方程');label(d,'本题满分',10)
  label(d,'同学甲 本题成绩',4);label(d,'同学乙 本题成绩',10)
  with tp.expect_response(lambda r:r.url.endswith('/api/v45/intake/questions') and r.request.method=='POST') as rr:d.get_by_role('button',name='保存小题成绩').click()
  assert rr.value.ok,rr.value.text();expect(d).not_to_be_visible()
  data=scoped(t,base,exam);assert data['knowledgePoints'][0]['lossRate']==30 and data['knowledgePoints'][0]['weakStudents']==1,data
  res=request(t,base,'GET','/api/students/'+st[0]+'?examId='+exam);assert res['knowledgeMastery'][0]['masteryRate']==40
  request(t,base,'POST','/api/v45/intake/questions',{'examId':exam,'items':[{'uid':st[3],'subject':'数学','questionNo':'9','questionType':'选择题','knowledgePoint':'越权','score':1,'fullScore':10}]},expected=403)
  print('PASS 学科教师小题补录，后台实际计算30%失分、1名弱项、个人40%、跨班拒绝',flush=True)
  for title,approve in [('已审核方程练习',True),('未审核草稿不得显示',False)]:
   asm=post(t,base,'/api/teaching/assessments',{'class_name':'一班','subject':'数学','title':title,'scope':'一元方程','total_score':10,'items':[{'no':'1','type':'选择题','points':10,'stem':'解一元方程 x+1=3，x 等于？','options':['2','3'],'answer':'A','analysis':'x=2，故选A','source_kind':'教师原题'}]})['assessment']
   if approve:request(t,base,'PUT','/api/teaching/assessments/'+asm['assessment_id'],{'teacher_approved':True})
  go(tp,'students');tp.locator('button[data-v42-student]').filter(has_text='同学甲').click()
  expect(tp.get_by_text('数学 · 选择题 · 一元方程 · 4/10 分',exact=True)).to_be_visible()
  tp.get_by_role('button',name='在本地试卷中查找',exact=True).click()
  expect(tp.get_by_text('已审核方程练习 · 第 1 题',exact=False)).to_be_visible();expect(tp.get_by_text('未审核草稿不得显示',exact=False)).to_have_count(0)
  with tp.expect_response(lambda r:'/practices' in r.url and r.request.method=='POST') as rr:tp.get_by_role('button',name='加入学生练习记录',exact=True).click()
  assert rr.value.ok,rr.value.text();expect(tp.get_by_text('已审核方程练习 第 1 题',exact=True)).to_be_visible()
  print('PASS 本地教师已审核题目真实检索和学生练习入库，未审核题不出现',flush=True)
  post(a,base,'/api/v45/intake/save',{'title':'专项测试二','date':'2026-12-30','type':'月考','classes':['一班'],'subjects':[{'name':'数学','full':200}],'newStudents':[],'scores':[{'uid':st[0],'subject':'数学','status':'PRESENT','score':160},{'uid':st[1],'subject':'数学','status':'PRESENT','score':100}],'papers':[]})
  ex=request(a,base,'GET','/api/bootstrap')['exams'];e2=next(x['exam_id'] for x in ex if x['title']=='专项测试二')
  ex3=post(a,base,'/api/v45/intake/save',{'title':'不应被选择','date':'2026-12-28','type':'月考','classes':['二班'],'subjects':[{'name':'数学','full':100}],'newStudents':[],'scores':[{'uid':st[3],'subject':'数学','status':'PRESENT','score':99}],'papers':[]})['exam']['exam_id']
  multi=request(t,base,'GET','/api/analysis/multi?examIds='+Q(json.dumps([exam,e2]))+'&subject='+Q('数学')+'&className='+Q('一班'))
  assert multi['overall']['meanRate']==67.5 and multi['overall']['valid']==4,multi['overall']
  # Single examination chart: selecting a nonempty histogram bucket shows correct names.
  go(tp,'class-analysis');hist=tp.locator('#ca-hist .hist-col').filter(has=tp.locator('.hist-count',has_text=re.compile('^[1-9]人$')))
  expect(hist.first).to_be_visible();hist.first.click();drill=tp.locator('#ca-drill-box')
  expect(drill.get_by_role('button',name=re.compile('同学甲|同学乙'))).to_have_count(1)
  expect(drill.get_by_text('未参考同学',exact=False)).to_have_count(0)
  expect(drill.get_by_text('隔离学生',exact=False)).to_have_count(0)
  print('PASS 得分率柱形真实点击，名单仅含实际参考且授权学生',flush=True)
  # Multi/ export data tested using actual browser entry (all allowed selected exams).
  tp.reload();tp.locator('body.cl-authenticated').wait_for(state='visible');go(tp,'class-analysis')
  tp.get_by_role('button',name='多次考试综合分析',exact=True).click()
  tp.get_by_role('button',name=re.compile('选择考试（')).click();picker=tp.get_by_role('dialog',name='选择综合分析考试');picker.get_by_role('button',name='清空',exact=True).click();picker.get_by_label('专项测试一',exact=True).check();picker.get_by_label('专项测试二',exact=True).check();expect(picker.get_by_label('不应被选择',exact=True)).to_have_count(0);picker.get_by_role('button',name='应用并分析').click()
  expect(tp.locator('.v44-selected').get_by_text('专项测试一',exact=False)).to_be_visible()
  expect(tp.locator('#page-root').get_by_text('不应被选择',exact=False)).to_have_count(0)
  for fmt,part in [('Excel 工作簿','xl/workbook.xml'),('Word 报告','word/document.xml'),('CSV 数据',None),('图文报告',None)]:
   tp.get_by_role('button',name='导出成绩分析',exact=True).first.click();d=tp.locator('dialog[open]').last;d.get_by_role('button',name=re.compile(fmt)).click()
   with tp.expect_download() as dl:d.get_by_role('button',name='确认导出').click()
   path=dl.value.path()
   if part:
    with zipfile.ZipFile(path) as z:
     assert part in z.namelist() and z.testzip() is None
     raw=''.join(z.read(n).decode('utf8') for n in z.namelist() if n.endswith('.xml'))
   else:raw=path.read_text(encoding='utf8')
   assert '专项测试一' in raw and '专项测试二' in raw and '不应被选择' not in raw and '同学甲' not in raw and '隔离学生' not in raw,(fmt,raw[:1000])
  print('PASS 两次选定考试归一化67.5%，四种实际导出，默认无实名/越权考试',flush=True)
  saved.update({'student':st[0],'other':st[3],'exam2':e2})
  a.close();t.close();m.close();l.close();o.close()
 with server(tmp) as base:
  t=browser.new_context(extra_http_headers={'Origin':base});login(t,base,'grade_teacher')
  a=scoped(t,base,saved['exam']);assert a['knowledgePoints'][0]['lossRate']==30 and a['overview']['avgRate']==70
  print('PASS 重启后小题明细与正式成绩依旧真实持久化',flush=True)
 assert not errors,errors
 browser.close()
