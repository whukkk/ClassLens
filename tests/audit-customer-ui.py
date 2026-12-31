"""Customer flow regression: isolated data/browser, no installed customer data."""
from pathlib import Path
import json, os, shutil, subprocess, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix="classlens-audit-ui-") as d:
 ready=Path(d)/"ready.json"
 with open(Path(d)/"server.log","w",encoding="utf-8") as log:
  proc=subprocess.Popen([shutil.which("node"),str(root/"server/server.cjs"),"--data-dir",str(Path(d)/"data"),"--port","0","--ready-file",str(ready)],cwd=root,stdin=subprocess.PIPE,stdout=log,stderr=log,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
  try:
   for _ in range(150):
    if ready.exists():break
    if proc.poll() is not None:raise RuntimeError("server exited")
    time.sleep(.1)
   r=json.loads(ready.read_text(encoding="utf8"));base=r.get("url") or f'http://127.0.0.1:{r["port"]}'
   with sync_playwright() as pw:
    browser=pw.chromium.launch(channel="chrome",headless=True)
    page=browser.new_page(viewport={"width":1440,"height":1000})
    page.set_default_timeout(10000)
    errors=[];requests=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.on("response",lambda r:requests.append((r.request.method,r.status,r.url.replace(base,""))) if "/api/" in r.url else None)
    page.on("dialog",lambda e:e.accept())
    def ready_ui():page.locator("#page-root").wait_for();page.locator("#page-root[aria-busy=true]").wait_for(state="detached")
    def nav(view):page.locator(f'#sidebar [data-view="{view}"]').first.click();ready_ui()
    def click_text(name):page.get_by_role("button",name=name,exact=True).click()
    def api(path):return page.evaluate("async p=>{const r=await fetch(p);if(!r.ok)throw Error(r.status);return r.json()}",path)
    page.goto(base,wait_until="domcontentloaded")
    for k,v in {"username":"auditadmin","password":"TestOnlyPass!39","confirmPassword":"TestOnlyPass!39","gradeName":"验收年级","displayName":"审核管理员","organization":"验收学校","classNames":"验收甲班,验收乙班"}.items():page.locator(f'form [name="{k}"]').fill(v)
    click_text("建立管理员账号");page.locator("body.cl-authenticated").wait_for(state="visible");ready_ui()
    # Start from zero, register student in actual customer UI
    nav("students")
    if not page.locator("#cl-roster details").evaluate("(e)=>e.open"):page.locator("#cl-roster details summary").click()
    page.locator("#cl-roster [name=name]").fill("验收学生甲");page.locator("#cl-roster [name=no]").fill("A01")
    click_text("登记学生");page.get_by_text("验收学生甲",exact=True).wait_for()
    roster=api("/api/students/roster?className=验收甲班")["students"];assert len(roster)==1,roster;print("PASS UI roster register persisted",flush=True)
    # assessment items manually captured (not generated)
    nav("teaching");page.get_by_role("button",name="出题与试卷审核",exact=False).click();ready_ui()
    page.locator("#asm-title").fill("真实测试小测")
    page.locator("#asm-scope").fill("整数加法")
    page.locator("#asm-total").fill("5")
    click_text("录入题目并执行基础校验")
    dialog=page.locator("dialog[open]");dialog.wait_for()
    dialog.locator('[name=points]').fill("5")
    dialog.locator('[name=stem]').fill("计算6加7的和")
    dialog.locator('[name=answer]').fill("C")
    dialog.locator('[name=options]').fill("11\n12\n13")
    dialog.locator('[name=analysis]').fill("6+7=13")
    click_text("保存题目");page.get_by_text("真实测试小测",exact=True).wait_for();ready_ui()
    a=api("/api/teaching/assessments?className=ALL")["assessments"][0]
    assert a["items"][0]["stem"]=="计算6加7的和" and a["items"][0]["options"]==["11","12","13"] and a["review"]["passed_deterministic"] and not a["teacher_approved"],a
    click_text("教师人工审核通过");page.get_by_text("教师已审定 ✓",exact=True).wait_for();ready_ui()
    assert api("/api/teaching/assessments?className=ALL")["assessments"][0]["teacher_approved"];print("PASS assessment actual items + review + human approval",flush=True)
    click_text("编辑题目");dialog=page.locator("dialog[open]");dialog.locator('[name=stem]').fill("计算6与7的总和");click_text("保存题目");ready_ui();page.get_by_text("计算6与7的总和",exact=True).wait_for()
    assert not api("/api/teaching/assessments?className=ALL")["assessments"][0]["teacher_approved"];print("PASS edits invalidate previous approval",flush=True)
    # assignment completion from UI
    page.get_by_role("button",name="分层作业",exact=False).click();ready_ui();page.locator("#asg-title").fill("验收作业");page.locator("#asg-tasks").fill("完成整数加法");click_text("保存分层作业")
    page.get_by_text("验收作业",exact=True).wait_for();ready_ui();click_text("登记完成情况");page.locator("dialog[open] textarea").fill("已完成并批阅");page.locator("dialog[open]").get_by_role("button",name="保存",exact=True).click();ready_ui()
    page.get_by_text("已完成并批阅",exact=False).wait_for()
    assert api("/api/teaching/assignments?className=ALL")["assignments"][0]["completion_note"]=="已完成并批阅"
    print("PASS assignment completion persisted",flush=True)
    # duty from fresh database
    nav("class-affairs");page.get_by_role("button",name="值日安排",exact=False).click();ready_ui()
    page.locator("#duty-members input[type=checkbox]").first.wait_for();page.locator("#duty-members input[type=checkbox]").first.check()
    page.locator("#duty-group").fill("第一组");page.locator("#duty-day").fill("周一");page.locator("#duty-rule").fill("按周轮换")
    click_text("保存值日安排");page.get_by_text("第一组",exact=True).wait_for();ready_ui()
    duty=api("/api/duties?className=ALL")["duties"][0];assert "验收学生甲" in duty["member_names"],duty
    click_text("标记值日完成");page.get_by_text("重置为待值日",exact=True).wait_for();ready_ui()
    assert api("/api/duties?className=ALL")["duties"][0]["completed"]
    click_text("删除");ready_ui();page.get_by_text("暂无值日安排。",exact=True).wait_for()
    assert not api("/api/duties?className=ALL")["duties"];print("PASS duty create actual membership, toggle, delete",flush=True)
    # No fake collaboration recipients when only admin exists
    page.get_by_role("button",name="教师协作",exact=False).click();ready_ui();page.locator("#clb-help").get_by_text("该班级与学科没有其他授权教师",exact=False).wait_for();assert page.locator("#clb-send").is_disabled();print("PASS collaboration no phantom self/recipient",flush=True)
    # Real exam creation to check reusable communication/report templates.
    nav("scores");click_text("＋ 新建考试");d=page.locator("dialog[open]").last
    d.get_by_label("考试名称",exact=True).fill("真实验收考试")
    for cb in d.locator(".v45-subject-list input[type=checkbox]").all():
     if cb.get_attribute("aria-label")=="选择数学":cb.check()
     else:cb.uncheck()
    d.get_by_label("数学满分").fill("100")
    d.get_by_label("验收甲班",exact=True).check();d.get_by_label("验收乙班",exact=True).uncheck()
    d.get_by_role("button",name="下一步").click();d.get_by_role("button",name="下一步").click();d.get_by_label("验收学生甲 数学").fill("80");d.get_by_role("button",name="下一步").click();d.get_by_role("button",name="保存并分析").click();page.locator("dialog[open]").wait_for(state="detached");ready_ui()
    nav("templates");page.locator("#tpl-name").fill("验收报告模板");page.locator("#tpl-kind").select_option("report")
    page.locator("#tpl-report-title").fill("验收报告特定标题");page.locator("#tpl-report-hide").check();page.locator("#tpl-sign").uncheck();click_text("保存模板");page.get_by_text("验收报告模板",exact=True).wait_for();ready_ui()
    template=api("/api/templates")["templates"][0]
    assert template["config"]["customTitle"]=="验收报告特定标题" and template["config"]["hideExactScore"] and not template["config"]["showSignature"],template
    page.locator(".inset").filter(has=page.get_by_text("验收报告模板",exact=True)).get_by_role("button",name="使用模板",exact=True).first.click();ready_ui();page.get_by_text("验收报告特定标题",exact=True).wait_for()
    assert page.locator('input[placeholder="自定义报告标题（可选）"]').input_value()=="验收报告特定标题";print("PASS report template persisted and actually applied to report",flush=True)
    nav("templates");page.locator("#tpl-name").fill("验收沟通模板");page.locator("#tpl-note").fill("只使用教师提供的事实");page.locator("#tpl-length").select_option("short");click_text("保存模板");page.get_by_text("验收沟通模板",exact=True).wait_for();ready_ui()
    page.locator(".inset").filter(has=page.get_by_text("验收沟通模板",exact=True)).get_by_role("button",name="使用模板",exact=True).first.click();ready_ui();page.get_by_text("模板补充要求：只使用教师提供的事实",exact=False).wait_for();print("PASS comm template parameters applied to drafting page",flush=True)
    assert not errors,errors
    print("PASS no JS exceptions",flush=True)
    browser.close()
  finally:
   proc.terminate();proc.wait(timeout=10)
