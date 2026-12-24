using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace LightSnap
{
    /// <summary>Full-virtual-screen translucent overlay used by the selection and window pickers.</summary>
    internal class OverlayBase : Form
    {
        protected Rectangle screenRect;
        protected Bitmap screen;   // bright snapshot of the desktop
        protected Bitmap dimmed;   // dimmed copy, painted as backdrop
        protected Font fontLabel;
        protected Font fontHint;

        public OverlayBase(int dimAlpha)
        {
            screenRect = Native.VirtualScreen();
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = screenRect;
            TopMost = true;
            ShowInTaskbar = false;
            KeyPreview = true;
            BackColor = Color.Black;
            DoubleBuffered = true;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint, true);
            Cursor = Cursors.Cross;
            fontLabel = Ui.CreateFont(9.5f, false);
            fontHint = Ui.CreateFont(10f, false);

            screen = Snapshot.CaptureVirtualScreen(false);
            if (screen != null)
            {
                dimmed = Snapshot.Dim(screen, dimAlpha);
            }
        }

        protected void PaintBackdrop(Graphics g)
        {
            if (dimmed != null)
            {
                g.DrawImageUnscaled(dimmed, 0, 0);
            }
            else
            {
                using (SolidBrush brush = new SolidBrush(Color.FromArgb(160, 0, 0, 0)))
                {
                    g.FillRectangle(brush, ClientRectangle);
                }
            }
        }

        protected Rectangle ToClient(Rectangle screenCoords)
        {
            return new Rectangle(screenCoords.X - screenRect.X, screenCoords.Y - screenRect.Y, screenCoords.Width, screenCoords.Height);
        }

        protected Point ScreenPoint(Point clientPoint)
        {
            return new Point(clientPoint.X + screenRect.X, clientPoint.Y + screenRect.Y);
        }

        /// <summary>Window (top level) under a screen point, ignoring our own windows.</summary>
        protected IntPtr WindowUnder(Point screenPoint)
        {
            POINT pt = new POINT(screenPoint.X, screenPoint.Y);
            IntPtr hwnd = Native.WindowFromPoint(pt);
            if (hwnd == IntPtr.Zero) return IntPtr.Zero;
            hwnd = Native.GetAncestor(hwnd, Native.GA_ROOT);
            if (hwnd == IntPtr.Zero || hwnd == Handle) return IntPtr.Zero;
            uint pid;
            Native.GetWindowThreadProcessId(hwnd, out pid);
            if (pid == (uint)System.Diagnostics.Process.GetCurrentProcess().Id) return IntPtr.Zero;
            return hwnd;
        }

        protected void DrawSizeTag(Graphics g, Rectangle clientSel, string text)
        {
            Size size = Ui.Measure(text, fontLabel);
            int pad = Ui.S(5);
            int w = size.Width + pad * 2;
            int h = size.Height + pad * 2;
            int x = clientSel.Right + Ui.S(8);
            int y = clientSel.Bottom + Ui.S(8);
            if (x + w > ClientSize.Width) x = Math.Max(0, clientSel.Left - w - Ui.S(8));
            if (y + h > ClientSize.Height) y = Math.Max(0, clientSel.Top - h - Ui.S(8));
            Rectangle box = new Rectangle(x, y, w, h);
            Ui.FillRound(g, box, Ui.S(4), Color.FromArgb(235, 20, 22, 26));
            Ui.DrawText(g, text, fontLabel, Ui.TextMain, box, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (screen != null) screen.Dispose();
                if (dimmed != null) dimmed.Dispose();
                if (fontLabel != null) fontLabel.Dispose();
                if (fontHint != null) fontHint.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    /// <summary>Drag a rectangle, then capture it. Double click captures the whole screen.</summary>
    internal sealed class RegionOverlay : OverlayBase
    {
        public Bitmap Result;
        public Rectangle ResultRect;   // screen coordinates

        private Point startClient;
        private Point currentClient;
        private bool dragging;
        private Rectangle selection;   // screen coordinates, empty when none
        private bool closing;

        public RegionOverlay() : base(112)
        {
            MouseDown += OnDown;
            MouseMove += OnMove;
            MouseUp += OnUp;
            MouseDoubleClick += OnDoubleClick;
            KeyDown += OnKeyDown;
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Activate();
            SetForegroundWindowSafe();
        }

        private void SetForegroundWindowSafe()
        {
            try
            {
                Native.SetForegroundWindow(Handle);
            }
            catch (Exception)
            {
            }
        }

        private void OnDown(object sender, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            dragging = true;
            startClient = e.Location;
            currentClient = e.Location;
            selection = Rectangle.Empty;
            Invalidate();
        }

        private void OnMove(object sender, MouseEventArgs e)
        {
            currentClient = e.Location;
            if (dragging)
            {
                selection = Normalize(startClient, currentClient);
                Invalidate();
            }
            else
            {
                Invalidate();
            }
        }

        private void OnUp(object sender, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            if (!dragging) return;
            dragging = false;
            Rectangle sel = Normalize(startClient, e.Location);
            if (sel.Width < Ui.S(4) || sel.Height < Ui.S(4))
            {
                selection = Rectangle.Empty;
                Invalidate();
                return;
            }
            selection = sel;
            Confirm(sel);
        }

        private void OnDoubleClick(object sender, MouseEventArgs e)
        {
            if (dragging) return;
            Rectangle full = new Rectangle(screenRect.X, screenRect.Y, screenRect.Width, screenRect.Height);
            Confirm(full);
        }

        private void OnKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Escape)
            {
                closing = true;
                Result = null;
                Close();
            }
        }

        private Rectangle Normalize(Point a, Point b)
        {
            int left = Math.Min(a.X, b.X);
            int top = Math.Min(a.Y, b.Y);
            int right = Math.Max(a.X, b.X);
            int bottom = Math.Max(a.Y, b.Y);
            left = Math.Max(0, left);
            top = Math.Max(0, top);
            right = Math.Min(ClientSize.Width, right);
            bottom = Math.Min(ClientSize.Height, bottom);
            return new Rectangle(ScreenPoint(new Point(left, top)), new Size(right - left, bottom - top));
        }

        private void Confirm(Rectangle screenSel)
        {
            closing = true;
            try
            {
                Rectangle local = new Rectangle(screenSel.X - screenRect.X, screenSel.Y - screenRect.Y, screenSel.Width, screenSel.Height);
                if (screen != null)
                {
                    Result = Snapshot.Crop(screen, local);
                    ResultRect = screenSel;
                }
                else
                {
                    Result = Snapshot.CaptureRect(screenSel, false);
                    ResultRect = screenSel;
                }
            }
            finally
            {
                Close();
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!closing)
            {
                Result = null;
            }
            base.OnFormClosing(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            PaintBackdrop(g);

            Rectangle sel = selection;
            if (sel.Width > 0 && sel.Height > 0)
            {
                Rectangle client = ToClient(sel);
                if (screen != null)
                {
                    g.DrawImage(screen, client, client, GraphicsUnit.Pixel);
                }
                // border
                using (Pen pen = new Pen(Ui.Accent, 1.5f))
                {
                    g.DrawRectangle(pen, client.X, client.Y, client.Width - 1, client.Height - 1);
                }
                if (!dragging)
                {
                    DrawHandles(g, client);
                }
                DrawSizeTag(g, client, sel.Width + " × " + sel.Height);
            }

            if (dragging)
            {
                using (Pen pen = new Pen(Color.FromArgb(150, 255, 255, 255), 1f))
                {
                    pen.DashStyle = DashStyle.Dot;
                    g.DrawLine(pen, 0, currentClient.Y, ClientSize.Width, currentClient.Y);
                    g.DrawLine(pen, currentClient.X, 0, currentClient.X, ClientSize.Height);
                }
            }

            DrawHint(g, "拖动鼠标选择区域　·　双击 = 全屏　·　Esc = 取消");
        }

        private void DrawHint(Graphics g, string text)
        {
            Size size = Ui.Measure(text, fontHint);
            int padX = Ui.S(14);
            int padY = Ui.S(7);
            int w = size.Width + padX * 2;
            int h = size.Height + padY * 2;
            int x = (ClientSize.Width - w) / 2;
            int y = Ui.S(24);
            Rectangle box = new Rectangle(x, y, w, h);
            Ui.FillRound(g, box, Ui.S(6), Color.FromArgb(220, 20, 22, 26));
            Ui.DrawText(g, text, fontHint, Ui.TextMain, box, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }

        private void DrawHandles(Graphics g, Rectangle r)
        {
            int s = Ui.S(6);
            Point[] pts = new Point[]
            {
                new Point(r.Left, r.Top), new Point(r.Left + r.Width / 2, r.Top), new Point(r.Right, r.Top),
                new Point(r.Left, r.Top + r.Height / 2), new Point(r.Right, r.Top + r.Height / 2),
                new Point(r.Left, r.Bottom), new Point(r.Left + r.Width / 2, r.Bottom), new Point(r.Right, r.Bottom)
            };
            using (SolidBrush brush = new SolidBrush(Color.White))
            {
                foreach (Point p in pts)
                {
                    g.FillRectangle(brush, p.X - s / 2, p.Y - s / 2, s, s);
                }
            }
        }
    }

    /// <summary>Hover over a window and click it to choose the target for a long screenshot.</summary>
    internal sealed class WindowPicker : OverlayBase
    {
        public IntPtr Selected;

        private IntPtr hover;
        private Rectangle hoverRect;

        public WindowPicker() : base(80)
        {
            MouseMove += delegate(object sender, MouseEventArgs e)
            {
                IntPtr candidate = WindowUnder(ScreenPoint(e.Location));
                if (candidate != hover)
                {
                    hover = candidate;
                    RECT r;
                    if (hover != IntPtr.Zero && Native.GetWindowRect(hover, out r))
                    {
                        hoverRect = r.ToRect();
                    }
                    else
                    {
                        hoverRect = Rectangle.Empty;
                    }
                    Invalidate();
                }
                else if (hover != IntPtr.Zero)
                {
                    Invalidate();
                }
            };
            MouseClick += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Left) return;
                IntPtr candidate = WindowUnder(ScreenPoint(e.Location));
                if (candidate == IntPtr.Zero) return;
                Selected = candidate;
                Close();
            };
            KeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.Escape)
                {
                    Selected = IntPtr.Zero;
                    Close();
                }
            };
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Activate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            PaintBackdrop(g);

            if (hoverRect.Width > 0 && hoverRect.Height > 0)
            {
                Rectangle client = ToClient(hoverRect);
                if (screen != null)
                {
                    g.DrawImage(screen, client, client, GraphicsUnit.Pixel);
                }
                using (Pen pen = new Pen(Ui.Accent, 2.5f))
                {
                    g.DrawRectangle(pen, client.X, client.Y, client.Width - 1, client.Height - 1);
                }
                string title = GetTitle(hover);
                if (title.Length > 0)
                {
                    Size size = Ui.Measure(title, fontLabel);
                    Rectangle box = new Rectangle(client.Left, Math.Max(0, client.Top - Ui.S(26)), size.Width + Ui.S(12), Ui.S(22));
                    Ui.FillRound(g, box, Ui.S(4), Color.FromArgb(235, 20, 22, 26));
                    Ui.DrawText(g, title, fontLabel, Ui.TextMain, box, TextFormatFlags.Left | TextFormatFlags.VerticalCenter);
                }
            }

            string hint = "单击要截取的窗口　·　Esc = 取消";
            Size hs = Ui.Measure(hint, fontHint);
            int padX = Ui.S(14);
            int padY = Ui.S(7);
            Rectangle hintBox = new Rectangle((ClientSize.Width - hs.Width - padX * 2) / 2, Ui.S(24), hs.Width + padX * 2, hs.Height + padY * 2);
            Ui.FillRound(g, hintBox, Ui.S(6), Color.FromArgb(220, 20, 22, 26));
            Ui.DrawText(g, hint, fontHint, Ui.TextMain, hintBox, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }

        private static string GetTitle(IntPtr hwnd)
        {
            System.Text.StringBuilder sb = new System.Text.StringBuilder(256);
            Native.GetWindowText(hwnd, sb, sb.Capacity);
            return sb.ToString();
        }
    }
}
