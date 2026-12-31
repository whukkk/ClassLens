using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

[assembly: AssemblyTitle("ClassLens")]
[assembly: AssemblyProduct("班镜 ClassLens")]
[assembly: AssemblyDescription("教师与班主任全栈智能工作台")]
[assembly: AssemblyVersion("5.0.0.0")]
[assembly: AssemblyFileVersion("5.0.0.0")]

static class Boot {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool SetDllDirectory(string path);

    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    static string Hash(byte[] b) {
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(b)).Replace("-", "");
    }

    static byte[] Resource(string name) {
        using (var input = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) {
            if (input == null) throw new InvalidOperationException("缺少内置运行资源: " + name);
            using (var ms = new MemoryStream()) {
                input.CopyTo(ms);
                return ms.ToArray();
            }
        }
    }

    static void Extract(string path, byte[] data) {
        if (File.Exists(path) && Hash(File.ReadAllBytes(path)) == Hash(data)) return;
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        string tmp = path + "." + Guid.NewGuid().ToString("N");
        File.WriteAllBytes(tmp, data);
        if (File.Exists(path)) File.Delete(path);
        File.Move(tmp, path);
    }

    [STAThread]
    static int Main(string[] args) {
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try {
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClassLens");
            string binDir = Path.Combine(root, "webview2-bin");
            Directory.CreateDirectory(binDir);
            Extract(Path.Combine(binDir, "Microsoft.Web.WebView2.Core.dll"), Resource("sdk.core"));
            Extract(Path.Combine(binDir, "WebView2Loader.dll"), Resource("sdk.loader"));
            SetDllDirectory(binDir);
            AppDomain.CurrentDomain.AssemblyResolve += (s, e) => {
                var n = new AssemblyName(e.Name).Name;
                if (n == "Microsoft.Web.WebView2.Core") return Assembly.LoadFrom(Path.Combine(binDir, n + ".dll"));
                return null;
            };
            return RunDesktop(root);
        } catch (Exception ex) {
            MessageBox.Show("班镜启动失败：\n\n" + ex.Message, "班镜 ClassLens", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    static int RunDesktop(string userDataRoot) {
        var ctx = new DesktopContext(userDataRoot);
        Application.Run(ctx);
        return ctx.ExitCode;
    }
}

sealed class SplashForm : Form {
    readonly Image logo;
    public SplashForm(Image img) {
        logo = img;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(420, 250);
        BackColor = Color.FromArgb(242, 248, 253);
        DoubleBuffered = true;
        ShowInTaskbar = false;
        TopMost = true;
    }

    protected override void OnPaint(PaintEventArgs e) {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var brush = new LinearGradientBrush(ClientRectangle, Color.FromArgb(236, 245, 253), Color.FromArgb(228, 246, 240), 135f)) {
            g.FillRectangle(brush, ClientRectangle);
        }
        using (var pen = new Pen(Color.FromArgb(196, 219, 238), 1.5f)) {
            g.DrawRectangle(pen, 1, 1, Width - 3, Height - 3);
        }
        if (logo != null) {
            g.DrawImage(logo, (Width - 78) / 2, 34, 78, 78);
        }
        using (var f1 = new Font("Microsoft YaHei UI", 16f, FontStyle.Bold))
        using (var f2 = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Regular))
        using (var b1 = new SolidBrush(Color.FromArgb(16, 36, 59)))
        using (var b2 = new SolidBrush(Color.FromArgb(72, 102, 128))) {
            var sf = new StringFormat { Alignment = StringAlignment.Center };
            g.DrawString("班镜 ClassLens", f1, b1, new RectangleF(0, 126, Width, 34), sf);
            g.DrawString("正在启动独立后端服务与 SQLite 数据库…", f2, b2, new RectangleF(0, 166, Width, 28), sf);
        }
    }
}

sealed class DesktopContext : ApplicationContext {
    readonly string userDataRoot;
    readonly SplashForm splash;
    readonly Icon appIcon;
    readonly string shutdownToken;
    Form mainForm;
    Process serverProcess;
    int serverPort;
    CoreWebView2Controller controller;
    public int ExitCode = 0;

