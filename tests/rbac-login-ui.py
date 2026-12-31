"""Actual login/registration/approval browser flow on an isolated local database.
No real customer data, no customer login, no external API requests."""
from pathlib import Path
import json, os, shutil, subprocess, tempfile, time
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
PW="Saffron orbit meadow 83!"
auth_art=Path(os.environ.get("CLASSLENS_QA_OUTPUT",str(ROOT/"docs")));auth_art.mkdir(parents=True,exist_ok=True)
def go(page,base):
    page.goto(base,wait_until="domcontentloaded")
    page.locator("#cl-auth-form").wait_for()
def fill(form,fields):
    for k,v in fields.items():form.locator(f'[name="{k}"]').fill(v)
def signin(page,username,password=PW):
    f=page.locator("#cl-auth-form")
    fill(f,{"username":username,"password":password})
    f.get_by_role("button",name="登录",exact=True).click()
def auth(page):
    page.locator("body.cl-authenticated").wait_for(timeout=15000)
    page.locator("#page-root").wait_for()
def nav(page,view):
    page.locator(f'#sidebar [data-view="{view}"]').first.click()
    try:
        page.locator("#cl-account-admin .cl-rbac").wait_for(timeout=20000)
        page.get_by_role("heading",name="账号操作记录").wait_for(timeout=20000)
    except Exception:
        print("NAV_DIAGNOSTIC",page.evaluate("()=>({auth:document.body.classList.contains('cl-authenticated'),view:[...document.querySelectorAll('#sidebar [data-view].active')].map(n=>n.dataset.view),body:document.querySelector('#page-root')?.innerText.slice(0,600),host:!!document.querySelector('#cl-account-admin')})"),flush=True)
        page.screenshot(path=str(auth_art/"rbac-nav-diagnostic.png"));raise
def api(page,url):
    return page.evaluate("(p)=>fetch(p).then(r=>{if(!r.ok) throw Error(String(r.status));return r.json()})",url)
def button(page,name):
    return page.get_by_role("button",name=name,exact=True)
def submit_register(page,name,display,role,cls=None,sub=None,grade=None):
    f=page.locator("#cl-auth-form")
    fill(f,{"username":name,"password":PW,"confirmPassword":PW,"displayName":display})
    f.locator("[name=role_code]").select_option(role)
    if grade:f.locator("[name=scopeGrade]").select_option(grade)
    if cls:f.locator(f'[name=scopeClasses][value="{cls}"]').check() if role=="subject_teacher" else f.locator(f'[name=scopeClass][value="{cls}"]').check()
    if sub:f.locator(f'[name=scopeSubject][value="{sub}"]').check()
    f.get_by_role("button",name="提交注册申请",exact=True).click()
    page.get_by_text("申请已提交",exact=False).wait_for()
    button(page,"返回登录").click()
def approve(page,display):
    row=page.locator("#cl-account-admin tr").filter(has_text=display).first
    row.get_by_role("button",name="审核通过",exact=True).click()
    d=page.locator("#cl-account-operation")
    d.locator("[name=approval_reason]").fill("隔离测试核验授权范围")
    d.get_by_role("button",name="保存",exact=True).click()
    page.get_by_text("已启用",exact=True).first.wait_for()
    # actual backend read-back verifies the exact applicant
    v=next(u for u in api(page,"/api/auth/users")["users"] if u["display_name"]==display)
    assert v["status"]=="enabled",v
