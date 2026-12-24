using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace LightSnap
{
    /// <summary>
    /// Floating "recording" indicator. It stays on top, can be dragged by its body and is
    /// excluded from screen captures (WDA_EXCLUDEFROMCAPTURE) so it never appears in the video.
    /// </summary>
    internal sealed class RecordingHud : Form
    {
        private const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;

        private readonly Timer timer;
        private readonly Font font;
        private readonly Font fontSmall;
        private DateTime started;
        private bool dragging;
        private Point dragStart;
        private Point originAtDrag;
        private string status = "录制中";
        private bool busy;

        public event EventHandler StopRequested;

        public RecordingHud(string format)
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            ShowInTaskbar = false;
            TopMost = true;
            BackColor = Color.FromArgb(30, 32, 38);
            DoubleBuffered = true;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint, true);
            font = Ui.CreateFont(10f, true);
            fontSmall = Ui.CreateFont(8.5f, false);

            Size = new Size(Ui.S(210), Ui.S(52));
            Rectangle vs = Native.VirtualScreen();
            Location = new Point(vs.Right - Width - Ui.S(28), vs.Top + Ui.S(28));
            status = format == "gif" ? "录制 GIF" : "录制 MP4";

            timer = new Timer();
            timer.Interval = 500;
            timer.Tick += delegate
            {
                Invalidate();
            };
            timer.Start();
        }

        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= Native.WS_EX_TOOLWINDOW;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                uint affinity;
                if (!Native.GetWindowDisplayAffinity(Handle, out affinity))
                {
                    Native.SetWindowDisplayAffinity(Handle, WDA_EXCLUDEFROMCAPTURE);
                }
            }
            catch (Exception)
            {
            }
        }

        public void MarkStarted()
        {
            started = DateTime.Now;
        }

        public void MarkSaving()
        {
            busy = true;
            status = "正在保存…";
            timer.Stop();
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Rectangle full = ClientRectangle;
            using (GraphicsPath path = Ui.RoundRect(new Rectangle(0, 0, full.Width - 1, full.Height - 1), Ui.S(8)))
            using (SolidBrush bg = new SolidBrush(Color.FromArgb(242, 26, 28, 34)))
            using (Pen border = new Pen(Ui.PanelBorder))
            {
                g.FillPath(bg, path);
                g.DrawPath(border, path);
            }

            int dot = Ui.S(10);
            int dotX = Ui.S(14);
            int dotY = Ui.S(18);
            bool blink = !busy && ((DateTime.Now.Millisecond / 500) % 2 == 0);
            using (SolidBrush brush = new SolidBrush(blink ? Ui.Danger : Color.FromArgb(150, Ui.Danger)))
            {
                g.FillEllipse(brush, dotX, dotY, dot, dot);
            }

            TimeSpan elapsed = busy ? TimeSpan.Zero : DateTime.Now - started;
            string time = string.Format("{0:00}:{1:00}", (int)elapsed.TotalMinutes, elapsed.Seconds);
            Ui.DrawText(g, status, font, Ui.TextMain, new Point(dotX + dot + Ui.S(8), Ui.S(11)));

            Size timeSize = Ui.Measure(time, font);
            Ui.DrawText(g, time, font, Ui.Danger, new Point(full.Width - timeSize.Width - Ui.S(14), Ui.S(11)));

            string hint = busy ? "请稍候" : "热键或点击此处停止";
            Ui.DrawText(g, hint, fontSmall, Ui.TextSub, new Point(dotX, Ui.S(32)));

            // stop button
            Rectangle stop = new Rectangle(full.Width - Ui.S(34), Ui.S(30), Ui.S(22), Ui.S(14));
            Ui.FillRound(g, stop, Ui.S(3), busy ? Color.FromArgb(90, 96, 106) : Ui.Danger);
        }

        private Rectangle StopButton
        {
            get { return new Rectangle(Width - Ui.S(34), Ui.S(30), Ui.S(22), Ui.S(14)); }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                if (StopButton.Contains(e.Location))
                {
                    if (!busy && StopRequested != null) StopRequested(this, EventArgs.Empty);
                    return;
                }
                dragging = true;
                dragStart = Cursor.Position;
                originAtDrag = Location;
            }
            base.OnMouseDown(e);
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            if (dragging)
            {
                Point now = Cursor.Position;
                Location = new Point(originAtDrag.X + now.X - dragStart.X, originAtDrag.Y + now.Y - dragStart.Y);
            }
            Cursor = StopButton.Contains(e.Location) ? Cursors.Hand : Cursors.SizeAll;
            base.OnMouseMove(e);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            dragging = false;
            base.OnMouseUp(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (timer != null) timer.Dispose();
                if (font != null) font.Dispose();
                if (fontSmall != null) fontSmall.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
