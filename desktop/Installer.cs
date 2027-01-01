using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Diagnostics;
using System.Drawing;
using System.Threading.Tasks;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Win32;

[assembly: AssemblyTitle("ClassLens Setup")]
[assembly: AssemblyProduct("班镜 ClassLens")]
[assembly: AssemblyDescription("班镜安装程序")]
[assembly: AssemblyVersion("0.0.7.0")]
[assembly: AssemblyFileVersion("0.0.7.0")]

static class Installer {
    public const string Version="0.0.7";
    const string Manifest="SHA256SUMS.txt";
    public sealed class Result {
        public string target;
        public string executable;
        public string[] shortcuts;
        public string[] warnings;
        public int verifiedFiles;
        public bool runtimeDetected;
    }
    static string LocalPath(string path) {
        if(String.IsNullOrWhiteSpace(path)||!Regex.IsMatch(path,@"^[A-Za-z]:\\"))throw new IOException("请选择本机磁盘上的完整文件夹。");
        string full=Path.GetFullPath(path),ancestor=full;
        while(!String.IsNullOrEmpty(ancestor)){
            try{if((File.GetAttributes(ancestor)&FileAttributes.ReparsePoint)!=0)throw new IOException("安装目录不支持符号链接或目录联接。");}
            catch(FileNotFoundException){}catch(DirectoryNotFoundException){}
            ancestor=Path.GetDirectoryName(ancestor);
        }
        return full;
    }
    static string RelativePath(string value){
        string relative=value.Replace('\\','/');
        foreach(string part in relative.Split('/')){
            if(String.IsNullOrEmpty(part)||part.EndsWith(".")||part.EndsWith(" ")||
               part.IndexOfAny(Path.GetInvalidFileNameChars())>=0||
               Regex.IsMatch(part,@"^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)",RegexOptions.IgnoreCase))
               throw new IOException("安装包包含无效路径，请重新下载安装包。");
        }
        return relative;
    }
    static string Below(string root,string relative){
        relative=RelativePath(relative);
        string path=LocalPath(Path.Combine(root,relative.Replace('/','\\')));
        if(!path.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))throw new IOException("安装包文件位置异常。");
        return path;
    }
    static string Sha(string path){
        using(var stream=File.OpenRead(path))using(var hash=SHA256.Create())return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
    }
    static Dictionary<string,string> Verify(string root,Action<int,int> progress=null){
        root=LocalPath(root);string manifest=Below(root,Manifest);
        if(!File.Exists(manifest))throw new IOException("请完整解压 ZIP 文件后再运行安装班镜.exe，不要在压缩文件中直接打开。");
        using(var expected=Assembly.GetExecutingAssembly().GetManifestResourceStream("ClassLens.PayloadManifest"))
        using(var hash=SHA256.Create()){
            if(expected==null||!String.Equals(BitConverter.ToString(hash.ComputeHash(expected)).Replace("-",""),Sha(manifest),StringComparison.OrdinalIgnoreCase))
                throw new IOException("安装器与“班镜运行文件”不匹配，请重新完整解压同一个 ZIP。");
        }
        var entries=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach(string line in File.ReadAllLines(manifest,Encoding.UTF8)){
            var match=Regex.Match(line,@"^([0-9a-fA-F]{64})  (.+)$");
            if(!match.Success)throw new IOException("安装包校验清单无效，请重新下载安装包。");
            string rel=RelativePath(match.Groups[2].Value);
            if(rel.Equals(Manifest,StringComparison.OrdinalIgnoreCase)||entries.ContainsKey(rel))throw new IOException("安装包校验清单包含重复文件。");
            entries.Add(rel,match.Groups[1].Value.ToLowerInvariant());
        }
        foreach(string required in new[]{"ClassLens.exe","runtime/node.exe","server/server.cjs","server/schema.sql","server/auth.cjs","server/preferences.cjs","server/ai.cjs","server/ai-office.cjs","server/ai-tools.cjs","server/business.cjs","server/business-legacy.cjs","server/business-store.cjs","server/database.cjs","server/report-ooxml.cjs","public/index.html","public/business-ui.js","public/ai-ui.js","public/ai-ui.css","public/classlens-glass.js","public/classlens-glass.css","public/auth-ui.css","public/auth-campus.svg","public/grade-glass.css","public/legacy-content-cards.css","desktop/icon.ico","desktop/icon.png","licenses/Node-v22.22.0-LICENSE.txt","licenses/WebView2-SDK-LICENSE.txt","licenses/WebView2-SDK-NOTICE.txt","prerequisites/MicrosoftEdgeWebview2Setup.exe","packaging/Verify-Package.ps1","package-info.json","开始使用.txt"})
            {
                if(!entries.ContainsKey(required))throw new IOException("安装包缺少必要文件，请重新下载并完整解压。");
                string requiredFile=Below(root,required);
                if(!File.Exists(requiredFile)||new FileInfo(requiredFile).Length==0)
                    throw new IOException("安装包必要文件缺失或为空，请重新下载并完整解压。");
            }
        // A manifest authenticates the expected inventory, not just selected files.
        // In particular, do not reuse an installation with an unlisted Node module.
        var dirs=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(string rel in entries.Keys){
            string parent=Path.GetDirectoryName(rel.Replace('/','\\'));
            while(!String.IsNullOrEmpty(parent)){dirs.Add(parent.Replace('\\','/'));parent=Path.GetDirectoryName(parent);}
        }
        var pending=new Stack<string>();pending.Push(root);
        while(pending.Count>0){
            foreach(string child in Directory.EnumerateFileSystemEntries(pending.Pop())){
                string actual=LocalPath(child);
                string rel=RelativePath(actual.Substring(root.TrimEnd('\\').Length+1));
                if(Directory.Exists(actual)){
                    if(!dirs.Contains(rel))throw new IOException("安装目录包含未校验文件夹，请使用完整、干净的安装包。");
                    pending.Push(actual);continue;
                }
                if(!rel.Equals(Manifest,StringComparison.OrdinalIgnoreCase)&&!entries.ContainsKey(rel))
                    throw new IOException("安装目录包含未校验文件，请使用完整、干净的安装包。");
            }
        }
        int count=0;
        foreach(var entry in entries){
            string file=Below(root,entry.Key);
            if(!File.Exists(file)||!String.Equals(Sha(file),entry.Value,StringComparison.OrdinalIgnoreCase))throw new IOException("安装包文件已损坏或缺失，请重新下载并完整解压。");
            if(progress!=null)progress(++count,entries.Count);
        }
        return entries;
    }
    static bool RuntimeDetected(){
        foreach(RegistryHive hive in new[]{RegistryHive.LocalMachine,RegistryHive.CurrentUser})
        foreach(RegistryView view in new[]{RegistryView.Registry32,RegistryView.Registry64}){
            try{
                using(var baseKey=RegistryKey.OpenBaseKey(hive,view))
                using(var clients=baseKey.OpenSubKey(@"SOFTWARE\Microsoft\EdgeUpdate\Clients")){
                    if(clients==null)continue;
                    foreach(string id in clients.GetSubKeyNames())using(var item=clients.OpenSubKey(id)){
                        if(item==null)continue;
                        string name=Convert.ToString(item.GetValue("name","")),pv=Convert.ToString(item.GetValue("pv",""));
                        if(name.IndexOf("WebView2",StringComparison.OrdinalIgnoreCase)>=0&&!String.IsNullOrWhiteSpace(pv)&&pv!="0.0.0.0")return true;
                    }
                }
            }catch{}
        }
        return false;
    }
    static bool OwnedShortcut(string target,string baseDir){
        if(String.IsNullOrWhiteSpace(target))return false;
        string full=Path.GetFullPath(target);
        if(full.StartsWith(baseDir.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase)&&Path.GetFileName(full).Equals("ClassLens.exe",StringComparison.OrdinalIgnoreCase))return true;
        // The earlier local startup repair was intentionally side-by-side. Update that
        // one exact shortcut target, not arbitrary external programs.
        return String.Equals(baseDir,DefaultFolder(),StringComparison.OrdinalIgnoreCase)&&
         (String.Equals(full,Path.Combine(Path.GetDirectoryName(baseDir),"ClassLens-V5-启动修复","ClassLens.exe"),StringComparison.OrdinalIgnoreCase)||
          String.Equals(full,Path.Combine(Path.GetDirectoryName(baseDir),"ClassLens-V5","ClassLens.exe"),StringComparison.OrdinalIgnoreCase));
    }
    static string Shortcut(string folder,string exe,string baseDir){
        if(String.IsNullOrWhiteSpace(folder)||!Directory.Exists(folder))throw new IOException("未找到快捷方式目录。");
        string[] names={"班镜 ClassLens V5.lnk","班镜 ClassLens V5 - 新版.lnk"};
        Type shellType=Type.GetTypeFromProgID("WScript.Shell");
        if(shellType==null)throw new IOException("系统快捷方式组件不可用。");
        dynamic shell=Activator.CreateInstance(shellType);
        try{
            foreach(string name in names){
                string link=Path.Combine(folder,name);dynamic shortcut=null;
                try{
                    // Never read/write an existing linked .lnk or directory. A bad
                    // primary shortcut must not prevent creation of the safe fallback.
                    bool exists=true;
                    try{var attributes=File.GetAttributes(link);if((attributes&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)continue;}
                    catch(FileNotFoundException){exists=false;}catch(DirectoryNotFoundException){exists=false;}
                    shortcut=shell.CreateShortcut(link);
                    if(exists&&!OwnedShortcut(Convert.ToString(shortcut.TargetPath),baseDir))continue;
                    shortcut.TargetPath=exe;shortcut.WorkingDirectory=Path.GetDirectoryName(exe);
                    shortcut.Arguments="";shortcut.WindowStyle=1;
                    shortcut.IconLocation=Path.Combine(Path.GetDirectoryName(exe),"desktop","icon.ico")+",0";
                    shortcut.Description="班镜 ClassLens 教师与班主任工作台";shortcut.Save();
                    dynamic verified=shell.CreateShortcut(link);
                    try{if(!String.Equals(Convert.ToString(verified.TargetPath),exe,StringComparison.OrdinalIgnoreCase)||
                           !String.IsNullOrEmpty(Convert.ToString(verified.Arguments)))throw new IOException("快捷方式校验失败。");}
                    finally{if(Marshal.IsComObject(verified))Marshal.FinalReleaseComObject(verified);}
                    return link;
                }catch{}finally{if(shortcut!=null&&Marshal.IsComObject(shortcut))Marshal.FinalReleaseComObject(shortcut);}
            }
            throw new IOException("已有同名快捷方式，未覆盖其他程序的快捷方式。");
        }finally{if(Marshal.IsComObject(shell))Marshal.FinalReleaseComObject(shell);}
    }
    static void CleanStaging(string baseDir,string staging){
        if(!Directory.Exists(staging))return;
        string checkedPath=LocalPath(staging);
        if(!String.Equals(Path.GetDirectoryName(checkedPath),baseDir.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)
            ||!Regex.IsMatch(Path.GetFileName(checkedPath),@"^正在安装-[a-f0-9]{32}$"))return;
        // No recursive traversal of a linked/replaced child; fail closed rather
        // than removing anything outside the temporary installation directory.
        var pending=new Stack<string>();pending.Push(checkedPath);
        while(pending.Count>0){
            foreach(string child in Directory.EnumerateFileSystemEntries(pending.Pop())){
                LocalPath(child);
                if(Directory.Exists(child))pending.Push(child);
            }
        }
        Directory.Delete(checkedPath,true);
    }
    static bool SameInstallation(string target,string manifestSha){
        try{if(!Directory.Exists(target))return false;target=LocalPath(target);
            if(!String.Equals(Sha(Below(target,Manifest)),manifestSha,StringComparison.OrdinalIgnoreCase))return false;
            Verify(target);return true;
        }catch{return false;}
    }
    public static Result Install(string source,string baseDir,string desktop,string startMenu,Action<string> status){
        source=LocalPath(source);baseDir=LocalPath(baseDir);
        status("正在检查下载文件…");
        var files=Verify(source,(n,total)=>status("正在检查下载文件 "+n+" / "+total));
        string manifestSha=Sha(Below(source,Manifest));
        Directory.CreateDirectory(baseDir);LocalPath(baseDir);
        string prefix=Version+"-"+manifestSha.Substring(0,12);
        string target=Below(baseDir,prefix);
        bool installed=SameInstallation(target,manifestSha);
        if(!installed&&(Directory.Exists(target)||File.Exists(target))){
            // Preserve the damaged original; if a previous safe repair already
            // exists, reuse it rather than leaving a fresh full copy on every retry.
            string repairPrefix=prefix+"-修复-";
            foreach(string prior in Directory.EnumerateDirectories(baseDir,repairPrefix+"*")){
                string name=Path.GetFileName(prior);
                if(!Regex.IsMatch(name,"^"+Regex.Escape(repairPrefix)+"[a-f0-9]{8}$",RegexOptions.IgnoreCase))continue;
                if(SameInstallation(prior,manifestSha)){target=LocalPath(prior);installed=true;break;}
            }
            if(!installed)target=Below(baseDir,repairPrefix+Guid.NewGuid().ToString("N").Substring(0,8));
        }
        if(!installed){
            string staging=Below(baseDir,"正在安装-"+Guid.NewGuid().ToString("N"));
            if(Directory.Exists(staging)||File.Exists(staging))throw new IOException("临时安装目录已存在，请重试。");
            Directory.CreateDirectory(staging);bool moved=false;
            try{
                int copied=0;
                foreach(var rel in files.Keys){
                    string to=Below(staging,rel);
                    Directory.CreateDirectory(Path.GetDirectoryName(to));LocalPath(Path.GetDirectoryName(to));
                    File.Copy(Below(source,rel),to,false);status("正在安装文件 "+(++copied)+" / "+files.Count);
                }
                File.Copy(Below(source,Manifest),Below(staging,Manifest),false);
                status("正在校验安装结果…");Verify(staging);
                if(!String.Equals(Sha(Below(staging,Manifest)),manifestSha,StringComparison.OrdinalIgnoreCase))
                    throw new IOException("安装过程中校验清单发生变化。请重新解压发行包后重试。");
                Directory.Move(staging,target);moved=true;LocalPath(target);
            }catch{
                // Never clean a published installation or any unrelated directory.
                if(!moved)try{CleanStaging(baseDir,staging);}catch{}
                throw;
            }
        }else status("已安装相同版本，正在创建快捷方式…");
        string exe=Below(target,"ClassLens.exe");
        var links=new List<string>();var warnings=new List<string>();
        foreach(var item in new[]{new KeyValuePair<string,string>("桌面",desktop),new KeyValuePair<string,string>("开始菜单",startMenu)}){
            try{links.Add(Shortcut(item.Value,exe,baseDir));}
            catch{warnings.Add(item.Key+"快捷方式未创建，可从此安装程序打开班镜。");}
        }
        return new Result{target=target,executable=exe,shortcuts=links.ToArray(),warnings=warnings.ToArray(),verifiedFiles=files.Count,runtimeDetected=RuntimeDetected()};
    }
    static string QaPath(string[] args){
        if(args.Length!=2||args[0]!="--classlens-install-qa")throw new IOException("安装验收参数无效。");
        string path=LocalPath(args[1]),temp=LocalPath(Path.GetTempPath()).TrimEnd('\\');
        if(!String.Equals(Path.GetDirectoryName(path),temp,StringComparison.OrdinalIgnoreCase)||!Regex.IsMatch(Path.GetFileName(path),@"^ClassLensInstallQA-[0-9a-fA-F]{32}$")||Directory.Exists(path)||File.Exists(path))
            throw new IOException("安装验收必须使用新的本机临时目录。");
        return path;
    }
    [STAThread] public static int Main(string[] args){
        string source;
        try{source=LocalPath(Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location),"班镜运行文件"));}
        catch{MessageBox.Show("请将班镜完整解压到本机文件夹后再安装。","安装班镜",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 1;}
        if(args.Length>0){
            try{
                string qa=QaPath(args);Directory.CreateDirectory(qa);
                string desktop=Below(qa,"Desktop"),start=Below(qa,"StartMenu");Directory.CreateDirectory(desktop);Directory.CreateDirectory(start);
                var result=Install(source,Below(qa,"Programs"),desktop,start,_=>{});
                File.WriteAllText(Below(qa,"install-result.json"),new JavaScriptSerializer().Serialize(result),new UTF8Encoding(false));
                return result.shortcuts.Length==2&&result.warnings.Length==0?0:2;
            }catch{return 1;}
        }
        if(!File.Exists(Path.Combine(source,Manifest))){
            MessageBox.Show("缺少配套的“班镜运行文件”文件夹。请右键点击下载的 ZIP，选择“全部解压缩”，再双击同一目录下的“安装班镜.exe”。","请完整解压班镜安装包",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return 1;
        }
        Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        using(var form=new SetupForm(source)){Application.Run(form);}
        return 0;
    }
    public static string DefaultFolder(){return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs","ClassLens");}
    public static bool ExistingClassLensRunning(){
        try{using(var existing=Mutex.OpenExisting(@"Local\io.github.whukkk.classlens.v5"))return true;}
        catch(WaitHandleCannotBeOpenedException){return false;}
        catch(UnauthorizedAccessException){return true;}
    }
    public static void Launch(string exe){Process.Start(new ProcessStartInfo(exe){WorkingDirectory=Path.GetDirectoryName(exe),UseShellExecute=true});}
}
sealed class SetupForm:Form {
    readonly string source;readonly Label message;readonly Button install,close,runtime;readonly ProgressBar progress;
    Installer.Result result;bool busy;
    public SetupForm(string source){
        this.source=source;Text="安装班镜 ClassLens";StartPosition=FormStartPosition.CenterScreen;
        FormBorderStyle=FormBorderStyle.FixedDialog;MaximizeBox=false;MinimizeBox=false;ClientSize=new Size(550,325);
        Font=new Font("Microsoft YaHei UI",10);BackColor=Color.FromArgb(239,246,250);ForeColor=Color.FromArgb(28,65,86);
        try{Icon=new Icon(Path.Combine(source,"desktop","icon.ico"));}catch{}
        var heading=new Label(){Text="安装班镜 ClassLens 0.0.7",Font=new Font(Font.FontFamily,18,FontStyle.Bold),AutoSize=true,Location=new Point(24,24)};
        var details=new Label(){Text="安装程序会校验并复制完整软件，在桌面和开始菜单创建快捷方式。\n无需管理员权限、Node.js 或其他开发工具。\n已有教学数据和旧版本文件不会被覆盖。",AutoSize=false,Location=new Point(26,75),Size=new Size(500,78)};
        var path=new Label(){Text="安装位置："+Installer.DefaultFolder(),AutoSize=false,Location=new Point(26,151),Size=new Size(500,52),ForeColor=Color.FromArgb(67,94,108)};
        message=new Label(){Text="准备就绪，点击安装。",AutoSize=false,Location=new Point(26,207),Size=new Size(500,45)};
        progress=new ProgressBar(){Location=new Point(26,252),Size=new Size(498,10),Style=ProgressBarStyle.Marquee,MarqueeAnimationSpeed=25,Visible=false};
        install=new Button(){Text="安装班镜",Location=new Point(390,277),Size=new Size(134,33),BackColor=Color.FromArgb(36,104,167),ForeColor=Color.White,FlatStyle=FlatStyle.Flat};
        close=new Button(){Text="取消",Location=new Point(282,277),Size=new Size(98,33)};
        runtime=new Button(){Text="安装显示组件",Location=new Point(26,277),Size=new Size(146,33),Visible=false};
        install.Click+=async(s,e)=>await InstallOrOpen();close.Click+=(s,e)=>Close();
        runtime.Click+=(s,e)=>{
            if(result==null)return;
            if(MessageBox.Show(this,"将打开微软 WebView2 Runtime 安装程序，可能需要联网。是否继续？","安装显示组件",MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK)return;
            try{Installer.Launch(Path.Combine(result.target,"prerequisites","MicrosoftEdgeWebview2Setup.exe"));}
            catch{MessageBox.Show(this,"未能启动显示组件安装程序，请联系维护人员。","安装班镜",MessageBoxButtons.OK,MessageBoxIcon.Warning);}
        };
        FormClosing+=(s,e)=>{if(busy)e.Cancel=true;};
        Controls.AddRange(new Control[]{heading,details,path,message,progress,install,close,runtime});
        AcceptButton=install;CancelButton=close;
    }
    Task<Installer.Result> InstallWorker(string dest,string desktop,string start){
        var task=new TaskCompletionSource<Installer.Result>();
        var worker=new Thread(()=>{
            try{task.SetResult(Installer.Install(source,dest,desktop,start,s=>{
                if(!IsDisposed)try{BeginInvoke(new Action(()=>message.Text=s));}catch{}
            }));}catch(Exception ex){task.SetException(ex);}
        });
        worker.SetApartmentState(ApartmentState.STA);worker.IsBackground=true;worker.Start();return task.Task;
    }
    async Task InstallOrOpen(){
        if(result!=null){
            if(Installer.ExistingClassLensRunning()){MessageBox.Show(this,"当前班镜仍在运行。请先在原窗口关闭软件，或右键右下角班镜图标选择“退出班镜”，然后再次点击打开。安装不会清除已有教学数据。","班镜仍在运行",MessageBoxButtons.OK,MessageBoxIcon.Information);return;}
            try{Installer.Launch(result.executable);Close();}catch{MessageBox.Show(this,"未能打开班镜，请从桌面或开始菜单重试。","安装班镜",MessageBoxButtons.OK,MessageBoxIcon.Warning);}return;
        }
        if(busy)return;busy=true;install.Enabled=false;close.Enabled=false;progress.Visible=true;
        try{
            var dest=Installer.DefaultFolder();
            var desktop=Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            var start=Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            result=await InstallWorker(dest,desktop,start);
            string warning=result.warnings.Length>0?" "+String.Join(" ",result.warnings):" 桌面和开始菜单已添加快捷方式。";
            message.Text="安装完成。"+warning;
            if(!result.runtimeDetected){message.Text+=" 未检测到 WebView2；建议先安装显示组件。";runtime.Visible=true;}
            if(Installer.ExistingClassLensRunning())message.Text+=" 请退出正在运行的旧版后打开新版。";
            install.Text="打开班镜";close.Text="完成";
        }catch(IOException ex){message.Text=ex.Message;close.Text="关闭";}
        catch(UnauthorizedAccessException){message.Text="无法写入安装目录。请确认本机用户文件夹可访问，不要使用管理员权限强制覆盖。";}
        catch{message.Text="安装未完成。请重新解压软件包后重试，或联系维护人员。";}
        finally{busy=false;progress.Visible=false;install.Enabled=true;close.Enabled=true;}
    }
}