with tempfile.TemporaryDirectory(prefix="classlens-51-login-") as folder:
    ready=Path(folder)/"ready.json";logfile=Path(folder)/"server.log"
    with logfile.open("w",encoding="utf8") as log:
        proc=subprocess.Popen([shutil.which("node"),str(ROOT/"server/server.cjs"),"--data-dir",str(Path(folder)/"data"),"--port","0","--ready-file",str(ready)],cwd=ROOT,stdin=subprocess.PIPE,stdout=log,stderr=log,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        try:
            for i in range(180):
                if ready.exists():break
                if proc.poll() is not None:raise RuntimeError("Server exited")
                time.sleep(.1)
            data=json.loads(ready.read_text(encoding="utf8"));base=data["url"]
            with sync_playwright() as pw:
                b=pw.chromium.launch(channel="chrome",headless=True)
                errors=[]
                def page(sz=None):
                    p=b.new_page(viewport=sz or {"width":1440,"height":900});p.set_default_timeout(10000);p.on("pageerror",lambda e:errors.append(str(e)));p.on("dialog",lambda e:e.accept());return p
                school=page();go(school,base);form=school.locator("#cl-auth-form")
                assert school.locator("html").get_attribute("data-native-setup-authorized") is None
                assert school.locator("#cl-auth .cl-auth-art img").evaluate("(i)=>i.complete && i.naturalWidth>0")
                fill(form,{"username":"school_init","password":"password1234","confirmPassword":"password1234","displayName":"验收校方","organization":"虚构验收学校","gradeName":"初一年级","classNames":"一班,二班"})
                strength=form.get_by_role("progressbar",name="密码强度")
                assert strength.get_attribute("aria-valuenow")=="1"
                form.get_by_role("button",name="显示密码",exact=True).click();assert form.locator('[name=password]').get_attribute("type")=="text"
                form.get_by_role("button",name="隐藏密码",exact=True).click();assert form.locator('[name=password]').get_attribute("type")=="password"
                button(school,"建立管理员账号").click()
                form.get_by_role("alert").get_by_text("该密码过于常见",exact=False).wait_for()
                fill(form,{"password":PW,"confirmPassword":"Not the same password 92!"})
                assert strength.get_attribute("aria-valuenow")=="3" and not form.locator("[name=confirmPassword]").evaluate("(x)=>x.checkValidity()")
                fill(form,{"password":"A7","confirmPassword":"A7"})
                assert form.locator('[name=password]').evaluate("e=>e.minLength===3&&!e.checkValidity()")
                fill(form,{"password":"A7!","confirmPassword":"A7!"})
                assert form.locator('[name=password]').evaluate("e=>e.checkValidity()")
                assert strength.get_attribute("aria-valuenow")=="1"
                button(school,"建立管理员账号").click();auth(school)
                assert api(school,"/api/auth/status")["user"]["role_code"]=="school_admin"
                print("PASS password weak/2-invalid/3-valid/mismatch/visibility/strength, actual school initialization",flush=True)
                grade=page();go(grade,base);button(grade,"注册申请").click();grade.locator("[name=scopeGrade]").wait_for()
                assert grade.locator("#cl-auth .cl-auth-shell").evaluate("(e)=>getComputedStyle(e).gridTemplateColumns.split(' ').length===2")
                assert grade.locator("[name=password]").input_value()==""
                grade.locator("#cl-auth .cl-auth-panel").evaluate("(e)=>Promise.allSettled(e.getAnimations().map(a=>a.finished))");grade.screenshot(path=str(auth_art/"auth-desktop-preview.png"))
                mobile=page({"width":390,"height":844});go(mobile,base);button(mobile,"注册申请").click();mobile.locator("[name=scopeGrade]").wait_for()
                mobile.locator("#cl-auth").evaluate("(e)=>e.scrollTop=0")
                assert mobile.locator("#cl-auth .cl-auth-shell").evaluate("(e)=>getComputedStyle(e).gridTemplateColumns.split(' ').length===1")
                assert mobile.locator("#cl-auth").evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
                mobile.locator("#cl-auth .cl-auth-panel").evaluate("(e)=>Promise.allSettled(e.getAnimations().map(a=>a.finished))");mobile.screenshot(path=str(auth_art/"auth-mobile-preview.png"));mobile.get_by_role("button",name="提交注册申请",exact=True).scroll_into_view_if_needed();assert mobile.get_by_role("button",name="提交注册申请",exact=True).is_visible();mobile.close()
                print("PASS authentic desktop/mobile responsive registration illustration",flush=True)
                submit_register(grade,"grade_request","验收组长","grade_lead",grade="初一年级")
                signin(grade,"grade_request")
                grade.locator("#cl-auth-form [role=alert]").get_by_text("审核",exact=False).wait_for()
                assert not api(grade,"/api/auth/status")["authenticated"]
                print("PASS grade self-registration only pending; rejected login",flush=True)
                nav(school,"rbac")
                assert school.locator("#cl-account-admin [name=role_code] option").all_text_contents()==["年级组长"]
                approve(school,"验收组长")
                signin(grade,"grade_request");auth(grade)
                assert api(grade,"/api/auth/status")["user"]["role_code"]=="grade_lead"
                nav(grade,"rbac")
                assert grade.locator("#cl-account-admin [name=role_code] option").all_text_contents()==["班级管理员","学科教师"]
                form=grade.locator("#cl-account-admin form").first
                fill(form,{"username":"class_a","displayName":"验收班管","password":PW,"confirmPassword":PW})
                form.locator("[name=role_code]").select_option("homeroom_teacher")
                assert form.locator("[name=scopeClass]").count()==0
                form.locator("[name=scopeGrade]").select_option("初一年级")
                form.locator('[name=scopeClass][value="一班"]').check()
                form.get_by_role("button",name="创建账号",exact=True).click()
                grade.get_by_text("账号已创建",exact=False).wait_for()
                manager=page();go(manager,base);signin(manager,"class_a");auth(manager)
                nav(manager,"rbac")
                assert manager.locator("#cl-account-admin [name=role_code] option").all_text_contents()==["学科教师"]
                teacher=page();go(teacher,base);button(teacher,"注册申请").click()
                submit_register(teacher,"teacher_request","验收数学老师","subject_teacher",cls="一班",sub="数学")
                signin(teacher,"teacher_request")
                teacher.locator("#cl-auth-form [role=alert]").get_by_text("审核",exact=False).wait_for()
                nav(manager,"rbac");approve(manager,"验收数学老师")
                signin(teacher,"teacher_request");auth(teacher)
                st=api(teacher,"/api/auth/status")["user"]
                assert st["allowed_classes"]==["一班"] and st["allowed_subjects"]==["数学"],st
                nav(teacher,"rbac");assert teacher.locator("#cl-account-admin [name=role_code]").count()==0
                assert teacher.get_by_role("heading",name="账号操作记录").is_visible()
                print("PASS school approves grade leader, leader creates manager, manager approves subject teacher; no teacher creation controls",flush=True)
                button(teacher,"修改密码").click()
                d=teacher.locator("#cl-password-dialog")
                newpw="Blue willow notebook 48!"
                fill(d,{"currentPassword":PW,"newPassword":newpw,"confirmPassword":"Different password 40!"})
                assert not d.locator("[name=confirmPassword]").evaluate("(x)=>x.checkValidity()")
                fill(d,{"confirmPassword":newpw})
                d.get_by_role("button",name="保存新密码",exact=True).click()
                d.wait_for(state="detached")
                probe=page();go(probe,base);signin(probe,"teacher_request",PW)
                probe.locator("#cl-auth-form [role=alert]").get_by_text("不正确",exact=False).wait_for()
                signin(probe,"teacher_request",newpw);auth(probe);probe.close()
                nav(manager,"rbac")
                r=manager.locator("#cl-account-admin tr").filter(has_text="验收数学老师").first
                r.get_by_role("button",name="重设密码",exact=True).click()
                d=manager.locator("#cl-account-operation")
                resetpw="River pebble lantern 98!"
                fill(d,{"password":resetpw,"confirmPassword":resetpw})
                d.get_by_role("button",name="保存",exact=True).click()
                d.wait_for(state="detached")
                assert not api(teacher,"/api/auth/status")["authenticated"]
                teacher.locator("#cl-auth-form").wait_for(timeout=23000)
                assert not teacher.locator("body").evaluate("(e)=>e.classList.contains('cl-authenticated')")
                signin(teacher,"teacher_request",resetpw);auth(teacher)
                print("PASS real password change + manager reset with confirmed password, revoked session automatically returns to login",flush=True)
                # Verify actual revocation, not only a hidden button.
                nav(manager,"rbac")
                r=manager.locator("#cl-account-admin tr").filter(has_text="验收数学老师").first
                r.get_by_role("button",name="停用账号",exact=True).click();d=manager.locator("#cl-account-operation");d.locator("[name=approval_reason]").fill("验收停用");d.get_by_role("button",name="保存",exact=True).click()
                manager.locator("#cl-account-admin tr").filter(has_text="验收数学老师").get_by_text("已停用",exact=True).wait_for()
                assert not api(teacher,"/api/auth/status")["authenticated"]
                teacher.locator("#cl-auth-form").wait_for(timeout=23000)
                assert not errors,errors
                print("PASS real account disable invalidates session; no JS exceptions",flush=True)
                b.close()
        finally:
            proc.terminate()
            try:proc.wait(timeout=10)
            except:proc.kill()
