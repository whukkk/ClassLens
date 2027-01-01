"""Real browser file-selection, OOXML client parse, HTTP preview & commit, SQLite restart. Synthetic data only."""
from pathlib import Path
import tempfile, subprocess, shutil, os, time, json, urllib.request, datetime, re
from playwright.sync_api import sync_playwright, expect
import openpyxl
ROOT=Path(__file__).resolve().parents[1]; NODE=shutil.which('node'); PW='RealExcel-QA!93475'; results=[]
def step(name,fn):
    try: detail=fn(); results.append((name,'PASS',str(detail or '')));print('PASS',name,detail or '',flush=True)
    except Exception as e:results.append((name,'FAIL',str(e)[:1500]));print('FAIL',name,str(e)[:1500],flush=True)
def start(tmp):
    ready=tmp/'ready.json';ready.unlink(missing_ok=True);log=open(tmp/'server.log','ab');p=subprocess.Popen([NODE,str(ROOT/'server/server.cjs'),'--data-dir',str(tmp/'data'),'--port','0','--ready-file',str(ready)],stdout=log,stderr=log,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0));log.close()
    for _ in range(250):
        if p.poll() is not None:raise RuntimeError((tmp/'server.log').read_text(encoding='utf8',errors='replace')[-1000:])
        if ready.exists():
            try:
                base=json.loads(ready.read_text(encoding='utf8'))['url'];urllib.request.urlopen(base+'/api/health',timeout=1).read();return p,base
            except Exception:pass
        time.sleep(.1)
    raise RuntimeError('server launch timeout')
def stop(p):
    if p.poll() is None:p.terminate();p.wait(timeout=12)
def mkxlsx(path,mode='good'):
    w=openpyxl.Workbook();s=w.active;s.title='另一工作表';s.append(['A','B']);s.append(['not score data','skip']);s=w.create_sheet('真实成绩');s.append(['学号','姓名','年级','班级','考试名称','考试日期','数学(100)','教师备注']);d=datetime.datetime(2027,1,16) if mode=='date' else '2027-01-15';score='=2+3' if mode=='formula' else 86;s.append(['XLSX101','虚构Excel甲','验收年级','验收一班','实际Excel-'+mode,d,score,'教师独立核对']);s.append(['XLSX102','虚构Excel乙','验收年级','验收一班','实际Excel-'+mode,d,0,'零分需保留']);w.save(path)
    if mode=='good':assert openpyxl.load_workbook(path,data_only=True)['真实成绩']['G2'].value==86
def setup(base):
    h={'Origin':base,'Content-Type':'application/json'};body={'username':'excelqa','password':PW,'confirmPassword':PW,'displayName':'虚构校方','organization':'虚构学校','gradeName':'验收年级','classNames':['验收一班','验收二班']};r=urllib.request.urlopen(urllib.request.Request(base+'/api/auth/setup',data=json.dumps(body).encode(),headers=h));assert r.status==200
def login(p,base):
    p.goto(base);p.locator('form [name=username]').fill('excelqa');p.locator('form [name=password]').fill(PW);p.get_by_role('button',name='登录',exact=True).click();p.locator('#page-root').wait_for();expect(p.locator('body')).to_have_class(re.compile('cl-authenticated'));p.locator('#nav-list [data-view=scores]').click();p.locator('#import-dropzone').wait_for()
def pick(p,path):
    p.locator('#import-dropzone').click();d=p.get_by_role('dialog',name='上传成绩表');d.wait_for();d.locator('input[type=file]').set_input_files(path);d.get_by_role('button',name='解析并预览').click()
def sheet(p):
    d=p.get_by_role('dialog',name='选择成绩工作表');d.wait_for();d.locator('select').select_option('1');d.get_by_role('button',name='读取选中工作表').click()
