using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

namespace LightSnapTest
{
    /// <summary>Diagnostics: dump real frames from a live scrolling window and measure shift scores.</summary>
    internal static class Diag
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
            string outDir = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "lightsnap-diag");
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
            Console.WriteLine("hwnd=" + hwnd);

            Type snapType = asm.GetType("LightSnap.Snapshot");
            MethodInfo captureFrame = snapType.GetMethod("CaptureWindowFrame", BindingFlags.Public | BindingFlags.Static);
            MethodInfo scroll = snapType.GetMethod("Scroll", BindingFlags.Public | BindingFlags.Static);
            MethodInfo estimate = snapType.GetMethod("EstimateShift", BindingFlags.Public | BindingFlags.Static);

            RECT r;
            NativeGetRect(hwnd, out r);
            Rectangle wr = new Rectangle(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
            Console.WriteLine("windowRect=" + wr);

            object[] cp = new object[] { hwnd, wr, null };
            Bitmap prev = (Bitmap)captureFrame.Invoke(null, cp);
            Rectangle clientInFrame = (Rectangle)cp[2];
            Console.WriteLine("clientInFrame=" + clientInFrame);
            prev.Save(Path.Combine(outDir, "frame0.png"), ImageFormat.Png);

            NativeGetRect(hwnd, out r);
            // scroll down a few notches
            for (int i = 0; i < 3; i++) scroll.Invoke(null, new object[] { hwnd, new Rectangle(r.Left + 50, r.Top + 50, r.Right - r.Left - 100, r.Bottom - r.Top - 100), true, false });
            System.Threading.Thread.Sleep(400);

            object[] cp2 = new object[] { hwnd, wr, null };
            Bitmap next = (Bitmap)captureFrame.Invoke(null, cp2);
            next.Save(Path.Combine(outDir, "frame1.png"), ImageFormat.Png);

            for (int s = 0; s <= 120; s++)
            {
                object[] p = new object[] { prev, next, clientInFrame, true, 0, 0, 0.0, null };
                bool ok = (bool)estimate.Invoke(null, p);
                break;
            }

            object[] est = new object[] { prev, next, clientInFrame, true, 0, 0, 0.0, null };
            bool estOk = (bool)estimate.Invoke(null, est);
            Console.WriteLine("estimate ok=" + estOk + " dx=" + est[4] + " dy=" + est[5] + " score=" + est[6] + " err=" + est[7]);

            // Also compare identical frames to see the baseline score
            object[] self = new object[] { prev, prev, clientInFrame, true, 0, 0, 0.0, null };
            estimate.Invoke(null, self);
            Console.WriteLine("self score=" + self[6] + " dy=" + self[5]);

            try { proc.Kill(); } catch (Exception) { }
            Environment.Exit(0);
        }

        [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
        private struct RECT { public int Left, Top, Right, Bottom; }

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        private static void NativeGetRect(IntPtr hwnd, out RECT r) { GetWindowRect(hwnd, out r); }
    }
}
