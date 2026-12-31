"""Actual scoped trend regression: missing exam not plotted as zero; unrelated class absent."""
from pathlib import Path
import tempfile, json, urllib.parse
from playwright.sync_api import sync_playwright,expect
source=Path(__file__).with_name('audit-e2e.py').read_text(encoding='utf8')
ns={'__file__':str(Path(__file__))};exec(source[:source.index('def first_setup():')],ns);server=ns['server']
with tempfile.TemporaryDirectory(prefix='cl004-trend-') as t,server(t) as base,sync_playwright() as pw:
 b=pw.chromium.launch(channel='chrome',headless=True);ctx=b.new_context(extra_http_headers={'Origin':base})
 def post(path,body):
  r=ctx.request.post(base+path,data=body);assert r.ok,r.text();return r.json()
 post('/api/auth/setup',{'username':'trendroot','password':'Trend-Test-924!','confirmPassword':'Trend-Test-924!','displayName':'趋势校方','organization':'测试学校','gradeName':'高一','classNames':['甲班','乙班']})
 u=post('/api/students/roster',{'name':'甲生','no':'A1','className':'甲班'})['student']['student_uid'];v=post('/api/students/roster',{'name':'乙生','no':'B1','className':'乙班'})['student']['student_uid']
 def ex(title,date,cls,uid,score,status):
  return post('/api/v45/intake/save',{'title':title,'date':date,'type':'月考','classes':[cls],'subjects':[{'name':'数学','full':100}],'newStudents':[],'scores':[{'uid':uid,'subject':'数学','status':status,'score':score}],'papers':[]})['exam']['exam_id']
 a=ex('首考甲','2026-12-01','甲班',u,80,'PRESENT');gap=ex('缺考甲','2026-12-02','甲班',u,None,'ABSENT');other=ex('无关乙','2026-12-02','乙班',v,99,'PRESENT');last=ex('末考甲','2026-12-03','甲班',u,90,'PRESENT')
 p=ctx.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto(base);p.locator('body.cl-authenticated').wait_for()
 p.get_by_role('combobox',name='切换当前授权班级上下文').select_option('甲班');p.locator('#nav-list [data-view=class-analysis]').click()
 expect(p.get_by_role('button',name='单次考试分析')).to_be_visible()
 chart=p.locator('.v46-line-card').first;expect(chart).to_be_visible()
 expect(chart.locator('.v46-data-dot')).to_have_count(2)
 expect(chart.locator('.v46-data-line')).to_have_count(0)
 expect(chart.get_by_text('暂无',exact=True)).to_be_visible()
 expect(chart.get_by_text('无关乙',exact=False)).to_have_count(0)
 print('PASS current class trend: 80, gap, 90; exactly two dots, no connecting path, no other class',flush=True)
 assert not errors,errors
 b.close()