with tempfile.TemporaryDirectory(prefix='classlens-xlsx-qa-') as t:
  tmp=Path(t);p,base=start(tmp);setup(base)
  try:
    with sync_playwright() as pw:
      browser=pw.chromium.launch(channel='chrome',headless=True,args=['--disable-gpu']);ctx=browser.new_context(viewport={'width':1440,'height':900});pg=ctx.new_page();pg.on('dialog',lambda d:d.accept());errors=[];pg.on('pageerror',lambda e:errors.append(str(e)));login(pg,base)
      # Workbook with two actual worksheets; must select real sheet; server should see CSV of chosen sheet, not fake prefilled data.
      fp=tmp/'valid.xlsx';mkxlsx(fp)
      def workbook():
        pick(pg,fp)
        with pg.expect_response(lambda r:'/api/import/preview' in r.url and r.request.method=='POST', timeout=20000) as res:sheet(pg)
        rr=res.value;assert rr.status==200,rr.text();pv=rr.json();assert len(pv['rows'])==2,pv;assert pv['rows'][0]['realName']=='虚构Excel甲';assert pv['rows'][0]['subjectCells']['数学']['score']==86;assert pv['rows'][1]['subjectCells']['数学']['score']==0;expect(pg.locator('#import-preview-container')).to_contain_text('虚构Excel甲');return 'actual worksheet choices, original OOXML parsed, true preview response includes 86 & 0'
      step('actual XLSX choose sheet and endpoint preview',workbook)
      def stale():
        invalid=tmp/'invalid.xlsx';mkxlsx(invalid,'formula')
        pick(pg,invalid);sheet(pg);expect(pg.locator('body')).to_contain_text('公式',timeout=10000)
        expect(pg.get_by_role('button',name='确认入库',exact=True)).to_have_count(0)
        assert not pg.locator('#import-preview-container').inner_text().strip()
        return 'invalid file cannot leave previous preview available'
      step('failed replacement invalidates old import draft',stale)
      fp=tmp/'valid.xlsx';workbook()
      def cancelled_sheet():
        pick(pg,fp);d=pg.get_by_role('dialog',name='选择成绩工作表');d.get_by_role('button',name='取消',exact=True).click()
        expect(pg.get_by_role('button',name='确认入库',exact=True)).to_have_count(0)
        return 'cancelled worksheet selection cannot submit old file'
      step('cancelled replacement invalidates old import draft',cancelled_sheet)
      workbook()
      def commit():
        with pg.expect_response(lambda r:'/api/import/commit' in r.url and r.request.method=='POST',timeout=20000) as res:pg.get_by_role('button',name='确认入库',exact=True).click()
        rr=res.value;assert rr.status==200,rr.text();return rr.json()
      step('actual confirm commit service writes database',commit)
      pg.locator('#nav-list [data-view=scores]').click();pg.locator('#import-dropzone').wait_for()
      fp=tmp/'formula.xlsx';mkxlsx(fp,'formula')
      def formula():
        calls=[];pg.on('request',lambda r:calls.append(r.url) if '/api/import/preview' in r.url else None);pick(pg,fp);sheet(pg);expect(pg.locator('body')).to_contain_text('公式',timeout=10000);assert not calls,'invalid formula reached server';return 'formula not evaluated; friendly reject'
      step('formula workbook rejected without pretending imported',formula)
      fp=tmp/'date.xlsx';mkxlsx(fp,'date')
      def dateworkbook():
        pick(pg,fp)
        with pg.expect_response(lambda r:'/api/import/preview' in r.url and r.request.method=='POST',timeout=20000) as res:sheet(pg)
        rr=res.value;assert rr.status==200,rr.text();pv=rr.json();assert pv['rows'][0]['examDate']=='2027-01-16',f'real Excel date became {pv["rows"][0]["examDate"]!r} instead of ISO date';return 'true Excel date cell serialized correctly'
      step('Excel numeric date format roundtrip',dateworkbook)
      def epoch1904():
        fp=tmp/'1904.xlsx';mkxlsx(fp,'date');w=openpyxl.load_workbook(fp);w.epoch=openpyxl.utils.datetime.CALENDAR_MAC_1904;ws=w.worksheets[1];ws['F2']=datetime.datetime(1904,1,1);ws['F2'].number_format='yyyy"年"mm"月"dd"日"';ws['G2']=86;ws['G3']=0;w.save(fp)
        pick(pg,fp)
        with pg.expect_response(lambda r:'/api/import/preview' in r.url and r.request.method=='POST',timeout=20000) as res:sheet(pg)
        rr=res.value;assert rr.ok,rr.text();rows=rr.json()['rows'];assert rows[0]['examDate']=='1904-01-01' and rows[1]['examDate']=='2027-01-16',rows;assert rows[0]['subjectCells']['数学']['score']==86 and rows[1]['subjectCells']['数学']['score']==0
        return '1904 epoch serial zero, custom date style, ordinary scores unchanged'
      step('Excel 1904 date epoch and numeric score zero',epoch1904)
      def fictitious():
        fp=tmp/'fake-date.xlsx';mkxlsx(fp,'date');w=openpyxl.load_workbook(fp);w.worksheets[1]['F2']=60;w.worksheets[1]['F2'].number_format='yyyy-mm-dd';w.save(fp)
        pick(pg,fp);sheet(pg);expect(pg.locator('body')).to_contain_text('无效的 Excel 日期')
        expect(pg.get_by_role('button',name='确认入库',exact=True)).to_have_count(0)
        return 'fictitious 1900 February 29 rejected; previous draft invalidated'
      step('Excel fictitious serial day 60 rejected',fictitious)
      assert not errors,errors
      ctx.close();stop(p);p,base=start(tmp);ctx=browser.new_context();pg=ctx.new_page();login(pg,base)
      def persisted():
        x=ctx.request.get(base+'/api/bootstrap').json();e=next(e for e in x['exams'] if e['title']=='实际Excel-good');r=ctx.request.get(base+'/api/analysis/class',params={'examId':e['exam_id'],'className':'验收一班','subject':'数学'}).json();assert r['overview']['avgRate']==43,r;return 'after restart actual scores 86+0 average43'
      step('Excel committed scores survive actual server restart',persisted);ctx.close();browser.close()
  finally:stop(p)
print('XLSX_RESULT',json.dumps({'pass':sum(x[1]=='PASS' for x in results),'fail':sum(x[1]=='FAIL' for x in results),'results':results},ensure_ascii=False),flush=True)
raise SystemExit(1 if any(x[1]=='FAIL' for x in results) else 0)
