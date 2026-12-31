"""Visual and interaction acceptance using real ClassLens backend with disposable data."""
from pathlib import Path
import argparse, json, shutil, subprocess, tempfile, time, os
from playwright.sync_api import sync_playwright
DEST=Path(__file__).resolve().parents[1]
ARG=argparse.ArgumentParser()
ARG.add_argument("--stage",choices=["before","after"],default="after")
A=ARG.parse_args()
ROOT=DEST if A.stage=="after" else DEST.parent/"ClassLens-5.1"
PW="Test-only frosted cedar 47!"
ART=Path(os.environ.get("CLASSLENS_QA_OUTPUT",str(DEST/"docs")));ART.mkdir(parents=True,exist_ok=True)
def take(page,name):
    page.evaluate("()=>Promise.allSettled(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished))")
    page.screenshot(path=str(ART/f"glass-auth-{name}-{A.stage}.png"))
def form(page):return page.locator("#cl-auth-form")
def fill(f,values):
    for k,v in values.items():f.locator(f'[name="{k}"]').fill(v)
def go(page,base):
    page.goto(base,wait_until="domcontentloaded");form(page).wait_for()
    page.locator("#cl-auth .cl-auth-art img").evaluate("(i)=>i.decode()")
def btn(page,text):return page.get_by_role("button",name=text,exact=True)
def register(page,name,display):
    btn(page,"注册申请").click();f=form(page);f.locator("[name=scopeGrade]").wait_for()
    fill(f,{"username":name,"password":PW,"confirmPassword":PW,"displayName":display})
    f.locator("[name=scopeGrade]").select_option("初一年级")
    f.get_by_role("button",name="提交注册申请",exact=True).click()
    page.get_by_text("申请已提交",exact=False).wait_for()
def auth(page):
    page.locator("body.cl-authenticated").wait_for(timeout=15000)
    page.locator("#cl-auth").wait_for(state="hidden",timeout=10000)
def nav(page):
    page.locator('#sidebar [data-view="rbac"]').first.click()
    page.get_by_role("heading",name="账号操作记录").wait_for(timeout=15000)
