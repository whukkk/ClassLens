"""ClassLens 0.0.5 frontend regressions: real Edge HTML, user actions and Node/SQLite.
Only synthetic fixtures in an isolated temp data directory; no external model calls."""
from pathlib import Path
import base64, json, re, shutil, subprocess, sys, tempfile, time, urllib.request, zipfile
from datetime import date
from contextlib import contextmanager
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
USER_PASSWORD='Audit005-QA!2026'
CL1,CL2,GRADE='虚构甲班','虚构乙班','虚构年级'
PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')
PDF=b'%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'
@contextmanager
def server(tmp):
    ready=tmp/'ready.json'
    with (tmp/'server.log').open('w',encoding='utf-8') as log:
        p=subprocess.Popen([shutil.which('node'),str(ROOT/'server/server.cjs'),'--data-dir',str(tmp/'data'),'--port','0','--ready-file',str(ready)],cwd=ROOT,stdin=subprocess.PIPE,stdout=log,stderr=log)
        try:
            for _ in range(180):
                if p.poll() is not None:raise RuntimeError('server exit '+(tmp/'server.log').read_text(encoding='utf8',errors='replace')[-2000:])
                try:
                    base=json.loads(ready.read_text(encoding='utf8'))['url']
                    with urllib.request.urlopen(base+'/api/health',timeout=1) as r:
                        if r.status==200:break
                except Exception:time.sleep(.1)
            else:raise RuntimeError('server not ready')
            yield base
        finally:
            if p.poll() is None:
                try:p.stdin.write(b'shutdown\n');p.stdin.flush();p.wait(timeout=8)
                except Exception:p.terminate();p.wait(timeout=8)

def request(ctx,base,method,path,data=None):
    r=ctx.request.fetch(base+path,method=method,data=data)
    assert r.ok, (r.status,path,r.text())
    return r.json()

def newuser(base,owner,target,username,role,classes,subjects):
    request(owner,base,'POST','/api/auth/users',{'username':username,'password':USER_PASSWORD,'confirmPassword':USER_PASSWORD,'displayName':username,'role_code':role,'allowed_grades':[GRADE],'allowed_classes':classes,'allowed_subjects':subjects})
    request(target,base,'POST','/api/auth/login',{'username':username,'password':USER_PASSWORD})

def set_view(pg, view):
    pg.evaluate('(view)=>window.app.navigate(view)',view)
    pg.locator('#page-root').wait_for()