    public DesktopContext(string root) {
        userDataRoot = root;
        shutdownToken = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.ico")) {
            appIcon = s != null ? new Icon(s) : SystemIcons.Application;
        }
        Image png = null;
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.png")) {
            if (s != null) png = Image.FromStream(s);
        }
        splash = new SplashForm(png);
        splash.Icon = appIcon;
        splash.Show();
        splash.Refresh();
        Task ignored = StartAsync();
    }

    static int PickFreePort() {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    static string LocateAppRoot(string exeDir) {
        string bundled = Path.Combine(exeDir, "app");
        if (File.Exists(Path.Combine(bundled, "server", "index.js"))) return bundled;
        if (File.Exists(Path.Combine(exeDir, "server", "index.js"))) return exeDir;
        string parent = Path.GetFullPath(Path.Combine(exeDir, ".."));
        if (File.Exists(Path.Combine(parent, "server", "index.js"))) return parent;
        throw new InvalidOperationException("未找到服务端程序目录（server\\index.js），请确保完整解压交付包后启动。");
    }

    static string LocateNodeExe(string exeDir) {
        string bundled = Path.Combine(exeDir, "runtime", "node.exe");
        if (File.Exists(bundled)) return bundled;
        string bundledInApp = Path.Combine(exeDir, "app", "runtime", "node.exe");
        if (File.Exists(bundledInApp)) return bundledInApp;
        return "node";
    }

    Process StartBackendServer(string exeDir, out int port) {
        string appRoot = LocateAppRoot(exeDir);
        string nodeExe = LocateNodeExe(exeDir);
        port = PickFreePort();
        string dataDir = Path.Combine(exeDir, "data");
        try {
            Directory.CreateDirectory(dataDir);
        } catch {
            dataDir = Path.Combine(userDataRoot, "data");
            Directory.CreateDirectory(dataDir);
        }

        var psi = new ProcessStartInfo {
            FileName = nodeExe,
            Arguments = "\"" + Path.Combine(appRoot, "server", "index.js") + "\"",
            WorkingDirectory = appRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        psi.EnvironmentVariables["HOST"] = "127.0.0.1";
        psi.EnvironmentVariables["PORT"] = port.ToString();
        psi.EnvironmentVariables["CLASSLENS_DATA_DIR"] = dataDir;
        psi.EnvironmentVariables["CLASSLENS_SILENT_LOGS"] = "1";
        psi.EnvironmentVariables["CLASSLENS_SHUTDOWN_TOKEN"] = shutdownToken;

        var proc = Process.Start(psi);
        if (proc == null) throw new InvalidOperationException("无法启动后端 Node.js 服务进程。");
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();
        return proc;
    }

    static async Task WaitForHealthAsync(int port, Process proc) {
        string url = "http://127.0.0.1:" + port + "/api/health";
        var deadline = DateTime.UtcNow.AddSeconds(20);
        while (DateTime.UtcNow < deadline) {
            if (proc.HasExited) {
                throw new InvalidOperationException("后端服务进程意外退出（退出码 " + proc.ExitCode + "），请查看 data\\logs 日志文件。");
            }
            bool ready = false;
            try {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Timeout = 1500;
                req.Method = "GET";
                using (var resp = (HttpWebResponse)await req.GetResponseAsync()) {
                    if ((int)resp.StatusCode == 200) ready = true;
                }
            } catch {
                ready = false;
            }
            if (ready) return;
            await Task.Delay(250);
        }
        throw new TimeoutException("等待后端服务就绪超时，请检查本机防火墙或 data\\logs 日志。");
    }

    void StopBackendServer() {
        try {
            if (serverProcess != null && !serverProcess.HasExited && serverPort > 0) {
                try {
                    var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + serverPort + "/api/internal/shutdown");
                    req.Method = "POST";
                    req.Timeout = 1200;
                    req.ContentLength = 0;
                    req.Headers["x-shutdown-token"] = shutdownToken;
                    using (req.GetResponse()) { }
                    serverProcess.WaitForExit(2500);
                } catch { }
            }
            if (serverProcess != null && !serverProcess.HasExited) {
                serverProcess.Kill();
                serverProcess.WaitForExit(3000);
            }
        } catch { }
        try {
            if (serverProcess != null) serverProcess.Dispose();
        } catch { }
        serverProcess = null;
    }

    async Task StartAsync() {
        try {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            int port;
            serverProcess = StartBackendServer(exeDir, out port);
            serverPort = port;
            await WaitForHealthAsync(port, serverProcess);

            string webViewProfile = Path.Combine(userDataRoot, "webview2-profile");
            Directory.CreateDirectory(webViewProfile);
            var env = await CoreWebView2Environment.CreateAsync(null, webViewProfile);

            mainForm = new Form {
                Text = "班镜 ClassLens — 教师与班主任智能工作台",
                Icon = appIcon,
                StartPosition = FormStartPosition.CenterScreen,
                Size = new Size(1360, 860),
                MinimumSize = new Size(960, 640),
                BackColor = Color.FromArgb(237, 244, 251)
            };

            mainForm.FormClosed += (s, e) => {
                StopBackendServer();
                if (!splash.IsDisposed) splash.Close();
                ExitThread();
            };

            mainForm.Show();
            controller = await env.CreateCoreWebView2ControllerAsync(mainForm.Handle);
            controller.Bounds = mainForm.ClientRectangle;
            mainForm.Resize += (s, e) => {
                if (controller != null) controller.Bounds = mainForm.ClientRectangle;
            };

            var core = controller.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.IsStatusBarEnabled = false;
            core.NewWindowRequested += (s, e) => {
                if (!string.IsNullOrEmpty(e.Uri) && (e.Uri.StartsWith("https://") || e.Uri.StartsWith("http://"))) {
                    e.Handled = true;
                    Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true });
                }
            };

            core.NavigationCompleted += (s, e) => {
                if (!splash.IsDisposed) splash.Close();
                mainForm.Activate();
            };

            core.Navigate("http://127.0.0.1:" + port + "/");
        } catch (Exception ex) {
            ExitCode = 1;
            StopBackendServer();
            if (!splash.IsDisposed) splash.Close();
            MessageBox.Show("班镜启动失败，请确认已安装 Microsoft Edge WebView2 Runtime 且端口可用。\n\n详细信息：" + ex.Message, "班镜 ClassLens", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            if (mainForm != null && !mainForm.IsDisposed) mainForm.Close();
            ExitThread();
        }
    }
}