def api(page,url):return page.evaluate("(p)=>fetch(p).then(r=>{if(!r.ok)throw Error(r.status);return r.json()})",url)
with tempfile.TemporaryDirectory(prefix="classlens-glass-auth-") as folder:
    ready=Path(folder)/"ready.json";logfile=Path(folder)/"server.log"
    with logfile.open("w",encoding="utf8") as log:
        proc=subprocess.Popen([shutil.which("node"),str(ROOT/"server/server.cjs"),"--data-dir",str(Path(folder)/"data"),"--port","0","--ready-file",str(ready)],cwd=ROOT,stdin=subprocess.PIPE,stdout=log,stderr=log,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        try:
            for i in range(180):
                if ready.exists():break
                if proc.poll() is not None:raise RuntimeError("Server exited")
                time.sleep(.1)
            base=json.loads(ready.read_text(encoding="utf8"))["url"]
            with sync_playwright() as pw:
                browser=pw.chromium.launch(channel="chrome",headless=True)
                errors=[]
                def page(width=1440,height=900,**opts):
                    p=browser.new_page(viewport={"width":width,"height":height},**opts);p.set_default_timeout(12000);p.on("pageerror",lambda e:errors.append(str(e)));p.on("dialog",lambda e:e.accept());return p
                school=page();go(school,base)
                fill(form(school),{"username":"glass_school","password":PW,"confirmPassword":PW,"displayName":"验收校方","organization":"虚构教学测试学校","gradeName":"初一年级","classNames":"一班,二班"})
                btn(school,"建立管理员账号").click();auth(school)
                p=page();go(p,base);take(p,"login-desktop")
                btn(p,"注册申请").click();form(p).locator("[name=scopeGrade]").wait_for()
                assert form(p).locator("[name=password]").input_value()==""
                take(p,"register-desktop")
                if A.stage=="after":
                    assert p.locator("#cl-auth .cl-auth-role-grid").get_by_role("radio").count()==3
                    cards=p.locator(".cl-auth-role-grid")
                    cards.get_by_role("radio",name="学科教师",exact=False).click()
                    form(p).locator("[name=scopeClasses]").first.wait_for()
                    assert form(p).locator("[name=role_code]").input_value()=="subject_teacher"
                    cards.get_by_role("radio",name="班级管理员",exact=False).click()
                    assert form(p).locator("[name=scopeClass]").count()==0
                    form(p).locator("[name=scopeGrade]").select_option("初一年级")
                    assert form(p).locator("[name=scopeClass]").count()==2
                    cards.get_by_role("radio",name="年级组长",exact=False).click()
                    assert form(p).locator("[name=scopeGrade]").count()==1
                    # Keyboard arrows select actual scope; return to group lead.
                    card=cards.get_by_role("radio",name="年级组长",exact=False)
                    card.focus();card.press("ArrowRight")
                    assert form(p).locator("[name=role_code]").input_value()=="homeroom_teacher"
                    cards.get_by_role("radio",name="班级管理员",exact=False).press("ArrowLeft")
                    assert form(p).locator("[name=role_code]").input_value()=="grade_lead"
                    for _ in range(3):
                        btn(p,"账号登录").click();btn(p,"注册申请").click()
                    form(p).locator("[name=scopeGrade]").wait_for(timeout=15000)
                    assert p.locator("#cl-auth .cl-auth-switch [aria-pressed=true]").count()==1
                    fill(form(p),{"password":"Frosted leaf notebook 77!","confirmPassword":"Frosted leaf notebook 77!"})
                    assert form(p).get_by_role("progressbar").get_attribute("aria-valuenow")=="3"
                    assert form(p).locator(".cl-rule-list .good").count()==3
                    form(p).get_by_role("button",name="显示密码",exact=True).click();assert form(p).locator('[name=password]').get_attribute("type")=="text"
                    form(p).get_by_role("button",name="隐藏密码",exact=True).click()
                    fill(form(p),{"password":"","confirmPassword":""})
                if A.stage=="after":btn(p,"切换为深色登录外观").click()
                else:p.evaluate("()=>{document.documentElement.dataset.v45Dark='true';document.documentElement.dataset.v4Theme='dark'}")
                take(p,"register-dark")
                mobile=page(390,844)
                go(mobile,base);btn(mobile,"注册申请").click();form(mobile).locator("[name=scopeGrade]").wait_for()
                mobile.locator("#cl-auth").evaluate("(e)=>e.scrollTop=0")
                assert mobile.locator("#cl-auth").evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
                take(mobile,"register-mobile")
                form(mobile).get_by_role("button",name="提交注册申请",exact=True).scroll_into_view_if_needed()
                assert form(mobile).get_by_role("button",name="提交注册申请",exact=True).is_visible()
                take(mobile,"register-mobile-bottom")
                mobile.close()
                if A.stage=="after":
                    reduce=page(390,844,reduced_motion="reduce");go(reduce,base);btn(reduce,"注册申请").click();form(reduce).locator("[name=scopeGrade]").wait_for()
                    assert reduce.locator(".cl-auth-mode").evaluate("(e)=>parseFloat(getComputedStyle(e).animationDuration)===0")
                    reduce.close()
                q=page();go(q,base);register(q,"glass_grade","验收年级组长")
                nav(school)
                row=school.locator("#cl-account-admin tr").filter(has_text="验收年级组长").first;row.wait_for()
                row.scroll_into_view_if_needed();take(school,"account-management")
                row.get_by_role("button",name="审核通过",exact=True).click();school.locator("#cl-account-operation").wait_for();take(school,"approval-dialog")
                school.locator('#cl-account-operation [name="approval_reason"]').fill("隔离验收通过")
                school.locator("#cl-account-operation").get_by_role("button",name="保存",exact=True).click()
                school.locator("#cl-account-operation").wait_for(state="detached")
                assert next(u for u in api(school,"/api/auth/users")["users"] if u["username"]=="glass_grade")["status"]=="enabled"
                btn(q,"返回登录").click()
                fill(form(q),{"username":"glass_grade","password":PW})
                form(q).get_by_role("button",name="登录",exact=True).click();auth(q)
                assert api(q,"/api/auth/status")["user"]["role_code"]=="grade_lead"
                assert not errors,errors
                print("PASS",A.stage,"real login/registration, role approval, mobile and desktop screenshot, no page errors",flush=True)
                browser.close()
        finally:
            proc.terminate()
            try:proc.wait(timeout=10)
            except:proc.kill()
