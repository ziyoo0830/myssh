using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

namespace LightSnapTest
{
    /// <summary>Traces every scroll step of the stitching loop to find where it diverges.</summary>
    internal static class Trace
    {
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
            string outDir = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "lightsnap-trace");
            Directory.CreateDirectory(outDir);

            Process proc = Process.Start(new ProcessStartInfo
            {
                FileName = Application.ExecutablePath,
                Arguments = "--window",
                UseShellExecute = false
            });
            IntPtr hwnd = IntPtr.Zero;
            for (int i = 0; i < 40 && hwnd == IntPtr.Zero; i++)
            {
                System.Threading.Thread.Sleep(200);
                proc.Refresh();
                hwnd = proc.MainWindowHandle;
            }
            System.Threading.Thread.Sleep(800);

            Type snapType = asm.GetType("LightSnap.Snapshot");
            MethodInfo captureFrame = snapType.GetMethod("CaptureWindowFrame", BindingFlags.Public | BindingFlags.Static);
            MethodInfo scroll = snapType.GetMethod("Scroll", BindingFlags.Public | BindingFlags.Static);
            MethodInfo estimate = snapType.GetMethod("EstimateShift", BindingFlags.Public | BindingFlags.Static);

            RECT r;
            GetWindowRect(hwnd, out r);
            Rectangle wr = new Rectangle(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
            object[] cp = new object[] { hwnd, wr, null };
            Bitmap prev = (Bitmap)captureFrame.Invoke(null, cp);
            Rectangle client = (Rectangle)cp[2];
            Console.WriteLine("client=" + client);

            for (int step = 1; step <= 8; step++)
            {
                scroll.Invoke(null, new object[] { hwnd, new Rectangle(r.Left + 40, r.Top + 40, wr.Width - 80, wr.Height - 80), true, false });
                System.Threading.Thread.Sleep(300);
                object[] cp2 = new object[] { hwnd, wr, null };
                Bitmap next = (Bitmap)captureFrame.Invoke(null, cp2);
                object[] est = new object[] { prev, next, client, true, 0, 0, 0.0, null };
                bool ok = (bool)estimate.Invoke(null, est);
                Console.WriteLine("step=" + step + " ok=" + ok + " dy=" + est[5] + " score=" + ((double)est[6]).ToString("F3"));
                prev.Save(Path.Combine(outDir, "f" + step + "a.png"), ImageFormat.Png);
                next.Save(Path.Combine(outDir, "f" + step + "b.png"), ImageFormat.Png);
                prev.Dispose();
                prev = next;
            }

            try { proc.Kill(); } catch (Exception) { }
            Environment.Exit(0);
        }

        [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
        private struct RECT { public int Left, Top, Right, Bottom; }

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    }
}
