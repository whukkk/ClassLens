using System;
using System.IO;
using System.Net;
using System.Text;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.RegularExpressions;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;
using System.Collections.Generic;
using System.Linq;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;

[assembly: AssemblyTitle("ClassLens")]
[assembly: AssemblyProduct("班镜 ClassLens")]
[assembly: AssemblyDescription("教师与班主任工作台")]
[assembly: AssemblyVersion("0.0.7.0")]
[assembly: AssemblyFileVersion("0.0.7.0")]

static class Boot {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool SetDllDirectory(string path);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    // Reject relative/non-local paths and links on all existing path components.
    public static string CheckedPath(string path) {
        if(String.IsNullOrWhiteSpace(path)||!Regex.IsMatch(path,@"^[A-Za-z]:\\"))throw new InvalidOperationException("应用目录必须是本机的完整路径。");
        string full=Path.GetFullPath(path),ancestor=full;
        while(!String.IsNullOrEmpty(ancestor)){
            try{if((File.GetAttributes(ancestor)&FileAttributes.ReparsePoint)!=0)throw new InvalidOperationException("应用目录不支持联接点或符号链接。");}
            catch(FileNotFoundException){}catch(DirectoryNotFoundException){}
            ancestor=Path.GetDirectoryName(ancestor);
        }
        return full;
    }
    static SecurityIdentifier CurrentSid(){using(var identity=WindowsIdentity.GetCurrent()){return identity.User;}}
    static bool TrustedSid(SecurityIdentifier sid,SecurityIdentifier owner){return sid.Equals(owner)||sid.IsWellKnown(WellKnownSidType.LocalSystemSid)||sid.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid);}
    static void EnsurePrivateRoot(string root) {
        root=CheckedPath(root);var current=CurrentSid();
        if(!Directory.Exists(root)){
            var acl=new DirectorySecurity();acl.SetOwner(current);acl.SetAccessRuleProtection(true,false);
            foreach(var sid in new[]{current,new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null),new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null)})
                acl.AddAccessRule(new FileSystemAccessRule(sid,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
            Directory.CreateDirectory(root,acl);
        }
        CheckedPath(root);
        // Do not silently rewrite an existing customer's ACL.
        var existing=Directory.GetAccessControl(root,AccessControlSections.Owner|AccessControlSections.Access);
        var owner=(SecurityIdentifier)existing.GetOwner(typeof(SecurityIdentifier));
        if(!TrustedSid(owner,current))throw new UnauthorizedAccessException("应用数据目录不属于当前账户。");
        foreach(FileSystemAccessRule rule in existing.GetAccessRules(true,true,typeof(SecurityIdentifier))){
            if(rule.AccessControlType==AccessControlType.Allow&&!TrustedSid((SecurityIdentifier)rule.IdentityReference,current))
                throw new UnauthorizedAccessException("应用数据目录权限不安全。");
        }
    }
    static string SmokeReportPath(string requested) {
        if(String.IsNullOrEmpty(requested))return null;
        string report=CheckedPath(requested),temp=CheckedPath(Path.GetTempPath()).TrimEnd('\\'),parent=Path.GetDirectoryName(report);
        if(Path.GetFileName(report)!="smoke-report.json"||!Regex.IsMatch(Path.GetFileName(parent),@"^ClassLens V5 Fresh [0-9a-fA-F]{32}$")||
          !String.Equals(Path.GetDirectoryName(parent),temp,StringComparison.OrdinalIgnoreCase)||!Directory.Exists(parent)||File.Exists(report)||Directory.Exists(report))
          throw new InvalidOperationException("验收报告必须写入本次独立测试目录的新文件。");
        return report;
    }
    public static void WriteSmokeReport(string report,object value) {
        if(String.IsNullOrEmpty(report))return;
        report=SmokeReportPath(report);
        using(var f=new FileStream(report,FileMode.CreateNew,FileAccess.Write,FileShare.None))
        using(var w=new StreamWriter(f,new UTF8Encoding(false)))w.Write(new JavaScriptSerializer().Serialize(value));
    }
    static string RelativePath(string value){
        string relative=value.Replace('\\','/');
        foreach(string part in relative.Split('/')){
            if(String.IsNullOrEmpty(part)||part.EndsWith(".")||part.EndsWith(" ")||
               part.IndexOfAny(Path.GetInvalidFileNameChars())>=0||
               Regex.IsMatch(part,@"^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)",RegexOptions.IgnoreCase))
               throw new InvalidDataException("应用文件校验路径不正确。");
        }
        return relative;
    }
    static void VerifyPackage(string package){
        // The installer verifies the whole archive. The portable/installed launcher
        // also verifies executable runtime assets before starting Node or WebView2.
        // This detects accidental corruption; it does not replace digital signing
        // or the externally published ZIP checksum.
        string manifest=CheckedPath(Path.Combine(package,"SHA256SUMS.txt"));
        if(!File.Exists(manifest))throw new FileNotFoundException("应用目录缺少校验清单，请重新解压完整发行包。");
        var entries=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach(string line in File.ReadAllLines(manifest,Encoding.UTF8)){
            var match=Regex.Match(line,@"^([0-9a-fA-F]{64})  (.+)$");
            if(!match.Success)throw new InvalidDataException("应用文件校验清单不正确。");
            string rel=RelativePath(match.Groups[2].Value);
            if(rel.StartsWith("/")||rel.Contains(":")||Regex.IsMatch(rel,@"(^|/)\.\.?(/|$)")||
               rel.Equals("SHA256SUMS.txt",StringComparison.OrdinalIgnoreCase)||entries.ContainsKey(rel))throw new InvalidDataException("应用文件校验路径不正确。");
            entries.Add(rel,match.Groups[1].Value);
        }
        foreach(var rel in new[]{"ClassLens.exe","runtime/node.exe","server/server.cjs","server/schema.sql","server/auth.cjs","server/preferences.cjs","server/ai.cjs","server/ai-office.cjs","server/ai-tools.cjs","server/business.cjs","server/business-legacy.cjs","server/business-store.cjs","server/database.cjs","server/report-ooxml.cjs","public/index.html","public/business-ui.js","public/ai-ui.js","public/ai-ui.css","public/classlens-glass.js","public/classlens-glass.css","public/auth-ui.css","public/auth-campus.svg","public/grade-glass.css","public/legacy-content-cards.css","licenses/Node-v22.22.0-LICENSE.txt","licenses/WebView2-SDK-LICENSE.txt","licenses/WebView2-SDK-NOTICE.txt","prerequisites/MicrosoftEdgeWebview2Setup.exe"}){
            if(!entries.ContainsKey(rel))throw new FileNotFoundException("应用目录不完整，请重新解压完整发行包。");
        }
        // Runtime directories must not contain unlisted files: Node can resolve an
        // unexpected package.json or module even if all listed files still hash correctly.
        foreach(var dir in new[]{"runtime","server","public","licenses","prerequisites"}){
            var pending=new Stack<string>();pending.Push(CheckedPath(Path.Combine(package,dir)));
            while(pending.Count>0){
                string current=CheckedPath(pending.Pop());
                foreach(string child in Directory.EnumerateFileSystemEntries(current)){
                    string actual=CheckedPath(child);
                    if(Directory.Exists(actual)){pending.Push(actual);continue;}
                    string relative=actual.Substring(package.TrimEnd('\\').Length+1).Replace('\\','/');
                    if(!entries.ContainsKey(relative))throw new InvalidDataException("应用目录存在未校验的运行文件，请重新解压完整发行包。");
                }
            }
        }
        foreach(var entry in entries){
            string rel=entry.Key;
            if(!(rel.Equals("ClassLens.exe",StringComparison.OrdinalIgnoreCase)||rel.StartsWith("runtime/",StringComparison.OrdinalIgnoreCase)||
              rel.StartsWith("server/",StringComparison.OrdinalIgnoreCase)||rel.StartsWith("public/",StringComparison.OrdinalIgnoreCase)||
              rel.StartsWith("prerequisites/",StringComparison.OrdinalIgnoreCase)||rel.StartsWith("licenses/",StringComparison.OrdinalIgnoreCase)))continue;
            string file=CheckedPath(Path.Combine(package,rel.Replace('/','\\')));
            if(!file.StartsWith(package.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase)||!File.Exists(file)||new FileInfo(file).Length==0)
              throw new FileNotFoundException("应用文件不完整，请重新解压完整发行包。");
            using(var input=File.OpenRead(file))using(var sha=SHA256.Create()){
                string actual=BitConverter.ToString(sha.ComputeHash(input)).Replace("-","");
                if(!String.Equals(actual,entry.Value,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("应用文件校验失败，请重新下载安装包。");
            }
        }
    }

    static string Hash(byte[] b) { using(var sha=SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(b)).Replace("-",""); }
    static byte[] Resource(string name) { using(var input=Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) {
        if(input==null)throw new InvalidOperationException("缺少应用组件："+name);
        using(var m=new MemoryStream()){input.CopyTo(m);return m.ToArray();}
    }}
    static void Extract(string resource,string file) {
        file=CheckedPath(file);byte[] content=Resource(resource);Directory.CreateDirectory(Path.GetDirectoryName(file));CheckedPath(file);
        if(File.Exists(file)&&Hash(File.ReadAllBytes(file))==Hash(content))return;
        string tmp=file+"."+Guid.NewGuid().ToString("N")+".tmp";using(var stream=new FileStream(tmp,FileMode.CreateNew,FileAccess.Write,FileShare.None))stream.Write(content,0,content.Length);
        if(File.Exists(file))File.Replace(tmp,file,null);else File.Move(tmp,file);
    }
    // Visible, isolated acceptance window. The path is intentionally restricted to a
    // uniquely named immediate child of the user's Temp directory, never customer data.
    static string WindowQaRoot(string[] args) {
        if(args.Length!=2||args[0]!="--classlens-window-qa")throw new InvalidOperationException("独立验收参数无效。");
        string root=CheckedPath(args[1]).TrimEnd('\\'),temp=CheckedPath(Path.GetTempPath()).TrimEnd('\\');
        if(!String.Equals(Path.GetDirectoryName(root),temp,StringComparison.OrdinalIgnoreCase)||
           !Regex.IsMatch(Path.GetFileName(root),@"^ClassLensV5WindowQA-[0-9a-fA-F]{32}$"))
            throw new InvalidOperationException("独立验收必须使用临时数据目录。");
        return root;
    }
    public static string RecoveryText(Exception error) {
        if(error is BackendStartupException)return error.Message;
        if(error is InvalidDataException)
            return "班镜的应用文件或启动信息校验失败。请重新下载安装包并完整解压，不要覆盖或删除原数据目录。";
        if(error is UnauthorizedAccessException||error is System.Security.SecurityException)
            return "班镜无法读取或保护本机数据。请使用原 Windows 用户账户启动，并确认应用及数据目录的访问权限。请勿删除原数据目录。";
        if(error is FileNotFoundException||error is DirectoryNotFoundException)
            return "班镜的应用文件或运行环境不完整。请完整解压发行包，并确认 Microsoft Edge WebView2 Runtime 已安装。";
        if(error is TimeoutException)
            return "本机服务启动超时。请关闭后重新打开班镜；若仍失败，请联系维护人员。";
        return "请确认应用文件完整，Microsoft Edge WebView2 Runtime 已安装。若仍无法启动，请重新解压发行包或联系软件维护人员。";
    }
    static void ActivateExisting(string name) {
        for(int attempt=0;attempt<30;attempt++){
            try{using(var signal=EventWaitHandle.OpenExisting(name)){signal.Set();return;}}
            catch(WaitHandleCannotBeOpenedException){Thread.Sleep(100);}
            catch(UnauthorizedAccessException){break;}
        }
        MessageBox.Show("班镜可能仍在启动。请稍候，或从右下角通知区域打开班镜。","班镜 ClassLens",MessageBoxButtons.OK,MessageBoxIcon.Information);
    }
    [STAThread] static int Main(string[] args) {
        bool smoke=Array.IndexOf(args,"--classlens-smoke")>=0,windowQa=Array.IndexOf(args,"--classlens-window-qa")>=0;
        string qaRoot=null;
        try{if(windowQa){if(smoke)throw new InvalidOperationException("验收参数不可混用。");qaRoot=WindowQaRoot(args);}}
        catch(Exception e){MessageBox.Show(RecoveryText(e),"班镜 ClassLens",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 1;}
        string requestedReport=smoke?Environment.GetEnvironmentVariable("CLASSLENS_SMOKE_REPORT"):null;string report=null;
        string mutexName=smoke?"Local\\ClassLensV5Smoke-"+Guid.NewGuid().ToString("N"):windowQa?"Local\\ClassLensV5WindowQA-"+Path.GetFileName(qaRoot):"Local\\io.github.whukkk.classlens.v5";
        string activationName=mutexName+".activate";
        bool created;using(var guard=new Mutex(true,mutexName,out created)) {
          if(!created){ActivateExisting(activationName);return 0;}
          try { using(var activation=new EventWaitHandle(false,EventResetMode.AutoReset,activationName)){
            SetProcessDPIAware();Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
            if(smoke)report=SmokeReportPath(requestedReport);
            string package=CheckedPath(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location));VerifyPackage(package);
            string baseDir=CheckedPath(smoke||windowQa?Path.GetTempPath():Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
            if(!Directory.Exists(baseDir))throw new DirectoryNotFoundException("找不到本机应用数据目录。");
            string root=windowQa?qaRoot:Path.Combine(baseDir,smoke?"ClassLensV5Smoke-"+Guid.NewGuid().ToString("N"):"ClassLensV5");
            EnsurePrivateRoot(root);
            foreach(var rel in new[]{"classlens.sqlite3","classlens.sqlite3-wal","classlens.sqlite3-shm","ai.sqlite3","ai.sqlite3-wal","ai.sqlite3-shm","events.sqlite3","events.sqlite3-wal","events.sqlite3-shm","server.lock","server-guard.sqlite3","server-guard.sqlite3-journal","server-guard.sqlite3-wal","server-guard.sqlite3-shm",".classlens-managed","model-master-key.dpapi","model-master-key","launch","WebView2","desktop-0.0.4","desktop-0.0.5","desktop-0.0.6","desktop-0.0.7","personal-offline"})CheckedPath(Path.Combine(root,rel));
            string release=Path.Combine(root,"desktop-0.0.7");
            string bin=Path.Combine(release,"runtime"),assets=Path.Combine(release,"assets"),licenses=Path.Combine(release,"licenses");
            string core=Path.Combine(bin,"Microsoft.Web.WebView2.Core.dll");
            Extract("sdk.core",core);Extract("sdk.loader",Path.Combine(bin,"WebView2Loader.dll"));
            Extract("app.png",Path.Combine(assets,"icon.png"));Extract("app.ico",Path.Combine(assets,"icon.ico"));
            Extract("sdk.license",Path.Combine(licenses,"WebView2-LICENSE.txt"));Extract("sdk.notice",Path.Combine(licenses,"WebView2-NOTICE.txt"));
            if(!SetDllDirectory(bin))throw new InvalidOperationException("无法加载桌面运行组件。");
            AppDomain.CurrentDomain.AssemblyResolve+=(sender,e)=>new AssemblyName(e.Name).Name=="Microsoft.Web.WebView2.Core"?Assembly.LoadFrom(core):null;
            return Run(root,package,assets,smoke,report,windowQa,activation);
          }}catch(Exception e){if(smoke){try{WriteSmokeReport(report,new {error=e.Message});}catch{}}else MessageBox.Show("无法启动班镜。\n"+RecoveryText(e),"班镜 ClassLens",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 1;}
        }
    }
    [MethodImpl(MethodImplOptions.NoInlining)] static int Run(string root,string package,string assets,bool smoke,string report,bool windowQa,EventWaitHandle activation) {
        using(var ctx=new WorkbenchContext(root,package,assets,smoke,report,windowQa,activation)){Application.Run(ctx);return ctx.Result;}
    }
}

// Kill-on-job-close ensures no orphaned child server if the native host crashes.
// Only the child started by this launcher is ever assigned to this private job.
sealed class ChildJob : IDisposable {
    IntPtr handle;
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimitInfo {
      public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
      public uint LimitFlags;
      public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
      public uint ActiveProcessLimit;
      public UIntPtr Affinity;
      public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters {
      public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimitInfo {
      public BasicLimitInfo BasicLimitInformation;
      public IoCounters IoInfo;
      public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs,string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int cls,IntPtr ptr,uint len);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    public ChildJob() {
      handle=CreateJobObject(IntPtr.Zero,null);
      if(handle==IntPtr.Zero)return;
      var info=new ExtendedLimitInfo();info.BasicLimitInformation.LimitFlags=0x2000;
      int size=Marshal.SizeOf(typeof(ExtendedLimitInfo));IntPtr ptr=Marshal.AllocHGlobal(size);
      try {Marshal.StructureToPtr(info,ptr,false);if(!SetInformationJobObject(handle,9,ptr,(uint)size)){Dispose();}}
      finally {Marshal.FreeHGlobal(ptr);}
    }
    public bool Assign(Process child){return handle!=IntPtr.Zero&&AssignProcessToJobObject(handle,child.Handle);}
    public bool Active {get{return handle!=IntPtr.Zero;}}
    public void Dispose(){if(handle!=IntPtr.Zero){CloseHandle(handle);handle=IntPtr.Zero;}}
}
// Only fixed, known diagnostic strings can reach the UI; raw stderr is never
// displayed or written to disk, because upstream errors may include paths/secrets.
sealed class BackendStartupException : Exception {
    public BackendStartupException(string message):base(message){}
}
sealed class Backend : IDisposable {
    readonly string package,root;
    readonly CancellationTokenSource cts=new CancellationTokenSource();
    string readyFile;
    string startupHint;
    volatile bool stderrClosed;
    public static string StartupHint(string line){
        if(String.IsNullOrEmpty(line)||!Regex.IsMatch(line,@"^\s*(?:Error|[A-Za-z]+Error):\s"))return null; // Ignore Node source/stack lines with multiple possible messages.
        if(line.Contains("此数据目录已有运行中的班镜服务"))return "本机数据正在被其他班镜服务使用。请先正常关闭原窗口，再重新启动。";
        if(line.Contains("数据目录锁无效"))return "本机数据目录锁异常。仅在维护人员确认所有班镜窗口及后台服务完全退出后，将数据目录内 server.lock 重命名为 server.lock.bak 再重试；勿删除数据库或密钥文件。";
        if(line.Contains("模型主密钥缺失"))return "本机数据的模型主密钥缺失。请恢复完整的原账户数据备份，勿重新初始化或删除数据。";
        if(line.Contains("无法解锁本机模型密钥")||line.Contains("模型主密钥长度无效")||line.Contains("模型主密钥文件权限"))return "无法读取或解锁本机模型密钥。请使用原 Windows 账户启动，或联系维护人员恢复原密钥。";
        if(line.Contains("数据由更高版本班镜创建"))return "本机数据由更高版本班镜创建。请使用相应的新版本；勿直接降级打开。";
        if(line.Contains("账号授权表缺失"))return "本机账号授权数据不完整。请恢复一致的完整数据库备份并联系维护人员。";
        if(line.Contains("数据目录的访问权限")||line.Contains("升级备份访问权限")||line.Contains("数据目录权限"))return "本机数据目录访问权限无法验证。请使用原 Windows 账户，不要强制修改权限，联系维护人员。";
        return null;
    }
    Process child; ChildJob job;
    public Uri Origin{get;private set;}
    public bool Disposing{get;private set;}
    public int Pid {get{return child.Id;}}
    public bool JobActive {get{return job!=null&&job.Active;}}
    public long WorkingSet {get{try{child.Refresh();return child.WorkingSet64;}catch{return 0;}}}
    public event Action Exited;
    public string SetupToken{get;private set;}
    public Backend(string package,string root){this.package=package;this.root=root;var b=new byte[32];using(var rng=RandomNumberGenerator.Create())rng.GetBytes(b);SetupToken=BitConverter.ToString(b).Replace("-","").ToLowerInvariant();}
    static string Quote(string s){return "\""+s.Replace("\"","\\\"")+"\"";}
    static string ReadLocal(Uri url) {
      var req=(HttpWebRequest)WebRequest.Create(url);req.Proxy=null;req.AllowAutoRedirect=false;req.Timeout=3000;req.ReadWriteTimeout=3000;req.KeepAlive=false;
      using(var res=(HttpWebResponse)req.GetResponse()) {
        if(res.StatusCode!=HttpStatusCode.OK)throw new InvalidOperationException("本地服务响应异常。");
        using(var reader=new StreamReader(res.GetResponseStream())) {var b=new char[16385];int pos=0,n;while(pos<b.Length&&(n=reader.Read(b,pos,b.Length-pos))!=0)pos+=n;if(pos==b.Length)throw new InvalidOperationException("本地服务响应过长。");return new string(b,0,pos);}
      }
    }
    public string Request(string path){return ReadLocal(new Uri(Origin,path));}
    public async Task Start(){
      string exe=Path.Combine(package,"runtime","node.exe"), script=Path.Combine(package,"server","server.cjs");
      if(!File.Exists(exe)||!File.Exists(script))throw new FileNotFoundException("应用目录不完整，请解压整个发行包后再打开。");
      string run=Boot.CheckedPath(Path.Combine(root,"launch"));Directory.CreateDirectory(run);Boot.CheckedPath(run);
      readyFile=Path.Combine(run,"ready-"+Guid.NewGuid().ToString("N")+".json");
      var psi=new ProcessStartInfo(exe,"--no-warnings "+Quote(script)+" --data-dir "+Quote(root)+" --parent-owned --port 0 --ready-file "+Quote(readyFile)){
        WorkingDirectory=package,UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardErrorEncoding=Encoding.UTF8
      };
      // Prevent unrelated user-shell Node options from injecting code into the bundled backend.
      psi.EnvironmentVariables.Remove("NODE_PATH");psi.EnvironmentVariables.Remove("NODE_OPTIONS");psi.EnvironmentVariables.Remove("NODE_TLS_REJECT_UNAUTHORIZED");psi.EnvironmentVariables["CLASSLENS_SETUP_TOKEN"]=SetupToken;
      child=new Process(){StartInfo=psi,EnableRaisingEvents=true};
      child.OutputDataReceived+=(s,e)=>{};
      child.ErrorDataReceived+=(s,e)=>{if(e.Data==null){stderrClosed=true;return;}string hint=StartupHint(e.Data);if(hint!=null)Interlocked.CompareExchange(ref startupHint,hint,null);};
      child.Exited+=(s,e)=>{if(!Disposing){var handler=Exited;if(handler!=null)handler();}};
      job=new ChildJob();
      if(!job.Active)throw new InvalidOperationException("无法建立后台服务的生命周期保护，请关闭后重试。");
      if(!child.Start())throw new InvalidOperationException("无法启动后台服务。");
      if(!job.Assign(child)){try{child.Kill();child.WaitForExit(3000);}catch{}throw new InvalidOperationException("无法保护后台服务的生命周期，请关闭后重试。");}
      if(!job.Active)throw new InvalidOperationException("无法建立后台服务的生命周期保护，请关闭后重试。");
      child.BeginOutputReadLine();child.BeginErrorReadLine();
      var limit=DateTime.UtcNow.AddSeconds(45);
      while(DateTime.UtcNow<limit&&!cts.IsCancellationRequested) {
        if(child.HasExited){
          for(int i=0;i<25&&!stderrClosed;i++)await Task.Delay(20); // bounded stderr flush
          throw new BackendStartupException(Volatile.Read(ref startupHint)??"本机后台服务提前退出。请先确认数据目录权限和旧版是否已正常关闭，再联系维护人员。请勿删除原数据。");
        }
        if(File.Exists(readyFile)) {
          try {
            var data=(Dictionary<string,object>)new JavaScriptSerializer().DeserializeObject(File.ReadAllText(readyFile));
            Uri uri;int pid=Convert.ToInt32(data["pid"]),port=Convert.ToInt32(data["port"]);
            if(pid!=child.Id||!Uri.TryCreate(Convert.ToString(data["url"]),UriKind.Absolute,out uri)||uri.Scheme!="http"||uri.Host!="127.0.0.1"||uri.Port!=port||port<1024||!String.IsNullOrEmpty(uri.UserInfo)||uri.AbsolutePath!="/"||!String.IsNullOrEmpty(uri.Query)||!String.IsNullOrEmpty(uri.Fragment))
              throw new InvalidDataException("后台服务启动信息不正确。");
            await Task.Run(()=>ReadLocal(new Uri(uri,"/api/health")));
            Origin=new Uri(uri.GetLeftPart(UriPartial.Authority)+"/");return;
          } catch(InvalidDataException){throw;} catch{}
        }
        await Task.Delay(200,cts.Token);
      }
      throw new TimeoutException("后台服务启动超时，请重新打开班镜。");
    }
    public void Dispose(){
      if(Disposing)return;Disposing=true;cts.Cancel();
      if(child!=null){try{if(!child.HasExited){child.StandardInput.WriteLine("shutdown");child.StandardInput.Flush();child.StandardInput.Close();if(!child.WaitForExit(5500)){child.Kill();child.WaitForExit(3000);}}}catch{try{if(!child.HasExited)child.Kill();}catch{}}}
      if(job!=null)job.Dispose();if(child!=null)child.Dispose();
      if(!String.IsNullOrEmpty(readyFile)){try{if(File.Exists(readyFile))File.Delete(readyFile);}catch{}}
      cts.Dispose();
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
    readonly string root,package,assets,report;readonly bool smoke,windowQa;readonly EventWaitHandle activation;readonly Splash splash;
    CoreWebView2Environment env;CoreWebView2Controller controller;Form main;Panel surface;Backend backend;bool shuttingDown,mainReady,hostFailureShown;
    NotifyIcon tray;ContextMenuStrip trayMenu;Icon trayGraphic;System.Windows.Forms.Timer activationTimer;
    readonly List<Form> children=new List<Form>();
    public int Result=1;
    public WorkbenchContext(string root,string package,string assets,bool smoke,string report,bool windowQa,EventWaitHandle activation) {
        this.root=root;this.package=package;this.assets=assets;this.smoke=smoke;this.report=report;this.windowQa=windowQa;this.activation=activation;
        splash=new Splash(Path.Combine(assets,"icon.png"),smoke);
        if(!smoke)CreateTray();
        splash.Shown+=async (sender,e)=>await Open();splash.Show();
    }
    void CreateTray(){
        trayGraphic=new Icon(Path.Combine(assets,"icon.ico"));trayMenu=new ContextMenuStrip();
        var open=new ToolStripMenuItem("打开班镜");open.Click+=(s,e)=>RestoreWindow();
        var exit=new ToolStripMenuItem("退出班镜");exit.Click+=(s,e)=>ExitFromTray();
        trayMenu.Items.Add(open);trayMenu.Items.Add(new ToolStripSeparator());trayMenu.Items.Add(exit);
        tray=new NotifyIcon(){Icon=trayGraphic,Visible=true,Text=windowQa?"班镜 ClassLens（独立验收）":"班镜 ClassLens",ContextMenuStrip=trayMenu};
        tray.DoubleClick+=(s,e)=>RestoreWindow();
        activationTimer=new System.Windows.Forms.Timer(){Interval=120};
        activationTimer.Tick+=(s,e)=>{if(activation.WaitOne(0))RestoreWindow();};activationTimer.Start();
    }
    void WriteWindowQaState(string stage){
        if(!windowQa)return;
        try{
            var data=new {stage=stage,launcherPid=Process.GetCurrentProcess().Id,
                backendPid=backend==null?(int?)null:backend.Pid,
                origin=backend==null||backend.Origin==null?null:backend.Origin.AbsoluteUri,
                trayVisible=tray!=null&&tray.Visible,mainVisible=main!=null&&!main.IsDisposed&&main.Visible,
                mainHandle=main==null||main.IsDisposed?0:main.Handle.ToInt64()};
            File.WriteAllText(Boot.CheckedPath(Path.Combine(root,"window-qa-state.json")),new JavaScriptSerializer().Serialize(data),new UTF8Encoding(false));
        }catch{}
    }
    void RestoreWindow(){
        if(shuttingDown)return;
        if(!mainReady||main==null||main.IsDisposed){
            if(!splash.IsDisposed){splash.Show();splash.Activate();}
            return;
        }
        if(main.WindowState==FormWindowState.Minimized)main.WindowState=FormWindowState.Normal;
        if(!main.Visible)main.Show();
        if(!Screen.AllScreens.Any(s=>s.WorkingArea.IntersectsWith(main.Bounds)))main.Location=new Point(Screen.PrimaryScreen.WorkingArea.Left+20,Screen.PrimaryScreen.WorkingArea.Top+20);
        main.Activate();main.BringToFront();LayoutController();WriteWindowQaState("restored");
    }
    void ExitFromTray(){
        if(shuttingDown)return;Result=0;
        if(main!=null&&!main.IsDisposed){main.Close();return;}
        CloseAll();if(!splash.IsDisposed)splash.Close();ExitThread();
    }
    bool IsLocal(string uri) {
        Uri u;return backend!=null&&backend.Origin!=null&&Uri.TryCreate(uri,UriKind.Absolute,out u)&&u.Scheme=="http"&&u.Host=="127.0.0.1"&&u.Port==backend.Origin.Port&&String.IsNullOrEmpty(u.UserInfo);
    }
    bool IsLocalBlob(string uri){return !String.IsNullOrEmpty(uri)&&uri.StartsWith("blob:"+backend.Origin.GetLeftPart(UriPartial.Authority)+"/",StringComparison.OrdinalIgnoreCase);}
    bool IsLocalReport(string uri){return String.IsNullOrEmpty(uri)||uri=="about:blank"||IsLocalBlob(uri)||IsLocal(uri);}
    bool IsExternalSearch(string uri){Uri u;return Uri.TryCreate(uri,UriKind.Absolute,out u)&&u.Scheme=="https"&&u.Host=="www.baidu.com"&&u.IsDefaultPort&&u.AbsolutePath=="/s"&&String.IsNullOrEmpty(u.UserInfo)&&u.Query.Contains("wd=");}
    static bool IsSafeExternalHttps(string uri, out Uri result){
        return Uri.TryCreate(uri,UriKind.Absolute,out result)&&result.Scheme=="https"&&
            !String.IsNullOrEmpty(result.Host)&&String.IsNullOrEmpty(result.UserInfo)&&
            !result.IsLoopback&&result.HostNameType!=UriHostNameType.Unknown;
    }
    void LaunchExternal(string uri){
        Uri u;
        if(!IsSafeExternalHttps(uri,out u)){
            if(!smoke&&Uri.TryCreate(uri,UriKind.Absolute,out u)&&u.Scheme=="http")
                MessageBox.Show(main,"此链接使用不安全的 HTTP 地址，已阻止。请向资源提供者索取 HTTPS 地址。","班镜 ClassLens",MessageBoxButtons.OK,MessageBoxIcon.Information);
            return;
        }
        if(smoke)return;
        if(!IsExternalSearch(uri)&&MessageBox.Show(main,"将在系统浏览器打开外部网站：\n"+u.IdnHost+"\n请确认来源可信。是否继续？","打开外部链接",MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK)return;
        try{Process.Start(new ProcessStartInfo(u.AbsoluteUri){UseShellExecute=true});}
        catch{MessageBox.Show(main,"无法打开系统浏览器。请检查默认浏览器设置。","班镜 ClassLens",MessageBoxButtons.OK,MessageBoxIcon.Warning);}
    }
    void ScheduleHostFailure(){
      if(shuttingDown||hostFailureShown||main==null||main.IsDisposed)return;hostFailureShown=true;
      try{main.BeginInvoke(new Action(()=>{
        if(shuttingDown||main.IsDisposed)return;
        if(!smoke)MessageBox.Show(main,"显示组件暂时无法继续工作。请关闭后重新打开班镜，已经保存的数据不会丢失。","班镜 ClassLens",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        Result=1;main.Close();
      }));}catch{}
    }
    void LayoutController(){
      if(shuttingDown||controller==null||surface==null||surface.IsDisposed)return;
      try{
        controller.Bounds=surface.ClientRectangle;
        controller.IsVisible=main!=null&&main.Visible;
        controller.NotifyParentWindowPositionChanged();
      }catch(ObjectDisposedException){ScheduleHostFailure();}
       catch(InvalidOperationException){ScheduleHostFailure();}
       catch(COMException){ScheduleHostFailure();}
    }
    void SetPolicy(CoreWebView2 core,bool reportWindow) {
        core.Settings.AreHostObjectsAllowed=false;core.Settings.IsWebMessageEnabled=false;core.Settings.AreDevToolsEnabled=false;core.Settings.IsStatusBarEnabled=false;
        core.Settings.AreDefaultContextMenusEnabled=true;
        core.NavigationStarting+=(s,e)=>{
            bool allowed=reportWindow?IsLocalReport(e.Uri):IsLocal(e.Uri);
            if(!allowed){e.Cancel=true;if(e.IsUserInitiated&&!e.IsRedirected)LaunchExternal(e.Uri);}
        };
        core.PermissionRequested+=(s,e)=>{e.State=CoreWebView2PermissionState.Deny;};
        if(!reportWindow)core.ProcessFailed+=(s,e)=>{if(!shuttingDown)ScheduleHostFailure();};
        core.NewWindowRequested+=async (s,e)=>{
            if(e.IsUserInitiated&&!IsLocalReport(e.Uri)){e.Handled=true;LaunchExternal(e.Uri);return;}
            if(reportWindow||!IsLocalReport(e.Uri)){e.Handled=true;return;}
            var defer=e.GetDeferral();Form child=null;CoreWebView2Controller c=null;
            try{
                if(shuttingDown){e.Handled=true;return;}
                child=new Form(){Text="班镜 · 报告预览",Size=new Size(1000,780),StartPosition=FormStartPosition.CenterScreen,Icon=new Icon(Path.Combine(assets,"icon.ico"))};
                var panel=new Panel(){Dock=DockStyle.Fill};child.Controls.Add(panel);child.Show();children.Add(child);
                bool closing=false;
                child.FormClosing+=(o,a)=>{closing=true;if(c!=null){try{c.Close();}catch{}c=null;}};
                child.FormClosed+=(o,a)=>children.Remove(child);
                c=await env.CreateCoreWebView2ControllerAsync(panel.Handle);
                if(shuttingDown||closing||child.IsDisposed){try{c.Close();}catch{}c=null;e.Handled=true;return;}
                c.Bounds=panel.ClientRectangle;c.IsVisible=true;
                panel.Resize+=(o,a)=>{if(!closing&&!shuttingDown&&c!=null&&!panel.IsDisposed){try{c.Bounds=panel.ClientRectangle;}catch(ObjectDisposedException){}catch(InvalidOperationException){}catch(COMException){}}};
                SetPolicy(c.CoreWebView2,true);e.NewWindow=c.CoreWebView2;e.Handled=true;
            }catch{try{e.Handled=true;}catch{}try{if(c!=null)c.Close();if(child!=null&&!child.IsDisposed)child.Close();}catch{}}
             finally{try{defer.Complete();}catch{}}
        };
        core.DownloadStarting+=(s,e)=>{
            if(!IsLocal(e.DownloadOperation.Uri)&&!IsLocalBlob(e.DownloadOperation.Uri)){e.Cancel=true;e.Handled=true;return;}
            if(smoke){e.Cancel=true;e.Handled=true;return;}
            var defer=e.GetDeferral();try{using(var dlg=new SaveFileDialog()){dlg.Title="保存班镜文件";dlg.FileName=Path.GetFileName(e.ResultFilePath);dlg.OverwritePrompt=true;dlg.CheckPathExists=true;dlg.AddExtension=true;dlg.InitialDirectory=Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
                e.Handled=true;if(dlg.ShowDialog(main)==DialogResult.OK)e.ResultFilePath=dlg.FileName;else e.Cancel=true;}
            }catch{try{e.Cancel=true;}catch{}}finally{try{defer.Complete();}catch{}}
        };
    }
    void OnBackendExited(){
      if(shuttingDown||main==null||main.IsDisposed)return;
      try{main.BeginInvoke(new Action(()=>{
        if(shuttingDown||main.IsDisposed)return;
        if(!smoke)MessageBox.Show(main,"后台服务意外停止。请关闭并重新打开班镜。已经保存的数据不会因关闭应用而清除。","班镜 ClassLens",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        Result=1;main.Close();
      }));}catch{}
    }
    void CloseAll(){
      if(shuttingDown)return;shuttingDown=true;
      try{foreach(var child in children.ToArray())child.Close();}catch{}
      try{if(surface!=null)surface.Resize-=SurfaceResize;var oldController=controller;controller=null;if(oldController!=null)oldController.Close();}catch{}
      try{if(backend!=null)backend.Dispose();}catch{}
      try{if(activationTimer!=null){activationTimer.Stop();activationTimer.Dispose();activationTimer=null;}}catch{}
      try{if(tray!=null){tray.Visible=false;tray.Dispose();tray=null;}}catch{}
      try{if(trayMenu!=null)trayMenu.Dispose();if(trayGraphic!=null)trayGraphic.Dispose();}catch{}
      WriteWindowQaState("exited");
    }
    void SurfaceResize(object sender,EventArgs e){LayoutController();}
    async Task<bool> WaitForPage(CoreWebView2 core){
      var until=DateTime.UtcNow.AddSeconds(12);
      while(!shuttingDown&&DateTime.UtcNow<until){
        string value=await core.ExecuteScriptAsync("Boolean(document.readyState==='complete' && document.body && (document.body.classList.contains('cl-authenticated') || document.querySelector('#cl-auth form') || document.querySelector('#cl-auth [role=alert]')))");
        if(value=="true")return true;
        await Task.Delay(200);
      }
      return false;
    }
    async Task Open(){
      try{
        var started=DateTime.UtcNow;await Task.Delay(150);
        if(smoke){using(var image=new Bitmap(splash.Width,splash.Height)){splash.DrawToBitmap(image,new Rectangle(0,0,splash.Width,splash.Height));image.Save(Path.Combine(root,"splash.png"),System.Drawing.Imaging.ImageFormat.Png);}}
        if(shuttingDown)return;
        backend=new Backend(package,root);await backend.Start();if(shuttingDown)return;
        var workArea=Screen.PrimaryScreen.WorkingArea;
        var windowSize=new Size(Math.Min(1440,workArea.Width),Math.Min(900,workArea.Height));
        main=new Form(){Text=windowQa?"班镜 ClassLens · 独立验收":"班镜 ClassLens",Size=windowSize,MinimumSize=new Size(Math.Min(500,workArea.Width),Math.Min(500,workArea.Height)),StartPosition=smoke?FormStartPosition.Manual:FormStartPosition.CenterScreen,Icon=new Icon(Path.Combine(assets,"icon.ico")),ShowInTaskbar=!smoke,BackColor=Color.FromArgb(225,239,249)};
        if(smoke)main.Location=new Point(-20000,-20000);
        if(!smoke)main.Resize+=(s,e)=>{if(mainReady&&!shuttingDown&&main.WindowState==FormWindowState.Minimized){main.Hide();LayoutController();WriteWindowQaState("minimized-to-tray");}};
        surface=new Panel(){Dock=DockStyle.Fill,BackColor=main.BackColor};main.Controls.Add(surface);
        // Close the WebView before WinForms destroys/recreates its parent HWND.
        main.FormClosing+=(s,e)=>CloseAll();main.FormClosed+=(s,e)=>{CloseAll();ExitThread();};
        backend.Exited+=OnBackendExited;
        // Do not change ShowInTaskbar/Opacity after controller creation: both can
        // alter native window styles/handles and dispose the attached WebView.
        // Create the hidden HWND first; reveal the normal window after navigation.
        var mainHandle=main.Handle;var panelHandle=surface.Handle;main.PerformLayout();
        if(smoke)main.Show();
        env=await CoreWebView2Environment.CreateAsync(null,Boot.CheckedPath(Path.Combine(root,"WebView2")));if(shuttingDown)return;
        controller=await env.CreateCoreWebView2ControllerAsync(panelHandle);if(shuttingDown){controller.Close();return;}controller.Bounds=surface.ClientRectangle;controller.IsVisible=smoke;
        surface.Resize+=SurfaceResize;
        var core=controller.CoreWebView2;SetPolicy(core,false);
        // Only the trusted top-level native WebView initial document receives the bootstrap secret.
        var secretScript="if(window.top===window && location.origin==="+new JavaScriptSerializer().Serialize(backend.Origin.GetLeftPart(UriPartial.Authority))+"){Object.defineProperty(window,'__classlensSetupToken',{value:"+new JavaScriptSerializer().Serialize(backend.SetupToken)+",configurable:true});}";
        await core.AddScriptToExecuteOnDocumentCreatedAsync(secretScript);if(shuttingDown)return;
        var done=new TaskCompletionSource<bool>();EventHandler<CoreWebView2NavigationCompletedEventArgs> handler=(s,e)=>done.TrySetResult(e.IsSuccess);
        core.NavigationCompleted+=handler;core.Navigate(backend.Origin.AbsoluteUri);
        if(await Task.WhenAny(done.Task,Task.Delay(25000))!=done.Task||!done.Task.Result)throw new InvalidOperationException("无法打开工作台，请重新启动应用。");
        core.NavigationCompleted-=handler;
        if(!await WaitForPage(core)){if(shuttingDown)return;throw new InvalidOperationException("工作台无法完成初始化。");}
        var remaining=1250-(int)(DateTime.UtcNow-started).TotalMilliseconds;if(remaining>0)await Task.Delay(remaining);
        if(shuttingDown)return;
        mainReady=true;
        if(!smoke){main.Show();main.WindowState=FormWindowState.Normal;main.Activate();}
        LayoutController();splash.Close();Result=0;WriteWindowQaState("ready");
        if(windowQa){
          // The actual visible WebView surface, captured only in the isolated QA path.
          await Task.Delay(1000);
          if(!shuttingDown){try{using(var output=File.Create(Boot.CheckedPath(Path.Combine(root,"window-qa-preview.png")))){await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,output);}}catch{}}
        }
        if(smoke){
            await Task.Delay(1800);
            string json=await core.ExecuteScriptAsync("({title:document.title,ready:document.readyState,origin:location.origin,body:document.body.innerText.length,hasForm:!!document.querySelector('form,input[type=password]'),setupAuthorized:document.documentElement.getAttribute('data-native-setup-authorized')==='true'})");
            var serializer=new JavaScriptSerializer();var data=(Dictionary<string,object>)serializer.DeserializeObject(json);
            string status=await Task.Run(()=>backend.Request("/api/auth/status"));
            var parsed=(Dictionary<string,object>)serializer.DeserializeObject(status);
            data["needsSetup"]=parsed.ContainsKey("needsSetup")?parsed["needsSetup"]:null;data["authenticated"]=parsed.ContainsKey("authenticated")?parsed["authenticated"]:null;
            data["runtime"]=env.BrowserVersionString;data["reportDir"]=root;data["backendPid"]=backend.Pid;data["jobProtected"]=backend.JobActive;
            data["launcherWorkingSetBytes"]=Process.GetCurrentProcess().WorkingSet64;data["backendWorkingSetBytes"]=backend.WorkingSet;
            long webviewWorkingSet=0; int webviewProcessCount=0; var processIds=new HashSet<int>();
            try {
                foreach(var info in env.GetProcessInfos()) {
                    if(!processIds.Add(info.ProcessId)) continue;
                    try {using(var webProcess=Process.GetProcessById(info.ProcessId)){ webviewWorkingSet+=webProcess.WorkingSet64; webviewProcessCount++; }} catch(ArgumentException) {}
                }
            } catch(Exception) {}
            data["webView2WorkingSetBytes"]=webviewProcessCount>0?(object)webviewWorkingSet:null;
            data["webView2ProcessCount"]=webviewProcessCount;
            data["totalWorkingSetBytes"]=webviewProcessCount>0?(object)(webviewWorkingSet+Convert.ToInt64(data["launcherWorkingSetBytes"])+Convert.ToInt64(data["backendWorkingSetBytes"])):null;
            bool ok=data["ready"].Equals("complete")&&data["origin"].Equals(backend.Origin.GetLeftPart(UriPartial.Authority))&&Convert.ToInt32(data["body"])>0&&data["needsSetup"]!=null&&data["needsSetup"].Equals(true)&&data["authenticated"]!=null&&data["authenticated"].Equals(false)&&data.ContainsKey("hasForm")&&data["hasForm"].Equals(true)&&data.ContainsKey("setupAuthorized")&&data["setupAuthorized"].Equals(true)&&backend.JobActive;
            data["startupPassed"]=ok;Result=ok?0:2;
            try{using(var output=File.Create(Path.Combine(root,"desktop.png"))){await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,output);}}catch{}
            if(!String.IsNullOrEmpty(report))Boot.WriteSmokeReport(report,data);main.Close();
        }
      }catch(Exception error){
        if(shuttingDown)return;
        Result=1;CloseAll();
        if(smoke){try{Boot.WriteSmokeReport(report,new{error=error.Message,reportDir=root});}catch{}}
        else MessageBox.Show("班镜启动失败。\n"+Boot.RecoveryText(error),"班镜 ClassLens",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        if(main!=null&&!main.IsDisposed)main.Close();if(!splash.IsDisposed)splash.Close();ExitThread();
      }
    }
    protected override void Dispose(bool disposing){if(disposing)CloseAll();base.Dispose(disposing);}
}
