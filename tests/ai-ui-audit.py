"""End-to-end AI UI using an isolated OpenAI-compatible protocol fixture; not a live model test."""
from pathlib import Path
import os,sys,json,tempfile,time,subprocess,urllib.request,shutil,threading,base64
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
requests=[]
class Provider(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        if self.path!="/v1/models" or self.headers.get("Authorization")!="Bearer fixture-only":
            self.send_response(401);self.end_headers();return
        self.send_response(200);self.send_header("Content-Type","application/json");self.end_headers()
        self.wfile.write(b'{"data":[{"id":"fixture-text"},{"id":"fixture-vision"}]}')
    def do_POST(self):
        if self.path!="/v1/chat/completions" or self.headers.get("Authorization")!="Bearer fixture-only":
            self.send_response(401);self.end_headers();return
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        requests.append(body)
        if body.get("stream") is not True:
            self.send_response(400);self.end_headers();return
        self.send_response(200);self.send_header("Content-Type","text/event-stream");self.end_headers()
        for text in ["核对完成。","请确认待办。"]:
            frame={"choices":[{"delta":{"content":text}}]}
            self.wfile.write(("data: "+json.dumps(frame,ensure_ascii=False)+"\n\n").encode())
            self.wfile.flush();time.sleep(.06)
        self.wfile.write(b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');self.wfile.flush()
fixture=ThreadingHTTPServer(("127.0.0.1",0),Provider)
threading.Thread(target=fixture.serve_forever,daemon=True).start()
try:
  with tempfile.TemporaryDirectory(prefix="classlens-ai-ui-") as d:
    d=Path(d);ready=d/"ready.json"; env=dict(os.environ,CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS=str(fixture.server_port))
    with (d/"server.log").open("w",encoding="utf-8") as log:
      proc=subprocess.Popen([shutil.which("node"),str(ROOT/"server/server.cjs"),"--data-dir",str(d/"data"),"--port","0","--ready-file",str(ready)],cwd=ROOT,env=env,stdin=subprocess.PIPE,stdout=log,stderr=log,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
      try:
        base=None
        for _ in range(150):
            if proc.poll() is not None:raise RuntimeError("server exited: "+(d/"server.log").read_text(encoding="utf-8",errors="replace"))
            try:
                r=json.loads(ready.read_text(encoding="utf-8"));base=r.get("url") or f'http://127.0.0.1:{r["port"]}'
                with urllib.request.urlopen(base+"/api/health",timeout=2) as res:
                    if res.status==200:break
            except Exception:base=None
            time.sleep(.1)
        assert base
        with sync_playwright() as pw:
          browser=pw.chromium.launch(channel="chrome",headless=True)
          page=browser.new_page(viewport={"width":1440,"height":1000});page.set_default_timeout(12000)
          page.goto(base,wait_until="domcontentloaded")
          page.locator("#cl-auth").wait_for(state="visible")
          for k,v in {"username":"ai-ui-admin","password":"QA-Fake-Pass!382","confirmPassword":"QA-Fake-Pass!382","gradeName":"QA-年级","displayName":"AI测试教师","organization":"测试机构","classNames":"QA-A,QA-B"}.items():
              page.locator("[name="+k+"]").fill(v)
          page.get_by_role("button",name="建立管理员账号").click()
          page.locator("body.cl-authenticated").wait_for(state="visible")
          page.locator('#sidebar [data-view="settings"]').first.click()
          settings=page.locator('.ai5-settings')
          settings.get_by_role("button",name="添加模型配置").click()
          form=settings.locator(".ai5-profile-form")
          form.get_by_label("方案名称").fill("本地协议夹具")
          form.get_by_label("API Base URL").fill(f"http://127.0.0.1:{fixture.server_port}/v1")
          form.get_by_label("API Key").fill("fixture-only")
          form.get_by_label("此接口是本机运行的模型服务").check()
          form.get_by_role("button",name="读取服务可用模型").click()
          form.get_by_text("可用模型（2）").wait_for()
          form.get_by_label("fixture-text",exact=True).check()
          form.get_by_label("fixture-vision",exact=True).check()
          form.get_by_role("button",name="添加选中模型").click()
          form.get_by_role("button",name="保存配置").click()
          settings.get_by_text("模型配置已保存。可在 AI 助手中选择。").wait_for()
          settings.get_by_role("button",name="测试连接").click()
          page.get_by_role("button",name="开始测试").click()
          settings.get_by_text("流式文本模型接口连接成功。").wait_for()
          print("PASS: first-use actual draft model discovery, saved profile and real SSE connection test")
          page.locator('#sidebar [data-view="ai-chat"]').first.click()
          root=page.locator(".ai5-chat-root")
          root.get_by_role("textbox",name="输入问题").wait_for()
          picker=root.locator('input[type="file"]')
          picker.set_input_files({"name":"lesson.txt","mimeType":"text/plain","buffer":"合成测试资料：学生均为虚构".encode()})
          root.get_by_text("lesson.txt（文本）",exact=True).wait_for()
          png=base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/gCsAAAAASUVORK5CYII=")
          picker.set_input_files({"name":"chart.png","mimeType":"image/png","buffer":png})
          root.get_by_text("chart.png（图片）",exact=True).wait_for()
          root.get_by_role("textbox",name="输入问题").fill("请依据附件给出教学建议")
          root.get_by_role("button",name="发送",exact=True).click()
          page.get_by_role("dialog").get_by_role("button",name="发送",exact=True).click()
          root.get_by_text("回答已保存。").wait_for()
          root.get_by_text("附件：lesson.txt、chart.png").wait_for()
          target=requests[-1]["messages"][-1]["content"]
          assert isinstance(target,list) and "合成测试资料" in target[0]["text"] and target[1]["type"]=="image_url" and target[1]["image_url"]["url"].startswith("data:image/jpeg;base64,")
          print("PASS: UI text/image selection -> actual request payload -> upstream stream -> persisted answer+attachment metadata")
          opts=root.locator('select[aria-label="当前对话模型"] option')
          second=opts.filter(has_text="fixture-vision").get_attribute("value")
          root.get_by_label("当前对话模型").select_option(second)
          root.get_by_role("textbox",name="输入问题").fill("继续回答")
          root.get_by_role("button",name="发送",exact=True).click()
          root.get_by_text("回答已保存。").wait_for()
          assert requests[-1]["model"]=="fixture-vision" and requests[-1]["messages"][0]["content"][1]["type"]=="image_url"
          root.get_by_role("button",name="从回答创建待办").last.click()
          dialog=page.get_by_role("dialog")
          dialog.get_by_label("待办标题").fill("合成测试待办")
          dialog.get_by_label("截止日期").fill("2027-01-10")
          dialog.get_by_role("button",name="确认创建待办").click()
          root.get_by_text("待办已创建，可在日程与待办中查看。").wait_for()
          found=page.evaluate("async()=>await (await fetch('/api/todos?scope=all&className=ALL')).json()")
          assert any(x["title"]=="合成测试待办" for x in found["todos"])
          print("PASS: answer -> reviewed task dialog -> real /api/todos -> read-back")
          page.reload(wait_until="domcontentloaded")
          page.locator("body.cl-authenticated").wait_for()
          page.locator('#sidebar [data-view="ai-chat"]').first.click()
          root.get_by_text("附件：lesson.txt、chart.png").wait_for()
          assert root.get_by_label("当前对话模型").input_value()==second
          print("PASS: persisted attachment metadata and last model restored on reload")
          browser.close()
      finally:
        proc.terminate()
        try:proc.wait(timeout=8)
        except subprocess.TimeoutExpired:proc.kill();proc.wait()
finally:
  fixture.shutdown();fixture.server_close()
print("LIVE MODEL AND EXTERNAL API TEST: NOT VERIFIED (no API credential).")

