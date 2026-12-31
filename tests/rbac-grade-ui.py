"""Role-specific actual browser grading workflow, isolated Node+SQLite."""
from pathlib import Path
import json, tempfile, time, subprocess, shutil, os, urllib.parse
from playwright.sync_api import sync_playwright, expect
root=Path(__file__).resolve().parents[1]
password='Qa-strong-Role-178!'
with tempfile.TemporaryDirectory(prefix='classlens-rbac-ui-') as temp:
    tmp=Path(temp); ready=tmp/'ready.json'; log=tmp/'server.log'
    with log.open('w',encoding='utf-8') as logs:
      proc=subprocess.Popen([shutil.which('node'),str(root/'server/server.cjs'),'--data-dir',str(tmp/'data'),'--port','0','--ready-file',str(ready)],stdout=logs,stderr=logs,stdin=subprocess.PIPE,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
      try:
        for i in range(100):
          if proc.poll() is not None:raise RuntimeError(log.read_text(encoding='utf-8'))
          if ready.exists():break
          time.sleep(.15)
        base=json.loads(ready.read_text(encoding='utf-8'))['url']
        with sync_playwright() as pw:
          browser=pw.chromium.launch(channel='chrome',headless=True)
          def context():
            return browser.new_context(extra_http_headers={'Origin':base})
          admin=context(); teacher=context(); manager=context(); leader=context(); other=context()
          def req(ctx,method,path,body=None,expected=None):
            r=ctx.request.fetch(base+path,method=method,data=body,headers={'Origin':base})
            if expected is not None:assert r.status==expected,(method,path,r.status,r.text())
            else:assert r.ok,(method,path,r.status,r.text())
            return r.json()
          def post(ctx,path,body):return req(ctx,'POST',path,body)
          def login(ctx,u):return post(ctx,'/api/auth/login',{'username':u,'password':password})
          post(admin,'/api/auth/setup',{'username':'rbac_admin','password':password,'confirmPassword':password,'displayName':'验收校方','organization':'验收学校','gradeName':'初一','classNames':['一班','二班']})
          def make(ctx,name,role,classes,subs):
            post(ctx,'/api/auth/users',{'username':name,'password':password,'confirmPassword':password,'displayName':name,'role_code':role,'allowed_grades':['初一'],'allowed_classes':classes,'allowed_subjects':subs})
          make(admin,'rbac_lead','grade_lead',[],[]);login(leader,'rbac_lead')
          make(leader,'rbac_manager','homeroom_teacher',['一班'],[]);login(manager,'rbac_manager')
          make(leader,'rbac_other','homeroom_teacher',['二班'],[]);login(other,'rbac_other')
          make(manager,'rbac_teacher','subject_teacher',['一班'],['数学']);login(teacher,'rbac_teacher')
          st=post(admin,'/api/students/roster',{'name':'验收生甲','no':'A001','className':'一班'})['student']['student_uid']
          st2=post(admin,'/api/students/roster',{'name':'禁止显示乙','no':'B001','className':'二班'})['student']['student_uid']
          res=post(admin,'/api/v45/intake/save',{'title':'实际权限验收考试','date':'2026-12-29','type':'期中','classes':['一班','二班'],'subjects':[{'name':'数学','full':100},{'name':'英语','full':100}],'newStudents':[],'scores':[{'uid':st,'subject':'数学','status':'PRESENT','score':78},{'uid':st,'subject':'英语','status':'PRESENT','score':91},{'uid':st2,'subject':'数学','status':'PRESENT','score':95}],'papers':[]})
          exam=res['exam']['exam_id']; errors=[]
          def page_for(ctx):
            p=ctx.new_page();p.set_default_timeout(8000);p.on('dialog',lambda d:d.accept());p.on('pageerror',lambda e:errors.append(str(e)));p.goto(base,wait_until='domcontentloaded')
            try:p.locator("body.cl-authenticated").wait_for(state='visible');p.locator('#page-root').wait_for()
            except Exception:
              print('AUTH DIAGNOSTIC',ctx.request.get(base+'/api/auth/status').status,ctx.request.get(base+'/api/auth/status').json(),p.locator('body').inner_text()[:1600],errors,flush=True);raise
            return p
          t=page_for(teacher); m=page_for(manager); l=page_for(leader); o=page_for(other)
          def go(p,view):p.locator('#nav-list [data-view="'+view+'"]').click();expect(p.locator('#page-root')).not_to_have_attribute('aria-busy','true')
          def get_score(ctx):return req(ctx,'GET','/api/students?examId='+exam+'&className='+urllib.parse.quote('一班'))['students'][0]['subjects']['数学']['score']
          expect(t.locator('#nav-list [data-view="class-affairs"]')).not_to_be_visible();expect(t.locator('#nav-list [data-view="communications"]')).not_to_be_visible()
          go(t,'scores'); expect(t.get_by_text('验收生甲',exact=True)).to_be_visible();expect(t.get_by_text('禁止显示乙',exact=True)).not_to_be_visible()
          expect(t.locator('#page-root button').filter(has_text='91')).not_to_be_visible()
          def submit():
            go(t,'scores')
            t.get_by_role('button',name='78',exact=True).click();d=t.locator('dialog[open]').last
            expect(d.get_by_text('申请成绩修正',exact=True)).to_be_visible()
            d.locator('input[type=number]').fill('83');d.locator('textarea').fill('核对原始评分记录')
            d.locator('input[type=file]').set_input_files({'name':'验收证明.txt','mimeType':'text/plain','buffer':b'fictional score evidence 78 to 83'})
            with t.expect_response(lambda r:r.url.endswith('/api/v4/corrections') and r.request.method=='POST') as rr:d.get_by_role('button',name='提交审核').click()
            assert rr.value.ok,rr.value.text()
            expect(d).not_to_be_visible()
            assert get_score(teacher)==78
          submit();print('PASS 学科教师只显示授权成绩并提交真实修改申请')
          go(o,'score-approvals');expect(o.locator('#page-root').get_by_text('验收生甲',exact=False)).not_to_be_visible()
          go(l,'score-approvals');expect(l.get_by_text('验收生甲 · 数学')).to_be_visible();expect(l.get_by_role('button',name='批准修正')).not_to_be_visible()
          go(m,'score-approvals')
          def review(action,opinion):
            ticket=m.locator('.v41-ticket').filter(has_text='待审核').first
            ticket.get_by_role('button',name=action,exact=True).click()
            d=m.locator('dialog[open]').last;d.locator('textarea').fill(opinion)
            with m.expect_response(lambda r:'/api/v4/corrections/' in r.url and r.request.method=='POST') as rr:d.get_by_role('button',name='保存',exact=True).click()
            assert rr.value.ok,rr.value.text()
            expect(d).not_to_be_visible()
          review('驳回','需要补充证明');assert get_score(manager)==78; print('PASS 二班无权审批，组长仅监督，驳回保持78')
          submit();go(m,'scores');go(m,'score-approvals');review('批准修正','证据已核实');assert get_score(manager)==83;print('PASS 班级管理员审批生效 83')
          go(l,'scores');l.get_by_role('button',name='83',exact=True).click();d=l.locator('dialog[open]').last
          expect(d.get_by_text('直接修改正式成绩',exact=True)).to_be_visible();d.locator('input[type=number]').fill('85');d.locator('textarea').fill('组长直接核对调整')
          with l.expect_response(lambda r:r.url.endswith('/api/scores') and r.request.method=='PUT') as rr:d.get_by_role('button',name='确认改分').click()
          assert rr.value.ok,rr.value.text();assert get_score(manager)==85
          go(l,'score-approvals');expect(l.get_by_text('正式成绩变更记录',exact=True)).to_be_visible()
          expect(l.get_by_text('组长直接核对调整',exact=False)).to_be_visible()
          go(l,'rbac');expect(l.get_by_role('heading',name='业务操作日志',exact=True)).to_be_visible()
          expect(l.get_by_text('原成绩 83 → 新成绩 85',exact=False)).to_be_visible()
          go(t,'rbac');expect(t.get_by_role('heading',name='业务操作日志',exact=True)).to_be_visible()
          expect(t.get_by_text('原成绩 83 → 新成绩 85',exact=False)).not_to_be_visible()
          assert not errors,errors
          print('PASS 组长直接改分 85，实际审批历史与范围业务日志展示，教师仅本人日志，浏览器无 JS 异常')
          browser.close()
      finally:
        if proc.stdin:proc.stdin.close()
        try:proc.wait(timeout=5)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait()
