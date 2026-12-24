using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace LightSnapTest
{
    /// <summary>Compares several shift-estimation strategies on real frames.</summary>
    internal static class Analyze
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
            string outDir = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "lightsnap-analyze");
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

            RECT r;
            GetWindowRect(hwnd, out r);
            Bitmap a = Grab(hwnd, r);
            // one wheel notch down
            POINT pt = new POINT { X = r.Left + 100, Y = r.Top + 100 };
            IntPtr target = WindowFromPoint(pt);
            IntPtr root = GetAncestor(target, 2);
            if (root != hwnd) target = hwnd;
            ScreenToClient(target, ref pt);
            SendMessage(target, 0x020A, new IntPtr((-120 << 16) & unchecked((int)0xFFFF0000)), new IntPtr((pt.Y << 16) | pt.X));
            System.Threading.Thread.Sleep(400);
            Bitmap b = Grab(hwnd, r);

            int w = Math.Min(a.Width, b.Width);
            int h = Math.Min(a.Height, b.Height);
            byte[] ga = Gray(a, w, h);
            byte[] gb = Gray(b, w, h);

            // client region approximation: skip title bar
            int top = 31;
            int left = 8;
            int right = w - 8;
            int bottom = h - 8;

            Console.WriteLine("=== absolute difference by shift (row mean) ===");
            for (int s = 0; s <= 200; s += 4)
            {
                double sum = 0;
                int n = 0;
                for (int y = top + s; y < bottom; y += 2)
                {
                    int ya = y * w;
                    int yb = (y - s) * w;
                    for (int x = left; x < right; x += 4)
                    {
                        sum += Math.Abs(ga[ya + x] - gb[yb + x]);
                        n++;
                    }
                }
                Console.WriteLine("s=" + s + " mad=" + (sum / n).ToString("F2"));
            }

            Console.WriteLine("=== per-row difference between a and b at same position ===");
            int changed = 0;
            for (int y = top; y < bottom; y++)
            {
                double sum = 0;
                for (int x = left; x < right; x += 4) sum += Math.Abs(ga[y * w + x] - gb[y * w + x]);
                if (sum > 1000) changed++;
            }
            Console.WriteLine("rows changed=" + changed + " of " + (bottom - top));

            try { proc.Kill(); } catch (Exception) { }
            Environment.Exit(0);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT { public int X; public int Y; }
        [StructLayout(LayoutKind.Sequential)]
        private struct RECT { public int Left, Top, Right, Bottom; }

        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(POINT pt);
        [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h, uint flags);
        [DllImport("user32.dll")] private static extern bool ScreenToClient(IntPtr h, ref POINT pt);
        [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr wp, IntPtr lp);
        [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);

        private static Bitmap Grab(IntPtr hwnd, RECT r)
        {
            Bitmap bmp = new Bitmap(r.Right - r.Left, r.Bottom - r.Top, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(bmp))
            {
                IntPtr hdc = g.GetHdc();
                PrintWindow(hwnd, hdc, 2);
                g.ReleaseHdc(hdc);
            }
            return bmp;
        }

        private static byte[] Gray(Bitmap bmp, int w, int h)
        {
            byte[] gray = new byte[w * h];
            BitmapData d = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, bmp.PixelFormat);
            byte[] raw = new byte[d.Stride * h];
            Marshal.Copy(d.Scan0, raw, 0, raw.Length);
            bmp.UnlockBits(d);
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                {
                    int p = y * d.Stride + x * 4;
                    gray[y * w + x] = (byte)((raw[p] * 29 + raw[p + 1] * 150 + raw[p + 2] * 77) >> 8);
                }
            return gray;
        }
    }
}
