using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

namespace LightSnapTest
{
    /// <summary>Stands in for a real app: a scrollable window that lives in its own process.</summary>
    internal sealed class ScrollWindow : Form
    {
        private readonly Panel canvas;
        private int offset;
        private int scrollRequests;

        public ScrollWindow()
        {
            Text = "LightSnap 长截图测试页";
            ClientSize = new Size(520, 460);
            StartPosition = FormStartPosition.Manual;
            Location = new Point(140, 90);
            canvas = new Panel();
            canvas.Dock = DockStyle.Fill;
            canvas.Paint += delegate(object s, PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                g.Clear(Color.White);
                Random rnd = new Random(42);
                for (int i = 0; i < 200; i++)
                {
                    int y = i * 46 - offset;
                    if (y < -60 || y > canvas.Height + 10) continue;
                    g.FillRectangle(new SolidBrush(Color.FromArgb(240, 242, 246)), 8, y, 500, 40);
                    g.DrawString("Line " + i + "  content marker", SystemFonts.DefaultFont, Brushes.Black, 16, y + 12);
                    g.FillRectangle(new SolidBrush(Color.FromArgb(rnd.Next(256), rnd.Next(256), rnd.Next(256))), 380, y + 6, 110, 28);
                }
                g.DrawString("offset=" + offset + " requests=" + scrollRequests, SystemFonts.DefaultFont, Brushes.Red, 8, 2);
            };
            // Handle the wheel at the panel level. WndProc override below is the reliable path
            // for messages delivered with SendMessage.
            canvas.MouseWheel += delegate(object s, MouseEventArgs e)
            {
                ScrollBy(e.Delta);
            };
            Controls.Add(canvas);
            Shown += delegate
            {
                canvas.Focus();
                Console.WriteLine("READY");
                Console.Out.Flush();
            };
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x020A) // WM_MOUSEWHEEL
            {
                int delta = (short)((m.WParam.ToInt64() >> 16) & 0xFFFF);
                ScrollBy(delta);
            }
            base.WndProc(ref m);
        }

        private void ScrollBy(int delta)
        {
            scrollRequests++;
            int maxOffset = 200 * 46 - canvas.Height;
            offset = Math.Max(0, Math.Min(offset - delta / 3, maxOffset));
            canvas.Invalidate();
        }
    }

    internal static class ScrollTest
    {
        private static readonly StringBuilder log = new StringBuilder();

        private static void Log(string message)
        {
            log.AppendLine(message);
            Console.WriteLine(message);
            Console.Out.Flush();
        }

        [STAThread]
        private static void Main(string[] args)
        {
            if (args.Length > 0 && args[0] == "--window")
            {
                Application.EnableVisualStyles();
                Application.Run(new ScrollWindow());
                return;
            }

            Application.EnableVisualStyles();
            Assembly asm = Assembly.Load(File.ReadAllBytes(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "LightSnap.exe")));
            string outDir = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "lightsnap-scroll");
            Directory.CreateDirectory(outDir);

            // Start the scrollable window as a separate process so it can keep repainting.
            Process windowProcess = Process.Start(new ProcessStartInfo
            {
                FileName = Application.ExecutablePath,
                Arguments = "--window",
                UseShellExecute = false,
                CreateNoWindow = false
            });
            IntPtr hwnd = IntPtr.Zero;
            for (int i = 0; i < 40 && hwnd == IntPtr.Zero; i++)
            {
                System.Threading.Thread.Sleep(200);
                foreach (ProcessThread t in windowProcess.Threads) { }
                windowProcess.Refresh();
                if (windowProcess.MainWindowHandle != IntPtr.Zero) hwnd = windowProcess.MainWindowHandle;
            }
            if (hwnd == IntPtr.Zero)
            {
                Log("FAIL  test window did not appear");
                windowProcess.Kill();
                Environment.Exit(1);
            }
            System.Threading.Thread.Sleep(700);

            Type snapType = asm.GetType("LightSnap.Snapshot");
            MethodInfo stitch = snapType.GetMethod("ScrollStitch", BindingFlags.Public | BindingFlags.Static);
            MethodInfo setTrace = snapType.GetMethod("SetTrace", BindingFlags.Public | BindingFlags.Static);
            if (setTrace != null)
            {
                setTrace.Invoke(null, new object[] { (Action<string>)delegate(string message) { Log("  trace: " + message); } });
            }
            Bitmap result = null;
            string error = null;
            try
            {
                object[] p = new object[] { hwnd, true, 40, null, (Func<bool>)delegate { return false; }, null };
                result = (Bitmap)stitch.Invoke(null, p);
                error = (string)p[5];
            }
            catch (Exception ex)
            {
                Exception inner = ex.InnerException ?? ex;
                error = "EXCEPTION: " + inner.Message;
            }

            int exitCode = 1;
            if (result == null)
            {
                Log("FAIL  long screenshot produced: " + (error ?? "unknown"));
            }
            else
            {
                string path = Path.Combine(outDir, "longshot.png");
                result.Save(path, ImageFormat.Png);
                FileInfo info = new FileInfo(path);
                Log("RESULT size=" + result.Width + "x" + result.Height + " bytes=" + info.Length + " note=" + (error ?? "ok"));
                bool tall = result.Height > result.Width * 2;
                Log((tall ? "PASS" : "FAIL") + "  long screenshot is much taller than one screen");
                using (Image img = Image.FromFile(path))
                {
                    bool ok = img.Height == result.Height;
                    Log((ok ? "PASS" : "FAIL") + "  saved file reopens with same height");
                }
                exitCode = tall ? 0 : 1;
            }

            try { windowProcess.Kill(); } catch (Exception) { }
            try { File.WriteAllText(Path.Combine(outDir, "result.txt"), log.ToString()); } catch (Exception) { }
            Environment.Exit(exitCode);
        }
    }
}
