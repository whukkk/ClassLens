"""ClassLens customer-path E2E audit: real Chrome click/input, real Node/SQLite; no user data or external model calls."""
from pathlib import Path
from datetime import date, timedelta
from contextlib import contextmanager
import os, sys, json, subprocess, tempfile, time, urllib.request, re, shutil, traceback
from playwright.sync_api import sync_playwright, expect

root=Path(os.environ.get("CLASSLENS_AUDIT_ROOT", str(Path(__file__).resolve().parents[1])))
node=Path(os.environ.get("LOCALAPPDATA",""))/"Programs/ClassLens-V5/runtime/node.exe"
if not node.exists(): node=Path(shutil.which("node"))
results=[]; trace=[]; errors=[]; state={}
def report(status,name,detail=""):
    results.append({"status":status,"name":name,"detail":str(detail)})
    print(f"[{status}] {name}: {detail}",flush=True)
def check(name,fn):
    try:
        detail=fn()
        report("PASS",name,detail or "真实浏览器操作、接口回执及数据比对")
    except Exception as e:
        report("FAIL",name,str(e).replace("\n"," | ")[:1000])
        # Reset a failed modal without invoking other operations; keep independent checks possible.
        try: page.keyboard.press("Escape")
        except: pass
def require(condition,msg):
    if not condition: raise AssertionError(msg)

