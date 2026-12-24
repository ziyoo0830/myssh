using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace LightSnap
{
    internal static class Ui
    {
        public static float Scale = 1f;

        public static readonly Color Accent = Color.FromArgb(255, 0, 153, 255);
        public static readonly Color PanelBg = Color.FromArgb(242, 28, 30, 36);
        public static readonly Color PanelBorder = Color.FromArgb(255, 64, 68, 78);
        public static readonly Color ButtonHover = Color.FromArgb(255, 52, 57, 67);
        public static readonly Color TextMain = Color.FromArgb(255, 235, 237, 241);
        public static readonly Color TextSub = Color.FromArgb(255, 150, 155, 165);
        public static readonly Color Danger = Color.FromArgb(255, 255, 92, 92);
        public static readonly Color Ok = Color.FromArgb(255, 74, 222, 128);

        public static void InitScale()
        {
            Scale = Math.Max(1f, Math.Min(2.5f, Native.PrimaryDpi() / 96f));
        }

        public static int S(float value)
        {
            return (int)Math.Round(value * Scale);
        }

        public static float F(float value)
        {
            return value * Scale;
        }

        public static Font CreateFont(float size, bool bold)
        {
            string[] names = new string[] { "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI" };
            foreach (string name in names)
            {
                try
                {
                    Font probe = new Font(name, size, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Point);
                    if (string.Equals(probe.FontFamily.Name, name, StringComparison.OrdinalIgnoreCase))
                    {
                        return probe;
                    }
                    probe.Dispose();
                }
                catch (Exception)
                {
                }
            }
            return new Font("Arial", size, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Point);
        }

        public static GraphicsPath RoundRect(Rectangle r, int radius)
        {
            GraphicsPath path = new GraphicsPath();
            int d = Math.Max(1, Math.Min(radius * 2, Math.Min(r.Width, r.Height)));
            if (d <= 2)
            {
                path.AddRectangle(r);
                path.CloseFigure();
                return path;
            }
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d - 1, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d - 1, r.Bottom - d - 1, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d - 1, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        public static void FillRound(Graphics g, Rectangle r, int radius, Color color)
        {
            SmoothingMode mode = g.SmoothingMode;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (GraphicsPath path = RoundRect(r, radius))
            using (SolidBrush brush = new SolidBrush(color))
            {
                g.FillPath(brush, path);
            }
            g.SmoothingMode = mode;
        }

        public static void DrawRound(Graphics g, Rectangle r, int radius, Color color, float width)
        {
            SmoothingMode mode = g.SmoothingMode;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (GraphicsPath path = RoundRect(r, radius))
            using (Pen pen = new Pen(color, width))
            {
                g.DrawPath(pen, path);
            }
            g.SmoothingMode = mode;
        }

        public static void DrawPanel(Graphics g, Rectangle r, int radius)
        {
            SmoothingMode mode = g.SmoothingMode;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (GraphicsPath path = RoundRect(r, radius))
            using (SolidBrush shadow = new SolidBrush(Color.FromArgb(70, 0, 0, 0)))
            {
                Rectangle sr = r;
                sr.Offset(0, 3);
                using (GraphicsPath sp = RoundRect(sr, radius))
                {
                    g.FillPath(shadow, sp);
                }
                g.FillPath(new SolidBrush(PanelBg), path);
                using (Pen pen = new Pen(PanelBorder, 1f))
                {
                    g.DrawPath(pen, path);
                }
            }
            g.SmoothingMode = mode;
        }

        public static void DrawText(Graphics g, string text, Font font, Color color, Rectangle bounds, TextFormatFlags flags)
        {
            TextRenderer.DrawText(g, text, font, bounds, color, flags | TextFormatFlags.NoPrefix);
        }

        public static void DrawText(Graphics g, string text, Font font, Color color, Point origin)
        {
            TextRenderer.DrawText(g, text, font, origin, color, TextFormatFlags.NoPrefix);
        }

        public static Size Measure(string text, Font font)
        {
            return TextRenderer.MeasureText(text, font, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPrefix);
        }

        // Line-art icons drawn with GDI+, so the tool needs no image assets.
        public static void DrawIcon(Graphics g, string kind, Rectangle box, Color color, float stroke)
        {
            SmoothingMode mode = g.SmoothingMode;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float x = box.X + 0.5f;
            float y = box.Y + 0.5f;
            float w = box.Width - 1f;
            float h = box.Height - 1f;
            using (Pen pen = new Pen(color, stroke))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;

                switch (kind)
                {
                    case "save":
                    {
                        float tray = h * 0.42f;
                        g.DrawLine(pen, x + 1f, y + h - tray, x + w - 1f, y + h - tray);
                        g.DrawLine(pen, x + 1f, y + h - tray, x + 1f, y + h - 1f);
                        g.DrawLine(pen, x + w - 1f, y + h - tray, x + w - 1f, y + h - 1f);
                        g.DrawLine(pen, x + 1f, y + h - 1f, x + w - 1f, y + h - 1f);
                        g.DrawLine(pen, x + w / 2f, y + 1f, x + w / 2f, y + h - tray - 4f);
                        g.DrawLine(pen, x + w / 2f - 3f, y + h - tray - 7f, x + w / 2f, y + h - tray - 4f);
                        g.DrawLine(pen, x + w / 2f + 3f, y + h - tray - 7f, x + w / 2f, y + h - tray - 4f);
                        break;
                    }
                    case "long":
                    {
                        Rectangle r = Rectangle.Round(new RectangleF(x + w * 0.26f, y, w * 0.48f, h));
                        g.DrawRectangle(pen, r);
                        g.DrawLine(pen, x + w / 2f, y + 2.5f, x + w / 2f, y + h * 0.34f);
                        g.DrawLine(pen, x + w / 2f - 2.5f, y + 5.5f, x + w / 2f, y + 2.5f);
                        g.DrawLine(pen, x + w / 2f + 2.5f, y + 5.5f, x + w / 2f, y + 2.5f);
                        g.DrawLine(pen, x + w / 2f, y + h - 2.5f, x + w / 2f, y + h * 0.66f);
                        g.DrawLine(pen, x + w / 2f - 2.5f, y + h - 5.5f, x + w / 2f, y + h - 2.5f);
                        g.DrawLine(pen, x + w / 2f + 2.5f, y + h - 5.5f, x + w / 2f, y + h - 2.5f);
                        break;
                    }
                    case "cancel":
                    case "close":
                    {
                        float pad = w * 0.24f;
                        g.DrawLine(pen, x + pad, y + pad, x + w - pad, y + h - pad);
                        g.DrawLine(pen, x + w - pad, y + pad, x + pad, y + h - pad);
                        break;
                    }
                    case "done":
                    {
                        g.DrawLine(pen, x + w * 0.12f, y + h * 0.52f, x + w * 0.4f, y + h * 0.8f);
                        g.DrawLine(pen, x + w * 0.4f, y + h * 0.8f, x + w * 0.9f, y + h * 0.2f);
                        break;
                    }
                    case "undo":
                    {
                        g.DrawArc(pen, x + w * 0.14f, y + h * 0.22f, w * 0.72f, h * 0.66f, 205f, -250f);
                        g.DrawLine(pen, x + w * 0.14f, y + h * 0.28f, x + w * 0.14f, y + h * 0.6f);
                        g.DrawLine(pen, x + w * 0.14f, y + h * 0.28f, x + w * 0.44f, y + h * 0.26f);
                        break;
                    }
                    case "capture":
                    {
                        g.DrawRectangle(pen, x + 1f, y + 1f, w - 2f, h - 2f);
                        g.DrawLine(pen, x + w * 0.5f, y + 3.5f, x + w * 0.5f, y + h - 3.5f);
                        g.DrawLine(pen, x + w * 0.5f - 3f, y + h - 6.5f, x + w * 0.5f, y + h - 3.5f);
                        g.DrawLine(pen, x + w * 0.5f + 3f, y + h - 6.5f, x + w * 0.5f, y + h - 3.5f);
                        break;
                    }
                    case "folder":
                    {
                        Rectangle body = Rectangle.Round(new RectangleF(x + 0.5f, y + h * 0.25f, w - 1f, h * 0.68f));
                        g.DrawRectangle(pen, body);
                        g.DrawLine(pen, x + 0.5f, y + h * 0.25f, x + w * 0.38f, y + h * 0.25f);
                        g.DrawLine(pen, x + w * 0.38f, y + h * 0.25f, x + w * 0.5f, y + h * 0.12f);
                        g.DrawLine(pen, x + w * 0.5f, y + h * 0.12f, x + w * 0.86f, y + h * 0.12f);
                        g.DrawLine(pen, x + w * 0.86f, y + h * 0.12f, x + w * 0.92f, y + h * 0.25f);
                        g.DrawLine(pen, x + w * 0.92f, y + h * 0.25f, x + w - 0.5f, y + h * 0.25f);
                        break;
                    }
                    default:
                    {
                        g.DrawRectangle(pen, x + 0.5f, y + 0.5f, w - 1f, h - 1f);
                        break;
                    }
                }
            }
            g.SmoothingMode = mode;
        }

        public static Icon BuildAppIcon(int size)
        {
            Bitmap bmp = new Bitmap(size, size, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                Rectangle outer = new Rectangle(0, 0, size, size);
                int radius = Math.Max(2, size / 5);
                using (GraphicsPath bg = RoundRect(outer, radius))
                using (LinearGradientBrush grad = new LinearGradientBrush(outer, Color.FromArgb(255, 34, 168, 255), Color.FromArgb(255, 0, 104, 214), 90f))
                {
                    g.FillPath(grad, bg);
                }
                Color white = Color.FromArgb(255, 255, 255, 255);
                float stroke = Math.Max(1.3f, size / 12f);
                int pad = Math.Max(3, size / 4);
                Rectangle frame = new Rectangle(pad, pad, size - pad * 2, size - pad * 2);
                float arm = frame.Width * 0.45f;
                using (Pen pen = new Pen(white, stroke))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    g.DrawLine(pen, frame.Left, frame.Top + arm, frame.Left, frame.Top);
                    g.DrawLine(pen, frame.Left, frame.Top, frame.Left + arm, frame.Top);
                    g.DrawLine(pen, frame.Right - arm, frame.Top, frame.Right, frame.Top);
                    g.DrawLine(pen, frame.Right, frame.Top, frame.Right, frame.Top + arm);
                    g.DrawLine(pen, frame.Left, frame.Bottom - arm, frame.Left, frame.Bottom);
                    g.DrawLine(pen, frame.Left, frame.Bottom, frame.Left + arm, frame.Bottom);
                    g.DrawLine(pen, frame.Right - arm, frame.Bottom, frame.Right, frame.Bottom);
                    g.DrawLine(pen, frame.Right, frame.Bottom, frame.Right, frame.Bottom - arm);
                }
            }
            return Icon.FromHandle(bmp.GetHicon());
        }
    }
}
