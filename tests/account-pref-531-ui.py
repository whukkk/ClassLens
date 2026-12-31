"""5.3 real browser/API chain; disposable database, entirely fictional accounts and data."""
from pathlib import Path
import base64, datetime, json, shutil, subprocess, tempfile, time
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
PW="A7!"
GRADE="验收初一年级";CLS="验收一班";CLS2="验收二班";SUB="数学"
def form(p):return p.locator("#cl-auth-form")
def fill(f,items):
    for k,v in items.items():f.locator(f'[name="{k}"]').fill(v)
def btn(p,name):return p.get_by_role("button",name=name,exact=True)
def go(p,base):
    p.goto(base,wait_until="domcontentloaded");form(p).wait_for()
def auth(p):
    p.locator("body.cl-authenticated").wait_for(timeout=15000)
    p.locator("#cl-auth").wait_for(state="hidden",timeout=15000)
    p.wait_for_function("()=>window.ClassLensPreferences?.isReady()===true",timeout=15000)
    p.locator("#page-root").wait_for()
def signin(p,name):
    fill(form(p),{"username":name,"password":PW});form(p).get_by_role("button",name="登录",exact=True).click();auth(p)
def call(p,path,method="GET",body=None,header=None):
    result=p.evaluate("""async q=>{let h={'Content-Type':'application/json',...(q.header||{})};const r=await fetch(q.path,{method:q.method,headers:h,body:q.body==null?undefined:JSON.stringify(q.body)});let j=await r.json();return {status:r.status,data:j}}""",{"path":path,"method":method,"body":body,"header":header})
    assert 200<=result["status"]<300,(path,result)
    return result["data"]
def pref(p):return call(p,"/api/auth/preferences")["preferences"]
def waitpref(p,key,value):
    # Test persistent server readback, never only cached UI state.
    for _ in range(45):
        v=pref(p).get(key)
        if v==value:return
        time.sleep(.13)
    raise AssertionError((key,value,pref(p)))
def nav(p,view):
    p.locator(f'#sidebar [data-view="{view}"]').first.click()
    if view=="rbac":p.get_by_role("heading",name="账号操作记录").wait_for(timeout=15000)
    elif view=="settings":p.locator(".v45-appearance").wait_for(timeout=15000)
def registration(p,role,name,display,classes=[],subjects=[]):
    f=form(p)
    fill(f,{"username":name,"displayName":display,"password":PW,"confirmPassword":PW})
    p.locator(".cl-auth-role-grid").get_by_role("radio",name={"grade_lead":"年级组长","homeroom_teacher":"班级管理员","subject_teacher":"学科教师"}[role]).click()
    if role in ["grade_lead","homeroom_teacher"]:
        f.locator("[name=scopeGrade]").select_option(GRADE)
    if role=="homeroom_teacher":f.locator(f'[name=scopeClass][value="{classes[0]}"]').check()
    if role=="subject_teacher":
        for c in classes:f.locator(f'[name=scopeClasses][value="{c}"]').check()
        for s in subjects:f.locator(f'[name=scopeSubject][value="{s}"]').check()
    btn(p,"提交注册申请").click()
    p.get_by_text("申请已提交",exact=False).wait_for()
    btn(p,"返回登录").click()
def approve(p,display):
    row=p.locator("#cl-account-admin tr").filter(has_text=display).first
    row.get_by_role("button",name="审核通过",exact=True).click()
    d=p.locator("#cl-account-operation");d.locator("[name=approval_reason]").fill("隔离授权验收")
    d.get_by_role("button",name="保存",exact=True).click();d.wait_for(state="detached")
    assert next(u for u in call(p,"/api/auth/users")["users"] if u["display_name"]==display)["status"]=="enabled"
