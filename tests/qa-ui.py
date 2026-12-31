"""Independent Chromium smoke check; all inputs are isolated synthetic QA records."""
from pathlib import Path
import os, sys, json, re, subprocess, tempfile, time, urllib.request, shutil
try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print("NOT VERIFIED: Playwright unavailable")
    raise SystemExit(2)
root=Path(__file__).resolve().parents[1]
results=[]
def report(status,name,detail=""):
    results.append({"status":status,"name":name,"detail":detail})
    print("[%s] %s : %s"%(status,name,detail),flush=True)
views=["dashboard","schedule","teaching","class-affairs","scores","class-analysis","students","alerts","interventions","communications","ai-chat","reports","templates","rbac","settings"]
keywords=re.compile(r'\b(?:Demo|Mock|Prototype|MVP)\b|模拟数据|示例数据|演示版|原型展示|测试版|待开发|即将上线|占位文字|调试信息|技术栈介绍|示范实验中学',re.I)
with tempfile.TemporaryDirectory(prefix="classlens-qa-ui-") as d:
    ready=Path(d)/"ready.json"
    with open(Path(d)/"server.log","w",encoding="utf-8") as log:
        proc=subprocess.Popen([shutil.which("node"),str(root/"server/server.cjs"),"--data-dir",str(Path(d)/"data"),"--port","0","--ready-file",str(ready)],cwd=root,stdin=subprocess.PIPE,stdout=log,stderr=log,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        try:
            base=None
            for _ in range(150):
                if proc.poll() is not None: raise RuntimeError("server exited: "+(Path(d)/"server.log").read_text(encoding="utf-8",errors="replace")[:1800].replace("\n"," | "))
                try:
                    r=json.loads(ready.read_text(encoding="utf-8"))
                    base=r.get("url") or f'http://127.0.0.1:{r["port"]}'
                    with urllib.request.urlopen(base+"/api/health",timeout=2) as response:
                        if response.status==200: break
                except Exception: base=None
                time.sleep(.1)
            if not base: raise RuntimeError("server not ready")
            with sync_playwright() as pw:
                browser=pw.chromium.launch(channel="chrome",headless=True)
                page=browser.new_page(viewport={"width":1440,"height":1000})
                page.set_default_timeout(8000)
                errors=[]; api=[]
                page.on("pageerror",lambda e:errors.append(str(e)))
                page.on("response",lambda r:api.append((r.status,r.url)) if "/api/" in r.url else None)
                page.goto(base,wait_until="domcontentloaded")
                page.locator("#cl-auth").wait_for(state="visible")
                page.locator('[name=username]').fill("qa-ui-admin")
                page.locator('[name=password]').fill("QA-Fake-Pass!382")
                page.locator('[name=confirmPassword]').fill("QA-Fake-Pass!382")
                page.locator('[name=gradeName]').fill("QA-年级")
                page.locator('[name=displayName]').fill("QA管理员")
                page.locator('[name=organization]').fill("QA机构")
                page.locator('[name=classNames]').fill("QA-A,QA-B")
                page.get_by_role("button",name="建立管理员账号").click()
                page.locator("body.cl-authenticated").wait_for(state="visible")
                page.locator("#sidebar [data-view]").first.wait_for(state="visible")
                report("PASS","实际浏览器首次注册及登录")
                if page.evaluate("typeof window.__offlineFetch !== 'undefined'"):
                    report("FAIL","旧模拟网络接口残留","window.__offlineFetch defined")
                else:report("PASS","旧模拟网络接口不存在")
                for v in views:
                    try:
                        before=len(errors); n=len(api)
                        nav=page.locator(f'#sidebar [data-view="{v}"]').first
                        nav.click()
                        page.wait_for_timeout(700)
                        body=page.locator("body").inner_text()
                        matches=sorted(set(keywords.findall(body)))
                        detail="; ".join(errors[before:])[:250]
                        failed_api=[(s,u.replace(base,"")) for s,u in api[n:] if s>=500]
                        if failed_api: detail+=f" HTTP 5xx {failed_api}"
                        if matches: detail+=f" 非正式文案候选 {matches}"
                        report("FAIL" if detail else "PASS","界面打开 "+v,detail or "菜单可点击，未发现新 JS 错误；非全按钮验收")
                    except Exception as e: report("FAIL","界面打开 "+v,str(e).splitlines()[0][:180])
                # Independent new browser context confirms persisted account, not saved session.
                isolated=browser.new_page()
                isolated.goto(base,wait_until="domcontentloaded")
                isolated.locator("#cl-auth").wait_for(state="visible")
                isolated.locator('[name=username]').fill("qa-ui-admin")
                isolated.locator('[name=password]').fill("QA-Fake-Pass!382")
                isolated.get_by_role("button",name="登录",exact=True).click()
                isolated.locator("body.cl-authenticated").wait_for(state="visible")
                report("PASS","独立浏览器上下文账号重新登录")
                if errors: report("FAIL","完整会话页面异常",str(errors[:8])[:1000])
                else:report("PASS","完整会话未捕获 JS 异常")
                browser.close()
        except Exception as e:
            report("FAIL","浏览器测试无法完整执行",str(e).splitlines()[0][:1600])
        finally:
            proc.terminate()
            try:proc.wait(timeout=8)
            except subprocess.TimeoutExpired:proc.kill();proc.wait(timeout=8)
report("NOT VERIFIED","实际客户电脑安装、全按钮、长时间使用、外部模型质量")
print("QA_UI_JSON",json.dumps(results,ensure_ascii=False))
raise SystemExit(1 if any(x["status"]=="FAIL" for x in results) else 0)