def fixture_xlsx(path,duplicate=False):
    # A missing r attribute after an explicit gap should continue at the next column.
    head='<c t="inlineStr"><is><t>学号</t></is></c><c t="inlineStr"><is><t>姓名</t></is></c><c t="inlineStr"><is><t>班级</t></is></c><c t="inlineStr"><is><t>数学</t></is></c>'
    data='<c t="inlineStr"><is><t>00123</t></is></c><c t="inlineStr"><is><t>虚构甲</t></is></c><c r="C2" t="inlineStr"><is><t>'+CL1+'</t></is></c><c'+(' r="C2"' if duplicate else '')+'><v>95</v></c>'
    with zipfile.ZipFile(path,'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
        z.writestr('xl/workbook.xml','<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="成绩" sheetId="1" r:id="rId1"/></sheets></workbook>')
        z.writestr('xl/_rels/workbook.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="./worksheets/sheet1.xml"/></Relationships>')
        z.writestr('xl/worksheets/sheet1.xml','<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">'+head+'</row><row r="2">'+data+'</row></sheetData></worksheet>')

def proof_bytes(name,data,mime):
    return {'name':name,'data':'data:'+mime+';base64,'+base64.b64encode(data).decode('ascii')}

def download_assert(pg,button,expected,filename):
    # Verify actual browser download event + exact bytes, not merely a mocked anchor.
    with pg.expect_download(timeout=10000) as event:
        button.click()
    d=event.value
    assert d.url.startswith('blob:'),d.url
    assert d.suggested_filename==filename,d.suggested_filename
    assert Path(d.path()).read_bytes()==expected,d.url

def attach(pg,error_list):
    pg.set_default_timeout(10000)
    pg.on('pageerror',lambda e:error_list.append(str(e)))

def main():
    with tempfile.TemporaryDirectory(prefix='classlens-audit005-front-') as raw,server(Path(raw)) as base,sync_playwright() as pw:
        tmp=Path(raw);browser=pw.chromium.launch(channel='msedge',headless=True,args=['--disable-gpu'])
        ctx=lambda:browser.new_context(viewport={'width':1440,'height':900},accept_downloads=True,extra_http_headers={'Origin':base})
        admin,lead,manager,teacher=[ctx() for _ in range(4)]
        request(admin,base,'POST','/api/auth/setup',{'username':'audit005school','password':USER_PASSWORD,'confirmPassword':USER_PASSWORD,'displayName':'虚构校方','organization':'虚构学校','gradeName':GRADE,'classNames':[CL1,CL2]})
        request(admin,base,'POST','/api/auth/login',{'username':'audit005school','password':USER_PASSWORD})
        newuser(base,admin,lead,'audit005lead','grade_lead',[],[])
        newuser(base,lead,manager,'audit005manager','homeroom_teacher',[CL1],[])
        newuser(base,manager,teacher,'audit005teacher','subject_teacher',[CL1],['数学'])
        uid=request(admin,base,'POST','/api/students/roster',{'name':'虚构甲','no':'00123','className':CL1})['student']['student_uid']
        uid2=request(admin,base,'POST','/api/students/roster',{'name':'虚构乙','no':'123','className':CL2})['student']['student_uid']
        # Separate contexts and separate runs are kept isolated from the user's profiles.
        errors=[]
        p=admin.new_page();attach(p,errors);p.goto(base)
        try:p.locator('body.cl-authenticated').wait_for()
        except Exception:
            print('browser errors=',errors,'body=',p.locator('body').inner_text()[:1000],flush=True);raise
        set_view(p,'scores')
        inp=p.locator('#score-file-input');expect(inp).to_be_attached()
        csv=tmp/'gb18030.csv';csv.write_bytes(('学号,姓名,班级,数学\r\n00123,虚构甲,'+CL1+',88\r\n').encode('gb18030'))
        def preview(path):
            with p.expect_response(lambda r:'/api/import/preview' in r.url and r.request.method=='POST',timeout=12000) as event:
                inp.set_input_files(path)
            r=event.value;assert r.ok,r.text();v=r.json()
            expect(p.locator('#import-preview-container')).to_contain_text('虚构甲')
            assert v['rows'][0]['realName']=='虚构甲',v['rows'][0]
            return v
        pv=preview(csv);assert pv['rows'][0]['subjectCells']['数学']['score']==88
        assert inp.input_value()==''
        p.evaluate('()=>window.app.cancelImport()')
        expect(p.locator('#import-preview-container')).to_be_empty()
        pv=preview(csv);assert pv['rows'][0]['subjectCells']['数学']['score']==88
        p.evaluate('()=>window.app.cancelImport()')
        print('PASS R5-02 / R5-05: actual GB18030 CSV preview and same-path reselection, zeroed input',flush=True)
        xlsx=tmp/'coordinates.xlsx';fixture_xlsx(xlsx)
        pv=preview(xlsx);assert pv['rows'][0]['subjectCells']['数学']['score']==95,pv['rows'][0]
        p.evaluate('()=>window.app.cancelImport()')
        malformed=tmp/'duplicate.xlsx';fixture_xlsx(malformed,True)
        inp.set_input_files(malformed)
        expect(p.locator('#toast')).to_contain_text('重复或倒序')
        expect(p.locator('#import-preview-container')).to_be_empty()
        print('PASS R5-04: actual XLSX ./ relationship and omitted/mixed cell coordinates, duplicate coordinate rejects',flush=True)
        set_view(p,'settings');backup=p.locator('input[type=file][accept=".json"]');expect(backup).to_be_attached()
        sample=tmp/'backup.json';sample.write_text('{}',encoding='utf8')
        dialogs=[]
        def dismiss(d):
            dialogs.append(d.message);d.dismiss()
        p.on('dialog',dismiss)
        backup.set_input_files(sample)
        assert backup.input_value()==''
        backup.set_input_files(sample)
        assert backup.input_value()=='' and len(dialogs)==2,dialogs
        p.remove_listener('dialog',dismiss)
        print('PASS R5-05: backup restore can cancel and reselect identical path twice',flush=True)
        # Seed real exam and real authenticated correction; verify both downloads carry exact bytes.
        ex=request(admin,base,'POST','/api/v45/intake/save',{'title':'虚构证明考试','date':'2026-12-31','classes':[CL1],'subjects':[{'name':'数学','full':100}],'scores':[{'uid':uid,'subject':'数学','status':'PRESENT','score':80}]})['exam']['exam_id']
        request(teacher,base,'POST','/api/v4/corrections',{'examId':ex,'studentUid':uid,'subject':'数学','status':'PRESENT','score':85,'reason':'虚构证明核对','proof':proof_bytes('fake-answer.png',PNG,'image/png')})
        q=manager.new_page();attach(q,errors);q.goto(base);q.locator('body.cl-authenticated').wait_for()
        set_view(q,'score-approvals');expect(q.get_by_text('虚构证明核对',exact=False)).to_be_visible()
        download_assert(q,q.get_by_role('button',name='查看证明').first,PNG,'fake-answer.png')
        today=date.today().isoformat()
        request(manager,base,'POST','/api/leaves',{'student_uid':uid,'class_name':CL1,'leave_type':'事假','start_date':today,'end_date':today,'note':'虚构请假凭证','proof':proof_bytes('fake-leave.pdf',PDF,'application/pdf')})
        q.evaluate("()=>window.app.navigate('class-affairs',{subTab:'leaves'})")
        expect(q.get_by_text('虚构请假凭证',exact=False)).to_be_visible()
        download_assert(q,q.get_by_role('button',name='查看证明').first,PDF,'fake-leave.pdf')
        print('PASS R5-01: two real approval and leave proof downloads, local blob URLs with exact PNG/PDF bytes',flush=True)
        # Scope-integrated multi-class workflow deferred until the shared backend is ready.
        if '--without-joint' not in sys.argv:
            t=lead.new_page();attach(t,errors);t.goto(base);t.locator('body.cl-authenticated').wait_for()
            set_view(t,'scores');t.evaluate('()=>window.app.v45OpenWizard()')
            d=t.locator('dialog.v45-wizard');expect(d).to_be_visible()
            d.locator('input[type=text]').first.fill('虚构联考附卷')
            d.locator('.v45-choice-grid input[type=checkbox]').evaluate_all('(xs)=>xs.forEach(cb=>{if(!cb.checked){cb.checked=true;cb.dispatchEvent(new Event("change",{bubbles:true}))}})')
            d.locator('.v45-wizard-foot .btn-primary').click()
            expect(d).to_contain_text('上传本次试卷')
            f=tmp/'joint.pdf';f.write_bytes(PDF)
            d.get_by_role('button',name='选择试卷文件').click()
            select=t.locator('dialog').last;select.locator('input[type=file]').set_input_files(f);select.locator('.btn-primary').click()
            expect(d).to_contain_text('joint.pdf')
            d.locator('.v45-wizard-foot .btn-primary').click()
            expect(d).to_contain_text('录入成绩')
            d.locator('.v45-wizard-foot .btn-primary').click()
            expect(d).to_contain_text('核对后保存')
            with t.expect_response(lambda r:r.url.endswith('/api/v45/intake/save') and r.request.method=='POST',timeout=12000) as e:
                d.locator('.v45-wizard-foot .btn-primary').click()
            rr=e.value;assert rr.ok,rr.text()
            ex2=rr.json();assert ex2['paperCount']==1
            paper=request(lead,base,'GET','/api/v45/papers?examId='+ex2['exam']['exam_id']+'&className=ALL')['papers'][0]
            assert set(paper['classes'])=={CL1,CL2},paper
            resp=lead.request.get(base+'/api/files/'+paper['id']);assert resp.ok and resp.body()==PDF
            expect(d).to_have_count(0)
            print('PASS R4-01 / R5-03: grade lead actual multi-class exam wizard attached PDF, exact authorized scopes and bytes',flush=True)
        assert not errors,errors
        intro=(ROOT/'packaging'/'Windows-运行说明.txt').read_text(encoding='utf-8-sig')
        assert '桌面像素采样' not in intro and '从 5.1.0' not in intro and '为兼容旧版' in intro
        print('PASS R5-08: customer instructions exclude audit terms and explain compatibility names',flush=True)
        browser.close()

if __name__=='__main__':main()
