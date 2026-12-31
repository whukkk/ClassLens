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
   for w in [1440,1280,1024,900,768,390,320]:
    p.set_viewport_size({"width":w,"height":900});p.wait_for_timeout(250)
    print(w,p.evaluate("""()=>({scroll:document.documentElement.scrollWidth,top:Array.from(document.querySelectorAll('.topbar button,.topbar select')).filter(x=>x.offsetWidth&&getComputedStyle(x).visibility==='visible').map(x=>{let r=x.getBoundingClientRect();return [x.getAttribute('aria-label')||x.id||x.textContent.trim(),Math.round(r.left),Math.round(r.right),Math.round(r.top),Math.round(r.bottom),!!document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button,select')]}),bar:Math.round(document.querySelector('.topbar').getBoundingClientRect().right)})"""),flush=True)
    p.get_by_role("button",name="通知中心",exact=True).click();pop=p.locator("#notif-popover.open");pop.wait_for();p.wait_for_timeout(300)
    box=pop.bounding_box();assert box["x"]>=10 and box["x"]+box["width"]<=w-10,(w,box)
    assert p.get_by_role("button",name="通知中心",exact=True).get_attribute("aria-expanded")=="true"
    print("PASS notification fits",w,box,flush=True)
    p.keyboard.press("Escape");pop.wait_for(state="detached");assert p.get_by_role("button",name="通知中心",exact=True).get_attribute("aria-expanded")=="false"
   p.route("**/api/notifications",lambda route:route.fulfill(status=503,content_type="application/json",body='{"error":"test failure"}'))
   p.get_by_role("button",name="通知中心",exact=True).click();p.locator("#notif-popover.open").wait_for();p.locator("#notif-popover [role=alert]").get_by_text("通知读取失败",exact=False).wait_for()
   assert not p.locator("#notif-popover").get_by_text("暂无通知",exact=True).count()
   p.unroute("**/api/notifications")
   p.locator("#notif-popover").get_by_role("button",name="重新读取").click()
   p.locator("#notif-popover").get_by_text("暂无通知",exact=True).wait_for()
   print("PASS real HTTP error and retry, no false empty state",flush=True)
   p.route("**/api/notifications/ALL/read",lambda route:route.fulfill(status=503,content_type="application/json",body='{"error":"blocked write"}'))
   p.locator("#notif-popover").get_by_role("button",name="全部已读").click()
   p.wait_for_timeout(500)
   assert p.locator("#notif-popover").is_visible()
   p.locator("#toast").get_by_text("通知未能标记已读",exact=False).wait_for()
   p.unroute("**/api/notifications/ALL/read")
   p.locator("#notif-popover").get_by_role("button",name="全部已读").click()
   p.locator("#notif-popover.open").wait_for(state="detached")
   print("PASS failed mark-read keeps popup with visible error; retry succeeds",flush=True)
   assert not errors,errors;print('PASS zero JS errors',flush=True)
   b.close()
 finally:
  proc.terminate();proc.wait(timeout=10)
