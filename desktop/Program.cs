using System;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;
using System.Diagnostics;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;

[assembly: AssemblyTitle("ClassLens")]
[assembly: AssemblyProduct("班镜 ClassLens")]
[assembly: AssemblyDescription("教师与班主任工作台")]
[assembly: AssemblyVersion("4.9.0.0")]
[assembly: AssemblyFileVersion("4.9.0.0")]

static class Boot {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool SetDllDirectory(string path);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    static string Hash(byte[] b) { using(var sha=SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(b)).Replace("-",""); }
    static byte[] Resource(string name) { using(var input=Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) {
        if(input==null)throw new InvalidOperationException("资源缺失："+name);
        using(var m=new MemoryStream()){input.CopyTo(m);return m.ToArray();}
    }}
    static void Extract(string resource,string file) {
        byte[] content=Resource(resource);Directory.CreateDirectory(Path.GetDirectoryName(file));
        if(File.Exists(file)&&Hash(File.ReadAllBytes(file))==Hash(content))return;
        string tmp=file+"."+Guid.NewGuid().ToString("N")+".tmp";File.WriteAllBytes(tmp,content);
        if(File.Exists(file))File.Replace(tmp,file,null);else File.Move(tmp,file);
    }
    [STAThread] static int Main(string[] args) {
        bool smoke=Array.IndexOf(args,"--classlens-smoke")>=0;
        string report=Environment.GetEnvironmentVariable("CLASSLENS_SMOKE_REPORT");
        bool created;using(var guard=new Mutex(true,smoke?"Local\\ClassLensSmoke-"+Guid.NewGuid().ToString("N"):"Local\\io.github.whukkk.classlens",out created)) {
          if(!created){MessageBox.Show("班镜已经打开，请切回原窗口。","班镜 ClassLens");return 0;}
          try {
            SetProcessDPIAware();Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
            string root=smoke?Path.Combine(Path.GetTempPath(),"ClassLensSmoke-"+Guid.NewGuid().ToString("N")):Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ClassLens");
            string release=Path.Combine(root,"app-4.9.0");
            string bin=Path.Combine(release,"runtime"),site=Path.Combine(release,"site"),licenses=Path.Combine(release,"licenses");
            string core=Path.Combine(bin,"Microsoft.Web.WebView2.Core.dll");
            Extract("sdk.core",core);Extract("sdk.loader",Path.Combine(bin,"WebView2Loader.dll"));
            Extract("site.index",Path.Combine(site,"index.html"));Extract("app.png",Path.Combine(site,"icon.png"));Extract("app.ico",Path.Combine(site,"icon.ico"));
            Extract("sdk.license",Path.Combine(licenses,"WebView2-LICENSE.txt"));Extract("sdk.notice",Path.Combine(licenses,"WebView2-NOTICE.txt"));
            if(!SetDllDirectory(bin))throw new InvalidOperationException("无法加载桌面运行组件。");
            AppDomain.CurrentDomain.AssemblyResolve+=(sender,e)=>new AssemblyName(e.Name).Name=="Microsoft.Web.WebView2.Core"?Assembly.LoadFrom(core):null;
            return Run(root,site,smoke,report);
          }catch(Exception e){if(smoke&&!String.IsNullOrEmpty(report)){try{File.WriteAllText(report,new JavaScriptSerializer().Serialize(new {error=e.ToString()}));}catch{}}else MessageBox.Show("无法启动班镜。\n请确认已安装 Microsoft Edge WebView2 Runtime。\n\n"+e.Message,"班镜 ClassLens",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 1;}
        }
    }
    [MethodImpl(MethodImplOptions.NoInlining)] static int Run(string root,string site,bool smoke,string report) {
        using(var ctx=new WorkbenchContext(root,site,smoke,report)){Application.Run(ctx);return ctx.Result;}
    }
}
sealed class Splash : Form {
    readonly Image logo;readonly System.Windows.Forms.Timer pulse;int ticks;
    public Splash(string png,bool smoke) {
        logo=Image.FromFile(png);ClientSize=new Size(460,310);FormBorderStyle=FormBorderStyle.None;
        StartPosition=smoke?FormStartPosition.Manual:FormStartPosition.CenterScreen;ShowInTaskbar=false;DoubleBuffered=true;Text="班镜 ClassLens";
        if(smoke)Location=new Point(-18000,-18000);else Opacity=0;
        pulse=new System.Windows.Forms.Timer();pulse.Interval=30;pulse.Tick+=(s,e)=>{ticks++;if(!smoke&&Opacity<1)Opacity=Math.Min(1,Opacity+.12);Invalidate();};pulse.Start();
    }
    protected override void OnPaint(PaintEventArgs args) {
        var g=args.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;var r=ClientRectangle;
        using(var bg=new LinearGradientBrush(r,Color.FromArgb(212,232,249),Color.FromArgb(207,239,230),40f))g.FillRectangle(bg,r);
        using(var rounded=new GraphicsPath()){
          var box=new Rectangle(12,12,r.Width-24,r.Height-24);int rad=24;rounded.AddArc(box.X,box.Y,rad,rad,180,90);rounded.AddArc(box.Right-rad,box.Y,rad,rad,270,90);rounded.AddArc(box.Right-rad,box.Bottom-rad,rad,rad,0,90);rounded.AddArc(box.X,box.Bottom-rad,rad,rad,90,90);rounded.CloseFigure();
          using(var brush=new SolidBrush(Color.FromArgb(205,249,253,255)))g.FillPath(brush,rounded);using(var pen=new Pen(Color.White,2))g.DrawPath(pen,rounded);
        }
        g.InterpolationMode=InterpolationMode.HighQualityBicubic;g.DrawImage(logo,new Rectangle((r.Width-88)/2,49,88,88));
        using(var font=new Font("Microsoft YaHei UI",19,FontStyle.Bold))using(var ink=new SolidBrush(Color.FromArgb(21,56,78)))using(var align=new StringFormat(){Alignment=StringAlignment.Center})g.DrawString("班镜 ClassLens",font,ink,new RectangleF(0,151,r.Width,39),align);
        using(var font=new Font("Microsoft YaHei UI",10))using(var ink=new SolidBrush(Color.FromArgb(80,111,131)))using(var align=new StringFormat(){Alignment=StringAlignment.Center})g.DrawString("教师与班主任工作台 · 正在准备界面",font,ink,new RectangleF(0,199,r.Width,27),align);
        var bar=new Rectangle((r.Width-110)/2,242,110,5);using(var track=new SolidBrush(Color.FromArgb(170,203,219)))g.FillRectangle(track,bar);
        var clip=g.Clip;g.SetClip(bar);var offset=(ticks*4)%145-35;using(var brush=new SolidBrush(Color.FromArgb(42,137,167)))g.FillRectangle(brush,bar.X+offset,bar.Y,37,bar.Height);g.Clip=clip;clip.Dispose();
    }
    protected override void Dispose(bool disposing){if(disposing){pulse.Dispose();logo.Dispose();}base.Dispose(disposing);}
}
sealed class WorkbenchContext : ApplicationContext {
    const string StartUrl="https://classlens.local/index.html";
    readonly string root,site,report;readonly bool smoke;readonly Splash splash;CoreWebView2Environment env;CoreWebView2Controller controller;Form main;
    readonly List<Form> children=new List<Form>();readonly TaskCompletionSource<string> smokeDownload=new TaskCompletionSource<string>();public int Result=1;
    public WorkbenchContext(string root,string site,bool smoke,string report) {
        this.root=root;this.site=site;this.smoke=smoke;this.report=report;
        splash=new Splash(Path.Combine(site,"icon.png"),smoke);splash.Shown+=async (sender,e)=>await Open();splash.Show();
    }
    bool IsLocalReport(string uri){return String.IsNullOrEmpty(uri)||uri=="about:blank"||uri.StartsWith("blob:https://classlens.local/",StringComparison.OrdinalIgnoreCase);}
    bool IsExternalSearch(string uri){Uri u;return Uri.TryCreate(uri,UriKind.Absolute,out u)&&u.Scheme=="https"&&u.Host=="www.baidu.com"&&u.AbsolutePath=="/s"&&u.Query.Contains("wd=");}
    void LaunchSearch(string uri){if(!IsExternalSearch(uri))return;try{Process.Start(new ProcessStartInfo(uri){UseShellExecute=true});}catch{}}
    void SetPolicy(CoreWebView2 core,bool reportWindow) {
        core.Settings.AreHostObjectsAllowed=false;core.Settings.IsWebMessageEnabled=false;core.Settings.AreDevToolsEnabled=false;core.Settings.IsStatusBarEnabled=false;
        core.SetVirtualHostNameToFolderMapping("classlens.local",site,CoreWebView2HostResourceAccessKind.DenyCors);
        core.NavigationStarting+=(s,e)=>{if(reportWindow?!IsLocalReport(e.Uri):!e.Uri.StartsWith(StartUrl,StringComparison.OrdinalIgnoreCase)){e.Cancel=true;if(IsExternalSearch(e.Uri))LaunchSearch(e.Uri);}};
        core.PermissionRequested+=(s,e)=>{e.State=CoreWebView2PermissionState.Deny;};
        core.NewWindowRequested+=async (s,e)=>{
            if(IsExternalSearch(e.Uri)){e.Handled=true;LaunchSearch(e.Uri);return;}
            if(reportWindow||!IsLocalReport(e.Uri)){e.Handled=true;return;}
            var defer=e.GetDeferral();try{
                var child=new Form(){Text="班镜 · 报告预览",Size=new Size(1000,780),StartPosition=FormStartPosition.CenterScreen,Icon=new Icon(Path.Combine(site,"icon.ico"))};
                var panel=new Panel(){Dock=DockStyle.Fill};child.Controls.Add(panel);child.Show();children.Add(child);
                var c=await env.CreateCoreWebView2ControllerAsync(panel.Handle);c.Bounds=panel.ClientRectangle;c.IsVisible=true;panel.Resize+=(o,a)=>c.Bounds=panel.ClientRectangle;
                child.FormClosed+=(o,a)=>{c.Close();children.Remove(child);};SetPolicy(c.CoreWebView2,true);e.NewWindow=c.CoreWebView2;e.Handled=true;
            }catch{e.Handled=true;}finally{defer.Complete();}
        };
        core.DownloadStarting+=(s,e)=>{
            if(smoke){string exportDir=Path.Combine(root,"exports");Directory.CreateDirectory(exportDir);e.ResultFilePath=Path.Combine(exportDir,Path.GetFileName(e.ResultFilePath));e.Handled=true;var op=e.DownloadOperation;Action check=()=>{if(op.State==CoreWebView2DownloadState.Completed)smokeDownload.TrySetResult(op.ResultFilePath);else if(op.State==CoreWebView2DownloadState.Interrupted)smokeDownload.TrySetException(new InvalidOperationException("Download interrupted: "+op.InterruptReason));};op.StateChanged+=(o,args)=>check();check();return;}var defer=e.GetDeferral();try{using(var dlg=new SaveFileDialog()){dlg.Title="保存班镜文件";dlg.FileName=Path.GetFileName(e.ResultFilePath);dlg.OverwritePrompt=true;dlg.InitialDirectory=Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
                e.Handled=true;if(dlg.ShowDialog(main)==DialogResult.OK)e.ResultFilePath=dlg.FileName;else e.Cancel=true;}
            }catch{e.Cancel=true;}finally{defer.Complete();}
        };
    }
    async Task Open(){
      try{
        var started=DateTime.UtcNow;await Task.Delay(150);
        if(smoke){using(var image=new Bitmap(splash.Width,splash.Height)){splash.DrawToBitmap(image,new Rectangle(0,0,splash.Width,splash.Height));image.Save(Path.Combine(root,"splash.png"),System.Drawing.Imaging.ImageFormat.Png);}}
        main=new Form(){Text="班镜 ClassLens",Size=new Size(1440,900),MinimumSize=new Size(500,500),StartPosition=smoke?FormStartPosition.Manual:FormStartPosition.CenterScreen,Icon=new Icon(Path.Combine(site,"icon.ico")),ShowInTaskbar=false,Opacity=smoke?1:0,BackColor=Color.FromArgb(225,239,249)};
        if(smoke)main.Location=new Point(-20000,-20000);
        var surface=new Panel(){Dock=DockStyle.Fill,BackColor=main.BackColor};main.Controls.Add(surface);main.FormClosed+=(s,e)=>{try{if(controller!=null)controller.Close();}catch{}foreach(var child in children.ToArray())child.Close();ExitThread();};main.Show();
        env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(root,"WebView2"));
        controller=await env.CreateCoreWebView2ControllerAsync(surface.Handle);controller.Bounds=surface.ClientRectangle;controller.IsVisible=true;surface.Resize+=(s,e)=>{if(controller!=null)controller.Bounds=surface.ClientRectangle;};
        var core=controller.CoreWebView2;SetPolicy(core,false);
        var done=new TaskCompletionSource<bool>();EventHandler<CoreWebView2NavigationCompletedEventArgs> handler=(s,e)=>done.TrySetResult(e.IsSuccess);core.NavigationCompleted+=handler;core.Navigate(StartUrl);
        if(await Task.WhenAny(done.Task,Task.Delay(20000))!=done.Task||!done.Task.Result)throw new InvalidOperationException("本地工作台尚未完成加载。");
        core.NavigationCompleted-=handler;var remaining=1250-(int)(DateTime.UtcNow-started).TotalMilliseconds;if(remaining>0)await Task.Delay(remaining);
        if(!smoke){main.ShowInTaskbar=true;main.Opacity=1;main.WindowState=FormWindowState.Normal;main.Activate();}
        splash.Close();Result=0;
        if(smoke){
            await Task.Delay(2000);
            string json=await core.ExecuteScriptAsync("({title:document.title,loaded:!!window.app,chart:!!document.querySelector('svg.v47-trend'),replay:!!document.querySelector('.v48-chart-replay'),origin:location.origin})");
            using(var output=File.Create(Path.Combine(root,"desktop.png")))await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,output);
            await core.ExecuteScriptAsync("window.app.navigate('settings')");await Task.Delay(700);
            string models=await core.ExecuteScriptAsync("({candidate:!!document.querySelector('#v50-add-models'),modelList:!!document.querySelector('#v50-profile-select')})");
            var serializer=new JavaScriptSerializer();var data=(Dictionary<string,object>)serializer.DeserializeObject(json);data["models"]=serializer.DeserializeObject(models);data["runtime"]=env.BrowserVersionString;data["reportDir"]=root;
            await core.ExecuteScriptAsync("window.app.navigate('class-analysis')");await Task.Delay(700);
            await core.ExecuteScriptAsync("Array.from(document.querySelectorAll('#page-root button')).find(x=>x.textContent.trim()==='导出成绩分析').click()");await Task.Delay(450);
            await core.ExecuteScriptAsync("Array.from(document.querySelectorAll('dialog[open] button')).find(x=>x.textContent.includes('Excel 工作簿')).click()");await Task.Delay(250);
            await core.ExecuteScriptAsync("Array.from(document.querySelectorAll('dialog[open] button')).find(x=>x.textContent.trim()==='确认导出').click()");
            string found=null;if(await Task.WhenAny(smokeDownload.Task,Task.Delay(18000))==smokeDownload.Task){found=await smokeDownload.Task;await Task.Delay(300);if(!File.Exists(found)||new FileInfo(found).Length==0)found=null;}
            data["excelExport"]=found!=null;data["excelFile"]=found;
            Result=(data["loaded"].Equals(true)&&data["chart"].Equals(true)&&data["replay"].Equals(false)&&models.Contains("true")&&found!=null)?0:2;
            if(!String.IsNullOrEmpty(report))File.WriteAllText(report,serializer.Serialize(data));main.Close();
        }
      }catch(Exception error){Result=1;if(smoke&&!String.IsNullOrEmpty(report)){try{File.WriteAllText(report,new JavaScriptSerializer().Serialize(new{error=error.ToString()}));}catch{}}else MessageBox.Show("班镜启动失败，请确认 Microsoft Edge WebView2 Runtime 已安装。\n\n"+error.Message,"班镜 ClassLens",MessageBoxButtons.OK,MessageBoxIcon.Warning);if(main!=null&&!main.IsDisposed)main.Close();if(!splash.IsDisposed)splash.Close();ExitThread();}
    }
}
