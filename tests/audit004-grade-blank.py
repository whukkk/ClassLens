"""Blank spreadsheet cells are not absences; user may clear a draft mark without fabricating absence."""
from pathlib import Path
import tempfile, json, urllib.parse
from playwright.sync_api import sync_playwright,expect
source=Path(__file__).with_name('audit-e2e.py').read_text(encoding='utf8');ns={'__file__':str(Path(__file__))};exec(source[:source.index('def first_setup():')],ns);server=ns['server']
with tempfile.TemporaryDirectory(prefix='cl004-blank-') as t,server(t) as base,sync_playwright() as pw:
 b=pw.chromium.launch(channel='chrome',headless=True);ctx=b.new_context(extra_http_headers={'Origin':base})
 r=ctx.request.post(base+'/api/auth/setup',data={'username':'blankroot','password':'Blank-Test-924!','confirmPassword':'Blank-Test-924!','displayName':'空值校方','organization':'测试学校','gradeName':'高一','classNames':['甲班']});assert r.ok,r.text()
 p=ctx.new_page();errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.goto(base);p.locator('body.cl-authenticated').wait_for();p.locator('#nav-list [data-view=scores]').click()
 p.locator('#import-dropzone').click();d=p.get_by_role('dialog',name='上传成绩表')
 csv='学号,姓名,年级,班级,考试名称,考试日期,数学(100)\nB1,空白生,高一,甲班,空值验收,2026-12-31,\nB2,缺考生,高一,甲班,空值验收,2026-12-31,缺考\nB3,零分生,高一,甲班,空值验收,2026-12-31,0\nB4,清空生,高一,甲班,空值验收,2026-12-31,88'
 d.locator('input[type=file]').set_input_files({'name':'空值成绩.csv','mimeType':'text/csv','buffer':csv.encode('utf8')})
 with p.expect_response(lambda r:r.url.endswith('/api/import/preview')) as rr:d.get_by_role('button',name='解析并预览').click()
 assert rr.value.ok,rr.value.text();pv=rr.value.json();rows=pv['rows']
 assert rows[0]['subjectCells']['数学']['status']=='UNRECORDED',rows[0]
 assert rows[1]['subjectCells']['数学']['status']=='ABSENT'
 assert rows[2]['subjectCells']['数学']['score']==0
 row=p.locator('#import-preview-container tr').filter(has_text='清空生');row.locator('input[type=text],input.tabular').fill('');row.locator('input.tabular').press('Tab')
 with p.expect_response(lambda r:r.url.endswith('/api/import/commit')) as rr:p.get_by_role('button',name='确认入库',exact=True).click()
 assert rr.value.ok,rr.value.text();res=rr.value.json();assert res['totalScoreRecords']==2,res
 exam=res['importedExams'][0]['exam_id'];a=ctx.request.get(base+'/api/analysis/class',params={'examId':exam,'className':'甲班','subject':'数学'}).json()
 assert a['overview']['presentCount']==1 and a['overview']['absentCount']==1 and a['overview']['avgRate']==0,a['overview']
 print('PASS two unrecorded cells not saved; one explicit absent, one real zero; correct analytics',flush=True);assert not errors,errors;b.close()
