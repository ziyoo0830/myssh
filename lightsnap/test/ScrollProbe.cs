using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace LightSnapTest
{
    /// <summary>Finds a scroll delivery method that the test window actually reacts to.</summary>
    internal static class ScrollProbe
    {
        [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr wp, IntPtr lp);
        [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr h, int msg, IntPtr wp, IntPtr lp);
        [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(POINT pt);
        [DllImport("user32.dll")] private static extern bool ScreenToClient(IntPtr h, ref POINT pt);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr ChildWindowFromPoint(IntPtr parent, POINT pt);

        [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X; public int Y; }
        [StructLayout(LayoutKind.Sequential)] private struct RECT { public int Left, Top, Right, Bottom; }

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
            Console.WriteLine("hwnd=" + hwnd + " rect=" + r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom);

            POINT screenPt = new POINT { X = r.Left + 200, Y = r.Top + 200 };
            IntPtr deep = WindowFromPoint(screenPt);
            IntPtr root = GetAncestor(deep, 2);
            Console.WriteLine("WindowFromPoint=" + deep + " root=" + root + " (hwnd=" + hwnd + ")");

            Bitmap before = Grab(hwnd, r);
            int beforeHash = Hash(before);

            // Strategy A: SendMessage to root with screen coords (current implementation)
            POINT p1 = screenPt;
            ScreenToClient(hwnd, ref p1);
            SendMessage(hwnd, 0x020A, new IntPtr((-120 << 16)), new IntPtr((p1.Y << 16) | p1.X));
            System.Threading.Thread.Sleep(350);
            Bitmap afterA = Grab(hwnd, r);
            Console.WriteLine("A SendMessage(root, client coords): changed=" + (Hash(afterA) != beforeHash));

            // Strategy B: SendMessage to the deepest window
            POINT p2 = screenPt;
            ScreenToClient(deep, ref p2);
            SendMessage(deep, 0x020A, new IntPtr((-120 << 16)), new IntPtr((p2.Y << 16) | p2.X));
            System.Threading.Thread.Sleep(350);
            Bitmap afterB = Grab(hwnd, r);
            Console.WriteLine("B SendMessage(deep, client coords): changed=" + (Hash(afterB) != Hash(afterA)));

            // Strategy C: SendMessage with SCREEN coords (what some apps expect)
            SendMessage(hwnd, 0x020A, new IntPtr((-120 << 16)), new IntPtr((screenPt.Y << 16) | screenPt.X));
            System.Threading.Thread.Sleep(350);
            Bitmap afterC = Grab(hwnd, r);
            Console.WriteLine("C SendMessage(root, screen coords): changed=" + (Hash(afterC) != Hash(afterB)));

            // Strategy D: WM_VSCROLL SB_LINEDOWN
            SendMessage(hwnd, 0x0115, new IntPtr(1), IntPtr.Zero);
            System.Threading.Thread.Sleep(350);
            Bitmap afterD = Grab(hwnd, r);
            Console.WriteLine("D WM_VSCROLL SB_LINEDOWN: changed=" + (Hash(afterD) != Hash(afterC)));

            // Strategy E: move cursor over the window then post wheel
            SetCursorPos(screenPt.X, screenPt.Y);
            System.Threading.Thread.Sleep(100);
            POINT p3 = screenPt;
            ScreenToClient(deep, ref p3);
            PostMessage(deep, 0x020A, new IntPtr((-120 << 16)), new IntPtr((p3.Y << 16) | p3.X));
            System.Threading.Thread.Sleep(350);
            Bitmap afterE = Grab(hwnd, r);
            Console.WriteLine("E PostMessage(deep): changed=" + (Hash(afterE) != Hash(afterD)));

            try { proc.Kill(); } catch (Exception) { }
            Environment.Exit(0);
        }

        private static Bitmap Grab(IntPtr hwnd, RECT r)
        {
            Bitmap bmp = new Bitmap(Math.Max(1, r.Right - r.Left), Math.Max(1, r.Bottom - r.Top), PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(bmp))
            {
                IntPtr hdc = g.GetHdc();
                PrintWindow(hwnd, hdc, 2);
                g.ReleaseHdc(hdc);
            }
            return bmp;
        }

        private static int Hash(Bitmap bmp)
        {
            int h = 17;
            for (int y = 0; y < bmp.Height; y += 7)
                for (int x = 0; x < bmp.Width; x += 7)
                    h = h * 31 + bmp.GetPixel(x, y).ToArgb();
            return h;
        }
    }
}