with tempfile.TemporaryDirectory(prefix="classlens-53-pref-") as folder:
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
                b=pw.chromium.launch(channel="chrome",headless=True)
                errors=[]
                def page(context=None):
                    p=(context.new_page() if context else b.new_page(viewport={"width":1440,"height":1000}));p.set_default_timeout(12000);p.on("pageerror",lambda e:errors.append(str(e)));p.on("dialog",lambda e:e.accept());return p
                same=b.new_context(viewport={"width":1440,"height":1000})
                school=page(same);go(school,base)
                # Emulate existing deployment with one class and no grade without touching any actual user database.
                call(school,"/api/auth/setup","POST",{"username":"pref_school","displayName":"验收校方","organization":"虚构测试学校","classNames":[CLS],"password":PW,"confirmPassword":PW})
                school.reload();auth(school)
                options=call(school,"/api/auth/registration-options")
                assert options["classes"]==[CLS] and options["grades"]==[] and options["unassignedClasses"]==[CLS],options
                manager=page();go(manager,base);btn(manager,"注册申请").click()
                manager.get_by_text("学校尚未建立年级归属",exact=True).wait_for()
                assert manager.get_by_text("已登记 1 个班级",exact=False).is_visible()
                assert form(manager).get_by_role("button",name="提交注册申请").is_disabled()
                manager.locator(".cl-auth-role-grid").get_by_role("radio",name="班级管理员").click()
                assert form(manager).locator("[name=scopeClass]").count()==0
                nav(school,"rbac")
                assert school.locator("#cl-grade-config .cl-grade-setup-notice").get_by_text("尚未建立年级归属",exact=True).is_visible()
                assert school.locator("#cl-account-admin").get_by_role("button",name="创建账号",exact=True).is_disabled()
                print("PASS real 1 class + 0 grade; explicit empty state and blocked registration",flush=True)
                call(school,"/api/classes","POST",{"name":CLS2})
                school.reload();auth(school);nav(school,"rbac")
                config=school.locator("#cl-grade-config form")
                config.locator("[name=grade_name]").fill(GRADE)
                for c in [CLS,CLS2]:config.locator(f'input[type=checkbox][value="{c}"]').check()
                config.get_by_role("button",name="保存年级班级归属").click()
                school.locator("#cl-grade-config .cl-grade-summary").get_by_text(GRADE,exact=True).wait_for()
                groups=call(school,"/api/auth/grades")["grades"];assert len(groups)==1 and set(groups[0]["classes"])=={CLS,CLS2}
                btn(manager,"重新读取配置").click();form(manager).locator("[name=scopeGrade]").wait_for()
                manager.locator(".cl-auth-role-grid").get_by_role("radio",name="班级管理员").click()
                assert form(manager).locator("[name=scopeGrade]").input_value()=="" and form(manager).locator("[name=scopeClass]").count()==0
                form(manager).locator("[name=scopeGrade]").select_option(GRADE)
                assert form(manager).locator("[name=scopeClass]").count()==2
                f=form(manager)
                fill(f,{"username":"pref_manager","displayName":"验收班级管理员","password":"A7","confirmPassword":"A7"})
                f.locator(f'[name=scopeClass][value="{CLS}"]').check()
                assert f.locator("[name=password]").evaluate("(e)=>e.validity.tooShort") or not f.locator("[name=password]").evaluate("(e)=>e.checkValidity()")
                btn(manager,"提交注册申请").click()
                assert form(manager).is_visible()
                fill(f,{"password":"123","confirmPassword":"123"})
                btn(manager,"提交注册申请").click()
                manager.get_by_text("该密码过于常见",exact=False).wait_for()
                registration(manager,"homeroom_teacher","pref_manager","验收班级管理员",[CLS])
                grade=page();go(grade,base);btn(grade,"注册申请").click();registration(grade,"grade_lead","pref_grade","验收年级组长")
                nav(school,"rbac");approve(school,"验收年级组长");signin(grade,"pref_grade")
                nav(grade,"rbac");approve(grade,"验收班级管理员");signin(manager,"pref_manager")
                teacher=page();go(teacher,base);btn(teacher,"注册申请").click();registration(teacher,"subject_teacher","pref_teacher","验收单班学科教师",[CLS],[SUB])
                nav(manager,"rbac");approve(manager,"验收单班学科教师");signin(teacher,"pref_teacher")
                dual=page();go(dual,base);btn(dual,"注册申请").click();registration(dual,"subject_teacher","pref_dual","验收跨班学科教师",[CLS,CLS2],[SUB])
                nav(grade,"rbac");approve(grade,"验收跨班学科教师");signin(dual,"pref_dual")
                scope=call(dual,"/api/auth/status")["user"];assert set(scope["allowed_classes"])=={CLS,CLS2} and scope["allowed_subjects"]==[SUB]
                print("PASS real grade setup; grade-first homeroom, subject cross-class, three roles approval chain",flush=True)
                # Existing user-specific preference UI persists every control through real PUT calls.
                nav(school,"settings")
                assert btn(school,"深色模式").is_visible()
                btn(school,"切换深色模式").click()
                school.wait_for_function("()=>document.documentElement.dataset.v45Dark==='true'")
                for _ in range(30):
                    if pref(school).get("appearance",{}).get("theme")=="dark":break
                    time.sleep(.1)
                btn(school,"切换浅色模式").click()
                school.wait_for_function("()=>document.documentElement.dataset.v45Dark==='false'")
                for _ in range(30):
                    if pref(school).get("appearance",{}).get("theme")=="blue":break
                    time.sleep(.1)
                btn(school,"深色模式").click();school.locator(".v45-appearance [role=status]").get_by_text("外观已保存",exact=True).wait_for()
                assert pref(school)["appearance"]["theme"]=="dark"
                # Valid small image; actual upload dialog, image decoding/compression, account persistence.
                png=base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlLJ8sAAAAASUVORK5CYII=")
                btn(school,"上传自定义壁纸").click();d=school.get_by_role("dialog",name="选择壁纸");d.locator('input[type=file]').set_input_files({"name":"test-wall.png","mimeType":"image/png","buffer":png})
                d.get_by_role("button",name="确认上传").click()
                school.locator(".v45-appearance [role=status]").get_by_text("壁纸已保存",exact=True).wait_for()
                saved=pref(school)["appearance"];assert saved["wallKind"]=="custom" and saved["wall"].startswith("data:image/jpeg;base64,")
                btn(school,"紧凑视图").click();waitpref(school,"density","compact")
                school.locator("#v46-sidebar-toggle").click();waitpref(school,"sidebarHidden",True)
                for label,key in [("启用柔和动态色彩","colorMotion"),("启用图表生长动画","chartAnimation"),("启用界面灵动反馈","interactionMotion")]:
                    school.get_by_label(label,exact=True).uncheck();waitpref(school,key,False)
                school.get_by_label("顶部消息通知",exact=True).uncheck();waitpref(school,"notificationPrefs",{"messages":False,"tasks":True})
                # Real due task banner; mute records only that notification and survives reload.
                todo=call(school,"/api/todos","POST",{"title":"隔离验收截止提醒","class_name":CLS,"subject":SUB,"due_date":datetime.date.today().isoformat()})["todo"]
                nav(school,"settings");banner=school.locator(".v47-notice")
                banner.filter(has_text="隔离验收截止提醒").wait_for(timeout=25000)
                banner.get_by_role("button",name="不再提醒",exact=True).click()
                for _ in range(40):
                    muted=pref(school).get("notificationMuted",[])
                    if any(todo["todo_id"] in key for key in muted):break
                    time.sleep(.15)
                assert any(todo["todo_id"] in key for key in muted),muted
                # failed save must not claim saved or change stored data
                school.route("**/api/auth/preferences",lambda route:route.fulfill(status=503,content_type="application/json",body=json.dumps({"error":"验收模拟只阻断该次保存，服务端未写入"})) if route.request.method=="PUT" else route.continue_())
                btn(school,"晴空蓝").click();school.locator(".v45-appearance [role=status]").get_by_text("保存失败",exact=False).wait_for()
                assert pref(school)["appearance"]["theme"]=="dark" and school.locator("html").get_attribute("data-v45-dark")=="true"
                school.unroute("**/api/auth/preferences")
                root_saved=pref(school);assert len(root_saved)==8,root_saved.keys()
                school.reload();auth(school);assert pref(school)==root_saved
                nav(school,"settings")
                assert school.locator("html").get_attribute("data-v45-dark")=="true"
                school.wait_for_function("()=>document.documentElement.classList.contains('v43-compact')",timeout=15000)
                school.wait_for_function("()=>document.querySelector('.app-layout').classList.contains('sidebar-collapsed')",timeout=15000)
                assert not school.get_by_label("顶部消息通知",exact=True).is_checked()
                print("PASS real theme, wallpaper, sidebar, density, 3 motion preferences, notice prefs/mute persisted; failed save reverts",flush=True)
                # Same browser context, switching account must not inherit any previous preference.
                btn(school,"退出登录").click();form(school).wait_for()
                btn(school,"切换为深色登录外观").click()
                signin(school,"pref_manager")
                assert pref(school)=={}
                nav(school,"settings")
                assert school.locator("html").get_attribute("data-v45-dark")=="false"
                assert not school.locator("html").evaluate("(e)=>e.classList.contains('v43-compact')")
                assert not school.locator(".app-layout").evaluate("(e)=>e.classList.contains('sidebar-collapsed')")
                assert school.get_by_label("顶部消息通知",exact=True).is_checked()
                assert school.get_by_label("启用图表生长动画",exact=True).is_checked()
                # Mutate manager's own preference, then verify original root still unchanged after same-context sign-out/login.
                btn(school,"青瓷绿").click();school.locator(".v45-appearance [role=status]").get_by_text("外观已保存",exact=True).wait_for()
                assert pref(school)["appearance"]["theme"]=="mint"
                btn(school,"退出登录").click();form(school).wait_for();signin(school,"pref_school")
                assert pref(school)==root_saved
                # Close server, restart the same isolated data directory, then re-authenticate.
                proc.terminate();proc.wait(timeout=10);ready.unlink()
                proc=subprocess.Popen([shutil.which("node"),str(ROOT/"server/server.cjs"),"--data-dir",str(Path(folder)/"data"),"--port","0","--ready-file",str(ready)],cwd=ROOT,stdin=subprocess.PIPE,stdout=log,stderr=log,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
                for _ in range(180):
                    if ready.exists():break
                    time.sleep(.1)
                base2=json.loads(ready.read_text(encoding="utf8"))["url"]
                restarted=page();go(restarted,base2);signin(restarted,"pref_school")
                assert pref(restarted)==root_saved and restarted.locator("html").get_attribute("data-v45-dark")=="true"
                assert not errors,errors
                print("PASS same-browser account switching; exact preference isolation and no JS exceptions",flush=True)
                b.close()
        finally:
            proc.terminate()
            try:proc.wait(timeout=10)
            except:proc.kill()
