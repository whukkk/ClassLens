"""Real XLSX same-name identity / leading-zero text ID persistence and backup export."""
from pathlib import Path
source=Path(__file__).with_name('audit004-grade-import.py').read_text(encoding='utf8')
exec(source.split('with tempfile.TemporaryDirectory(prefix=')[0])
with tempfile.TemporaryDirectory(prefix='classlens-xlsx-identity-') as t:
 tmp=Path(t);p,base=start(tmp);setup(base)
 try:
  with sync_playwright() as pw:
   browser=pw.chromium.launch(channel='chrome',headless=True,args=['--disable-gpu']);ctx=browser.new_context();pg=ctx.new_page();login(pg,base)
   fp=tmp/'identity.xlsx';mkxlsx(fp);w=openpyxl.load_workbook(fp);s=w.worksheets[1]
   for row,no,score in [(2,'00123',37),(3,'123',81)]:
    s.cell(row,1,no).number_format='@';s.cell(row,2,'虚构同名学生');s.cell(row,7,score)
   w.save(fp);pick(pg,fp)
   with pg.expect_response(lambda r:'/api/import/preview' in r.url and r.request.method=='POST',timeout=20000) as rr:sheet(pg)
   assert rr.value.ok,rr.value.text();pv=rr.value.json();assert {x['studentNo']:x['subjectCells']['数学']['score'] for x in pv['rows']}=={'00123':37,'123':81},pv
   with pg.expect_response(lambda r:'/api/import/commit' in r.url and r.request.method=='POST',timeout=20000) as rr:pg.get_by_role('button',name='确认入库',exact=True).click()
   assert rr.value.ok,rr.value.text();ctx.close();stop(p);p,base=start(tmp)
   ctx=browser.new_context();pg=ctx.new_page();login(pg,base)
   def get(path,params=None):
    r=ctx.request.get(base+path,params=params);assert r.ok,r.text();return r.json()
   roster=get('/api/students/roster',{'className':'验收一班'})['students'];ids={x['student_no']:x['student_uid'] for x in roster if x['real_name']=='虚构同名学生'};assert set(ids)=={'00123','123'} and len(set(ids.values()))==2,roster
   ex=next(e for e in get('/api/bootstrap')['exams'] if e['title']=='实际Excel-good')['exam_id'];scores=get('/api/v45/intake/context',{'examId':ex})['scores'];assert {x['uid']:x['score'] for x in scores if x['subject']=='数学'}=={ids['00123']:37,ids['123']:81},scores
   b=get('/api/data/backup');ps=b['pii']['students'];assert {ps[k]['student_no'] for k in ids.values()}=={'00123','123'}; assert len(b['analytics']['scores'])==2,b['analytics']['scores']
   print('PASS actual XLSX preview, distinct same-name IDs and scores, restart, authenticated backup export',flush=True);ctx.close();browser.close()
 finally:stop(p)