@contextmanager
def server(tmp):
    ready=Path(tmp)/"ready.json";ready.unlink(missing_ok=True)
    logfile=Path(tmp)/"server.log"
    with logfile.open("a",encoding="utf-8") as log:
        p=subprocess.Popen([str(node),str(root/"server/server.cjs"),"--data-dir",str(Path(tmp)/"data"),"--port","0","--ready-file",str(ready)],cwd=root,stdin=subprocess.PIPE,stdout=log,stderr=log,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        try:
            for _ in range(130):
                if p.poll() is not None:raise RuntimeError(f"server exited {p.returncode}: {logfile.read_text(encoding='utf-8',errors='replace')[-2000:]}")
                try:
                    obj=json.loads(ready.read_text(encoding="utf-8"));base=obj.get("url") or f"http://127.0.0.1:{obj['port']}"
                    with urllib.request.urlopen(base+"/api/health",timeout=.5) as response:
                        if response.status==200:break
                except Exception:time.sleep(.12)
            else: raise RuntimeError("server not ready")
            yield base
        finally:
            if p.stdin:p.stdin.close()
            try:p.wait(timeout=5)
            except subprocess.TimeoutExpired:p.terminate();p.wait(timeout=5)

def attach(p):
    p.set_default_timeout(12000)
    p.on("pageerror",lambda e: errors.append(str(e)))
    p.on("dialog",lambda d:d.accept())
    p.on("response",lambda r: trace.append({"status":r.status,"method":r.request.method,"path":re.sub(r"^https?://[^/]+","",r.url)}) if "/api/" in r.url else None)
def fill(sel,val): page.locator(sel).fill(str(val))
def click(name,exact=True): page.get_by_role("button",name=name,exact=exact).first.click()
def show(text): expect(page.get_by_text(text,exact=False).first).to_be_visible(timeout=6000)
def navigate(view):
    page.locator(f'#sidebar [data-view="{view}"]').first.click()
    page.wait_for_timeout(350)
def tab(label):
    page.locator(".seg-tab").filter(has_text=label).first.click()
    page.wait_for_timeout(350)
def api(path):
    r=page.request.get(base+path)
    require(r.ok,f"{r.status} GET {path}")
    return r.json()
def mut(method,path,act):
    with page.expect_response(lambda r:r.request.method==method and re.sub(r"^https?://[^/]+","",r.url).split("?")[0].startswith(path),timeout=8000) as response:
        act()
    r=response.value
    require(r.ok,f"{r.status} {method} {path}: {r.text()[:500]}")
    page.wait_for_timeout(400)
    return r.json()
def login(first=False,username="audit_admin",password="Audit-Pass-2026-912"):
    page.goto(base,wait_until="domcontentloaded")
    page.locator("#cl-auth").wait_for(state="visible")
    fill("[name=username]",username);fill("[name=password]",password)
    if first:
        fill("[name=displayName]","验收管理员");fill("[name=organization]","验收学校");fill("[name=classNames]","验收一班,验收二班");fill("[name=confirmPassword]",password);fill("[name=gradeName]","验收年级")
    click("建立管理员账号" if first else "登录")
    page.locator("body.cl-authenticated").wait_for(state="visible")
    page.locator("#sidebar [data-view]").first.wait_for(state="visible")
    page.wait_for_timeout(500)
def one(data,key,value):
    hits=[x for x in data if x.get(key)==value]
    require(len(hits)==1,f"{key}={value}: expected one record, got {len(hits)}")
    return hits[0]
def save_dialog(inputs):
    dial=page.locator("dialog[open]").last
    for label,val in inputs.items(): dial.get_by_label(label,exact=True).fill(str(val))
    dial.get_by_role("button",name=re.compile("保存|确定")).last.click()

def first_setup():
    login(True)
    b=api("/api/bootstrap")
    require(set(b["classes"])=={"验收一班","验收二班"},"班级不匹配")
    require(not b["exams"],"首启存在历史考试")
    r=api("/api/students/roster?className=ALL")
    require(not r["students"],"首启存在预设学生")
    return "管理员、两班为实际录入；学生/考试初始为空"

def roster():
    navigate("students")
    host=page.locator("#cl-roster")
    if not host.locator("details").evaluate("(e)=>e.open"): host.locator("summary").click()
    def student(name,no,cls):
        fill("#cl-roster [name=name]",name);fill("#cl-roster [name=no]",no)
        host.locator("[name=className]").select_option(cls)
        mut("POST","/api/students/roster",lambda:click("登记学生"))
    student("学生甲","AUD001","验收一班")
    student("学生乙","AUD002","验收一班")
    student("学生丙","AUD003","验收二班")
    r=api("/api/students/roster?className=ALL")["students"]
    require(len(r)==3,"名册不是3人")
    state.update({x["real_name"]:x["student_uid"] for x in r})
    return "通过名册表单登记两班三人，GET名册逐人一致"

def todo():
    navigate("schedule");tab("日程与待办")
    fill("#td-title","验收待办");page.locator("#td-cls").select_option("验收一班")
    fill("#td-due",str(date.today()))
    mut("POST","/api/todos",lambda:click("保存待办到工作台"))
    t=one(api("/api/todos?className=ALL&scope=all")["todos"],"title","验收待办");state["todo"]=t["todo_id"]
    row=page.locator(".inset").filter(has_text="验收待办").filter(has=page.locator(".todo-check")).first
    mut("PUT",f"/api/todos/{state['todo']}",lambda:row.locator(".todo-check").click())
    t=one(api("/api/todos?className=ALL&scope=done")["todos"],"title","验收待办")
    require(t["status"]=="DONE","待办没有真实完成")
    return "新建待办并点击完成，完成状态经服务端读取确认"

def new_todo_defer():
    navigate("schedule");tab("日程与待办")
    fill("#td-title","验收延期事项");page.locator("#td-cls").select_option("验收一班")
    mut("POST","/api/todos",lambda:click("保存待办到工作台"))
    t=one(api("/api/todos?className=ALL&scope=all")["todos"],"title","验收延期事项");state["defer"]=t["todo_id"]
    page.locator(".inset").filter(has_text="验收延期事项").filter(has=page.locator(".todo-check")).first.get_by_role("button",name="延期").click()
    nxt=str(date.today()+timedelta(days=9))
    d=page.locator("dialog[open]").last
    d.locator("input[type=date]").fill(nxt)
    mut("PUT",f"/api/todos/{t['todo_id']}",lambda:d.get_by_role("button",name=re.compile("保存|确定|确认")).last.click())
    t=one(api("/api/todos?className=ALL&scope=all")["todos"],"title","验收延期事项")
    require(t["due_date"]==nxt and t["status"]=="DEFERRED",str(t))
    return f"自定延期到 {nxt} 生效"

def schedule():
    navigate("schedule");tab("我的课表")
    fill("#sch-topic","验收课程");page.locator("#sch-cls").select_option("验收一班")
    mut("POST","/api/schedules",lambda:click("保存课程"))
    s=one(api("/api/schedules?className=ALL")["schedules"],"topic","验收课程");state["schedule"]=s["schedule_id"]
    mut("PUT",f"/api/schedules/{state['schedule']}",lambda:click("标已备课"))
    s=one(api("/api/schedules?className=ALL")["schedules"],"topic","验收课程")
    require(s["prep_status"]=="READY",str(s))
    click("记反馈")
    d=page.locator("dialog[open]").last;d.locator("textarea").fill("验收课堂反馈")
    mut("PUT",f"/api/schedules/{state['schedule']}",lambda:d.get_by_role("button",name=re.compile("保存|确定")).last.click())
    require(one(api("/api/schedules?className=ALL")["schedules"],"topic","验收课程")["feedback"]=="验收课堂反馈","反馈未写入")
    return "课程新建、备课状态、反馈持久化"

def plan():
    navigate("teaching");tab("教学计划")
    page.locator("#pln-cls").select_option("验收一班")
    fill("#pln-unit","验收教学计划");fill("#pln-hrs",1);fill("#pln-obj","验收教学目标")
    mut("POST","/api/teaching/plans",lambda:click("保存教学计划"))
    p=one(api("/api/teaching/plans?className=ALL")["plans"],"unit_title","验收教学计划");state["plan"]=p["plan_id"]
    mut("PUT",f"/api/teaching/plans/{state['plan']}",lambda:click("完成 +1 课时"))
    expect(page.get_by_role("button",name="已完成全部课时")).to_be_disabled()
    click("写教学反思")
    d=page.locator("dialog[open]").last;d.locator("textarea").fill("验收反思文字")
    mut("PUT",f"/api/teaching/plans/{state['plan']}",lambda:d.get_by_role("button",name=re.compile("保存|确定")).last.click())
    p=one(api("/api/teaching/plans?className=ALL")["plans"],"unit_title","验收教学计划")
    require(p["completed_hours"]==p["planned_hours"]==1 and p["reflection"]=="验收反思文字",str(p))
    return "课时达到上限禁用继续，教学反思实际保存"

def assignment():
    navigate("teaching");tab("分层作业")
    page.locator("#asg-cls").select_option("验收一班")
    fill("#asg-title","验收作业");fill("#asg-tasks","基础：课后第1题；提高：课后第2题")
    mut("POST","/api/teaching/assignments",lambda:click("保存分层作业"))
    a=one(api("/api/teaching/assignments?className=ALL")["assignments"],"title","验收作业")
    require("课后第2题" in a["tasks_text"],str(a))
    return "作业正文真实保存"

def resource():
    navigate("teaching");tab("教师知识库")
    fill("#res-title","验收知识库文档");fill("#res-content","验收教研资料，分式方程。")
    mut("POST","/api/resources",lambda:click("保存到知识库"))
    r=one(api("/api/resources")["resources"],"title","验收知识库文档")
    require(r["content"]=="验收教研资料，分式方程。",str(r))
    return "知识库正文真实保存"

def exam():
    navigate("scores")
    click("＋ 新建考试")
    d=page.locator("dialog[open]").last
    d.get_by_label("考试名称",exact=True).fill("验收考试一")
    for cb in d.locator(".v45-subject-list input[type=checkbox]").all():
        if cb.get_attribute("aria-label")=="选择数学":cb.check()
        else:cb.uncheck()
    d.get_by_label("数学满分").fill("100")
    d.get_by_label("验收一班",exact=True).check()
    d.get_by_label("验收二班",exact=True).uncheck()
    d.get_by_role("button",name="下一步").click();d.get_by_role("button",name="下一步").click()
    d.get_by_label("学生甲 数学").fill("120");d.get_by_role("button",name="下一步").click()
    expect(d.locator(".v41-error")).to_contain_text("学生甲")
    d.get_by_label("学生甲 数学").fill("80");d.get_by_label("学生乙 数学").fill("60")
    d.get_by_role("button",name="下一步").click()
    response=mut("POST","/api/v45/intake/save",lambda:d.get_by_role("button",name="保存并分析").click())
    state["exam"]=response["exam"]["exam_id"]
    a=api(f"/api/analysis/class?examId={state['exam']}&className="+urllib.parse.quote("验收一班")+"&subject="+urllib.parse.quote("数学"))
    require(a["overview"]["avgRate"]==70,str(a["overview"]))
    return "拒绝120/100异常分；新建考试、录入80和60两条，班级均分计算70"

def corrections():
    global page
    require("exam" in state,"考试未建")
    root_page=page
    teacher_page=browser.new_page(viewport={"width":1440,"height":1000});attach(teacher_page)
    manager_page=browser.new_page(viewport={"width":1440,"height":1000});attach(manager_page)
    try:
        page=teacher_page
        login(False,"audit_teacher","Long!River-52691-Qz")
        navigate("scores")
        page.locator("tr").filter(has_text="学生甲").get_by_role("button",name="80",exact=True).first.click()
        d=page.locator("dialog[open]").last
        d.locator("input[type=number]").fill("90");d.locator("textarea").fill("录入校验订正")
        d.get_by_role("button",name="提交审核").click()
        expect(d.locator(".v41-error")).to_contain_text("证明")
        d.locator("input[type=file]").set_input_files({"name":"audit-proof.txt","mimeType":"text/plain","buffer":b"Synthetic audit evidence"})
        mut("POST","/api/v4/corrections",lambda:d.get_by_role("button",name="提交审核").click())
        i=api("/api/v4/corrections")["items"]; c=one(i,"studentName","学生甲");state["correction"]=c["id"]
        require(c["decision"]=="PENDING","未留待审核")
        a=api(f"/api/analysis/class?examId={state['exam']}&className="+urllib.parse.quote("验收一班")+"&subject="+urllib.parse.quote("数学"))
        require(a["overview"]["avgRate"]==70,"待审已生效")
        page=manager_page
        login(False,"audit_manager","Long!Mountain-52691-Qz")
        navigate("score-approvals")
        page.get_by_role("button",name="批准修正",exact=True).first.click()
        approval=page.locator("dialog[open]").last
        approval.locator("textarea").fill("证据核实通过")
        mut("POST",f"/api/v4/corrections/{c['id']}",lambda:approval.get_by_role("button",name=re.compile("保存|确定")).last.click())
        a=api(f"/api/analysis/class?examId={state['exam']}&className="+urllib.parse.quote("验收一班")+"&subject="+urllib.parse.quote("数学"))
        require(a["overview"]["avgRate"]==75,str(a["overview"]))
        return "教师真实申请，无证明拒绝；待审原分不变，由对应班管审批后均分70→75"
    finally:
        teacher_page.close();manager_page.close();page=root_page

def student_profile():
    require("exam" in state,"考试未建立")
    navigate("students")
    page.locator("button[data-v42-student]").filter(has_text="学生甲").first.click()
    fill("#goal-target",90);fill("#goal-note","验收阶段目标")
    mut("POST",f"/api/students/{state['学生甲']}/goals",lambda:click("添加目标"))
    fill("#grw-content","验收成长记录")
    mut("POST",f"/api/students/{state['学生甲']}/growth-notes",lambda:click("添加成长记录"))
    show("验收阶段目标");show("验收成长记录")
    return "前端真实新增阶段目标及成长记录并回显"


def attendance_leave():
    require("exam" in state,"先选择具体班级")
    navigate("class-affairs");tab("点名考勤")
    # Exam wizard selected 一班; this is the customer's active class.
    a=api("/api/attendance?className="+urllib.parse.quote("验收一班")+"&date="+str(date.today()))
    require(a["summary"]["unrecorded"]==2,"考勤初次不应自动显示出勤")
    mut("POST","/api/attendance",lambda:click("批量标记全班出勤"))
    a=api("/api/attendance?className="+urllib.parse.quote("验收一班")+"&date="+str(date.today()))
    require(a["summary"]["present"]==2,"批量登记未生效")
    tab("请假管理");page.locator("#lv-stu").select_option(state["学生乙"]);fill("#lv-note","验收请假")
    with page.expect_response(lambda r:r.request.method=="POST" and r.url.endswith("/api/leaves"),timeout=8000) as response:
        click("保存并联动考勤")
    require(response.value.status==400,"系统竟覆盖已登记出勤")
    tab("点名考勤")
    mut("POST","/api/attendance",lambda:page.locator("tr").filter(has_text="学生乙").locator("select").select_option("UNRECORDED"))
    tab("请假管理");page.locator("#lv-stu").select_option(state["学生乙"]);fill("#lv-note","验收请假")
    mut("POST","/api/leaves",lambda:click("保存并联动考勤"))
    a=api("/api/attendance?className="+urllib.parse.quote("验收一班")+"&date="+str(date.today()))
    require(one(a["records"],"student_uid",state["学生乙"])["status"]=="LEAVE","请假未联动考勤")
    l=one(api("/api/leaves?className=ALL")["leaves"],"student_uid",state["学生乙"])
    mut("PUT",f"/api/leaves/{l['leave_id']}",lambda:click("确认返校"))
    require(one(api("/api/leaves?className=ALL")["leaves"],"student_uid",state["学生乙"])["returned"],"返校未保存")
    return "初次未记录→批量出勤→请假同步→返校确认"

def class_activity():
    navigate("class-affairs");tab("班会活动")
    fill("#act-title","验收班会");fill("#act-outline","签到、复盘")
    mut("POST","/api/activities",lambda:click("保存班会安排"))
    a=one(api("/api/activities?className=ALL")["activities"],"title","验收班会")
    click("记录总结并标完成")
    d=page.locator("dialog[open]").last;d.locator("textarea").fill("验收班会总结")
    mut("PUT",f"/api/activities/{a['activity_id']}",lambda:d.get_by_role("button",name=re.compile("保存|确定")).last.click())
    a=one(api("/api/activities?className=ALL")["activities"],"title","验收班会")
    require(a["summary"]=="验收班会总结" and a["status"]=="COMPLETED",str(a))
    return "真实创建班会并保存完成总结"

def duty():
    navigate("class-affairs");tab("值日安排")
    page.locator("#duty-class").select_option("验收一班")
    fill("#duty-group","验收一组");fill("#duty-day","周一");fill("#duty-rule","每周轮换")
    page.locator("#duty-members input[type=checkbox]").first.check()
    mut("POST","/api/duties",lambda:click("保存值日安排"))
    d=one(api("/api/duties?className=ALL")["duties"],"group_name","验收一组")
    require(len(d["member_names"])==1,"未保存成员")
    mut("PUT",f"/api/duties/{d['duty_id']}",lambda:click("标记值日完成"))
    require(one(api("/api/duties?className=ALL")["duties"],"group_name","验收一组")["completed"],"完成状态未更新")
    return "空白数据库值日新增入口、真实名册选择、打卡完成"

def assessment():
    navigate("teaching");tab("出题与试卷审核")
    page.locator("#asm-cls").select_option("验收一班");page.locator("#asm-sub").select_option("数学")
    fill("#asm-title","验收真实题目");fill("#asm-scope","整数加法");fill("#asm-total",10)
    click("录入题目并执行基础校验")
    d=page.locator("dialog[open]").last
    d.locator("[name=points]").fill("10");d.locator("[name=stem]").fill("1+1等于多少？")
    d.locator("[name=answer]").fill("A");d.locator("[name=options]").fill("A. 2\nB. 3\nC. 4\nD. 5")
    mut("POST","/api/teaching/assessments",lambda:d.get_by_role("button",name="保存题目",exact=True).click())
    ass=one(api("/api/teaching/assessments?className=ALL")["assessments"],"title","验收真实题目")
    require(len(ass["items"])==1 and "1+1" in ass["items"][0]["stem"],"未保存真实题目")
    require(not ass["teacher_approved"],"系统自动批准")
    require(ass["review"]["sum_points"]==10,"总分校验结果错误")
    return "实际录入非空题目，基础校验合计10，未擅自批准"

def report_export():
    require("exam" in state,"考试未创建")
    navigate("class-analysis")
    click("导出成绩分析")
    d=page.locator("dialog[open]").last
    d.get_by_role("button",name=re.compile("Excel 工作簿")).click()
    with page.expect_download(timeout=8000) as dg:d.get_by_role("button",name="确认导出").click()
    dw=dg.value
    import zipfile
    with zipfile.ZipFile(dw.path()) as z:
        require("xl/workbook.xml" in z.namelist(),"不是实际OOXML工作簿")
        sheets="".join(z.read(n).decode() for n in z.namelist() if n.startswith("xl/worksheets/") and n.endswith(".xml"))
        require("75" in sheets,"工作簿未包含实际均分75")
        require(not any(x in sheets for x in ("学生甲","学生乙","学生丙")),"默认汇总导出泄漏实名")
    return "下载真实XLSX ZIP结构，核对当前分数汇总，默认无学生实名"

def teacher_collab():
    navigate("class-affairs");tab("教师协作")
    page.locator("#clb-class").select_option("验收一班")
    page.locator("#clb-sub").select_option("数学")
    page.locator("#clb-to option").filter(has_text="验收教师").first.wait_for(state="attached",timeout=6000)
    page.locator("#clb-to").select_option(label="验收教师")
    fill("#clb-title","验收协作事项");fill("#clb-detail","验收班级数学备课协作")
    mut("POST","/api/collabs",lambda:click("发送软件内协作通知"))
    co=one(api("/api/collabs?className=ALL")["collabs"],"title","验收协作事项")
    require(co["class_name"]=="验收一班","协作班级不符")
    p=page; q=browser.new_page(viewport={"width":1440,"height":1000});attach(q)
    q.goto(base);q.locator("#cl-auth").wait_for(state="visible")
    q.locator("[name=username]").fill("audit_teacher");q.locator("[name=password]").fill("Long!River-52691-Qz")
    q.get_by_role("button",name="登录",exact=True).click();q.locator("body.cl-authenticated").wait_for(state="visible")
    r=q.request.get(base+"/api/collabs?className=ALL")
    require(r.ok and any(x["title"]=="验收协作事项" for x in r.json()["collabs"]),"接收教师未获得协作记录")
    q.close()
    return "真实发送应用内协作，独立教师回话读取记录（未对外发送）"

def teacher_account():
    global page
    root_page=page
    lead_page=browser.new_page(viewport={"width":1440,"height":1000});attach(lead_page)
    manager_page=browser.new_page(viewport={"width":1440,"height":1000});attach(manager_page)
    def form_account(username,name,password,role):
        navigate("rbac")
        host=page.locator("#cl-account-admin")
        host.locator("[name=username]").fill(username);host.locator("[name=displayName]").fill(name)
        host.locator("[name=password]").fill(password);host.locator("[name=confirmPassword]").fill(password)
        role_name={"grade_lead":"年级组长","homeroom_teacher":"班级管理员","subject_teacher":"学科教师"}[role]
        card=host.get_by_role("radio",name=role_name,exact=True)
        if card.count():card.click()
        else:host.locator("[name=role_code]").select_option(role)
        require(host.locator("[name=role_code]").input_value()==role,"身份卡未真实更新角色字段")
        if role=="grade_lead":
            host.locator("[name=scopeGrade]").select_option("验收年级")
        elif role=="homeroom_teacher":
            host.locator("[name=scopeGrade]").select_option("验收年级")
            host.locator("[name=scopeClass][value='验收一班']").check()
        else:
            host.locator("[name=scopeClasses][value='验收一班']").check();host.locator("[name=scopeSubject][value='数学']").check()
        mut("POST","/api/auth/users",lambda:host.get_by_role("button",name="创建账号",exact=True).click())
    try:
        form_account("audit_lead","验收组长","Long!Ocean-52691-Qz","grade_lead")
        page=lead_page;login(False,"audit_lead","Long!Ocean-52691-Qz")
        form_account("audit_manager","验收班管","Long!Mountain-52691-Qz","homeroom_teacher")
        page=manager_page;login(False,"audit_manager","Long!Mountain-52691-Qz")
        form_account("audit_teacher","验收教师","Long!River-52691-Qz","subject_teacher")
        return "校方、年级组长、班级管理员逐级实际操作前端账号表单，开通单班单科教师"
    finally:
        lead_page.close();manager_page.close();page=root_page

def teacher_scope():
    global page
    p=page; page=browser.new_page(viewport={"width":1440,"height":1000});attach(page)
    try:
        login(False,"audit_teacher","Long!River-52691-Qz")
        b=api("/api/bootstrap");require(set(b["classes"])=={"验收一班"},"教师能读全部班")
        r=page.request.get(base+"/api/students/roster?className="+urllib.parse.quote("验收二班"))
        require(r.status in (401,403,404) or (r.ok and not r.json().get("students")),f"跨班返回{r.status}")
        navigate("scores")
        require("学生丙" not in page.locator("body").inner_text(),"跨班学生出现在成绩页")
        return "独立浏览会话教师只能查看授权班，跨班名册请求隔离"
    finally:
        page.close();page=p

def templates():
    navigate("templates")
    fill("#tpl-name","验收模板");fill("#tpl-note","只供教师审阅")
    mut("POST","/api/templates",lambda:click("保存模板"))
    t=one(api("/api/templates")["templates"],"name","验收模板")
    return "真实保存模板"+str(t.get("template_id",""))


def report_template_download():
    require("exam" in state,"考试未创建")
    navigate("templates")
    fill("#tpl-name","验收报告参数模板");page.locator("#tpl-kind").select_option("report")
    fill("#tpl-report-title","验收定制报告标题")
    page.locator("#tpl-report-type").select_option("class_quality")
    page.locator("#tpl-report-hide").check()
    mut("POST","/api/templates",lambda:click("保存模板"))
    t=one(api("/api/templates")["templates"],"name","验收报告参数模板")
    require(t["config"]["customTitle"]=="验收定制报告标题","模板未保存真实参数")
    page.locator(".inset").filter(has_text="验收报告参数模板").get_by_role("button",name="使用模板").first.click()
    expect(page.get_by_placeholder("自定义报告标题（可选）")).to_have_value("验收定制报告标题")
    show("验收定制报告标题")
    import zipfile
    for label,contained in [("Word (.docx)","word/document.xml"),("Excel (.xlsx)","xl/workbook.xml")]:
        with page.expect_download(timeout=8000) as dg: page.get_by_role("button",name=label,exact=True).click()
        dw=dg.value
        with zipfile.ZipFile(dw.path()) as z:
            require(contained in z.namelist(),"不是标准OOXML "+label)
            xml="".join(z.read(n).decode() for n in z.namelist() if n=="word/document.xml" or n.startswith("xl/worksheets/") and n.endswith(".xml"))
            require("验收定制报告标题" in xml,"未应用报告标题 "+label)
            require("学生丙" not in xml,"导出夹带其他班学生 "+label)
    return "真实保存模板参数，点击应用后报告标题回显；服务端DOCX/XLSX下载内含报告数据及标题"

def verify_restart():
    login()
    require(len(api("/api/students/roster?className=ALL")["students"])==3,"重启后名单未恢复")
    require(one(api("/api/teaching/plans?className=ALL")["plans"],"unit_title","验收教学计划")["reflection"]=="验收反思文字","重启后教学反思丢失")
    require(one(api("/api/schedules?className=ALL")["schedules"],"topic","验收课程")["feedback"]=="验收课堂反馈","重启后课表丢失")
    require(one(api("/api/todos?className=ALL&scope=done")["todos"],"title","验收待办")["status"]=="DONE","重启后待办丢失")
    if "exam" in state:
        a=api(f"/api/analysis/class?examId={state['exam']}&className="+urllib.parse.quote("验收一班")+"&subject="+urllib.parse.quote("数学"))
        require(a["overview"]["avgRate"]==(75 if "correction" in state else 70),"重启后成绩变化")
    return "全新浏览器上下文与真实服务进程重启后回读"

import urllib.parse
with tempfile.TemporaryDirectory(prefix="classlens-audit-e2e-") as temp:
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel="chrome",headless=True)
        with server(temp) as base:
            page=browser.new_page(viewport={"width":1440,"height":1000});attach(page)
            for name,fn in [
              ("首次启动实际设置",first_setup),("学生名册三人登记",roster),("待办新建及完成",todo),("自选延期",new_todo_defer),
              ("课程新建、备课及课堂反馈",schedule),("教学计划课时及反思",plan),("分层作业",assignment),("知识库",resource),
              ("考试新建、成绩越界拒绝、班级统计",exam),("教师账号真实逐级开通",teacher_account),("成绩证明、审批及统计重算",corrections),("学生档案成长与目标",student_profile),
              ("考勤、请假及返校",attendance_leave),("班会活动",class_activity),("空库值日新增及完成",duty),("真实试题录入与基础校验",assessment),("真实XLSX汇总下载",report_export),("教师授权隔离",teacher_scope),("教师协作接收",teacher_collab),("教师模板新建",templates),("报告模板应用及服务端DOCX/XLSX下载",report_template_download)]:check(name,fn)
            page.close()
        with server(temp) as base:
            page=browser.new_page(viewport={"width":1440,"height":1000});attach(page)
            check("应用重启后真实持久化",verify_restart)
            page.close()
        browser.close()
report("NOT VERIFIED","实际外部模型", "无有效密钥；未调用外部服务，不拿本地协议桩替代")
report("NOT VERIFIED","独立客户 Windows 电脑/无开发环境","本测试在独立临时数据库和浏览器上下文使用交付包内 Node 运行时，未使用客户独立机器")
print("E2E_RESULTS",json.dumps({"results":results,"pageErrors":errors,"trace":trace},ensure_ascii=False))
sys.exit(1 if any(x["status"]=="FAIL" for x in results) else 0)




