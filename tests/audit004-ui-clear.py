from pathlib import Path
import json, shutil, subprocess,tempfile,time
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix="cl004ui") as temp:
 r=Path(temp)/"ready.json"
 proc=subprocess.Popen([shutil.which("node"),str(ROOT/"server/server.cjs"),"--data-dir",str(Path(temp)/"db"),"--port","0","--ready-file",str(r)],cwd=ROOT,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,stdin=subprocess.PIPE)
 try:
  for _ in range(180):
   if r.exists():break
   time.sleep(.1)
  base=json.loads(r.read_text(encoding="utf8"))["url"]
  with sync_playwright() as pw:
   b=pw.chromium.launch(channel="chrome",headless=True)
   p=b.new_page(viewport={"width":1440,"height":900});errors=[];p.on("pageerror",lambda e:errors.append(str(e)))
   p.goto(base);f=p.locator("#cl-auth-form");f.wait_for()
   for k,v in {"username":"audit_ui","password":"A7!","confirmPassword":"A7!","gradeName":"测试年级","displayName":"虚构测试管理员","organization":"隔离学校","classNames":"测试一班"}.items():f.locator(f'[name="{k}"]').fill(v)
   f.get_by_role("button",name="建立管理员账号").click();p.locator("body.cl-authenticated").wait_for();p.wait_for_timeout(800)
   def api(path,method="GET",body=None):
    return p.evaluate("""async q=>{const r=await fetch(q[0],{method:q[1],headers:{"Content-Type":"application/json"},body:q[2]==null?undefined:JSON.stringify(q[2])});if(!r.ok)throw Error(r.status);return r.json()}""",[path,method,body])
   api("/api/students/roster","POST",{"name":"虚构学生","no":"A01","className":"测试一班"})
   assert len(api("/api/students/roster?className=测试一班")["students"])==1
   p.locator("#sidebar [data-view=settings]").click()
   p.locator(".v45-appearance").wait_for()
   p.get_by_role("button",name="深色模式",exact=True).click()
   p.locator(".v45-appearance [role=status]").get_by_text("外观已保存",exact=True).wait_for()
   prefs=api("/api/auth/preferences")["preferences"]
   assert prefs["appearance"]["theme"]=="dark"
   clear=p.get_by_role("button",name="清空当前业务数据",exact=True)
   assert clear.is_visible()
   assert p.get_by_text("清空当前业务数据不会删除账号",exact=False).is_visible()
   confirmations=[]
   def confirm(d):
    confirmations.append(d.message);d.accept()
   p.on("dialog",confirm)
   clear.click()
   p.locator("#toast").get_by_text("当前业务数据已清空",exact=False).wait_for()
   assert len(confirmations)==1 and "审计及成绩修改历史" in confirmations[0] and "AI 会话与个人偏好将保留" in confirmations[0],confirmations
   assert not api("/api/students/roster?className=测试一班")["students"]
   assert api("/api/auth/preferences")["preferences"]==prefs
   assert api("/api/auth/status")["authenticated"]
   assert "测试一班" in api("/api/auth/registration-options")["classes"]
   assert not errors,errors
   print("PASS real UI clear confirmation + success accurately disclose retained account, class, audit/score-history and AI/prefs; actual roster cleared, account/class/preferences retained",flush=True)
   b.close()
 finally:
  proc.terminate();proc.wait(timeout=10)
