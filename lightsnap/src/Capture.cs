using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;

namespace LightSnap
{
    /// <summary>Screen grabbing and the long-screenshot stitching engine.</summary>
    internal static class Snapshot
    {
        /// <summary>Diagnostics sink used by the tests; stays null in normal use.</summary>
        public static Action<string> TraceSink = null;

        public static void SetTrace(Action<string> sink)
        {
            TraceSink = sink;
        }

        private static void Log(string message)
        {
            Action<string> sink = TraceSink;
            if (sink != null) sink(message);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct CURSORINFO
        {
            public int cbSize;
            public int flags;
            public IntPtr hCursor;
            public POINT ptScreenPos;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ICONINFO
        {
            public int fIcon;
            public int xHotspot;
            public int yHotspot;
            public IntPtr hbmMask;
            public IntPtr hbmColor;
        }

        [DllImport("user32.dll")]
        private static extern bool GetCursorInfo(ref CURSORINFO pci);

        [DllImport("user32.dll")]
        private static extern bool GetIconInfo(IntPtr hIcon, out ICONINFO piconinfo);

        [DllImport("user32.dll")]
        private static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr hIcon, int cx, int cy, int istep, IntPtr hbrFlickerFreeDraw, int diFlags);

        // ---------- basic capture ----------

        public static Bitmap CaptureVirtualScreen(bool includeCursor)
        {
            Rectangle vs = Native.VirtualScreen();
            if (vs.Width <= 0 || vs.Height <= 0) return null;
            Bitmap bmp = new Bitmap(vs.Width, vs.Height, PixelFormat.Format32bppRgb);
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.CopyFromScreen(vs.X, vs.Y, 0, 0, vs.Size, CopyPixelOperation.SourceCopy);
                if (includeCursor) DrawCursor(g, vs.Location);
            }
            return bmp;
        }

        public static Bitmap CaptureRect(Rectangle rect, bool includeCursor)
        {
            if (rect.Width <= 0 || rect.Height <= 0) return null;
            Bitmap bmp = new Bitmap(rect.Width, rect.Height, PixelFormat.Format32bppRgb);
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.CopyFromScreen(rect.X, rect.Y, 0, 0, rect.Size, CopyPixelOperation.SourceCopy);
                if (includeCursor) DrawCursor(g, rect.Location);
            }
            return bmp;
        }

        private static void DrawCursor(Graphics g, Point origin)
        {
            try
            {
                CURSORINFO ci = new CURSORINFO();
                ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
                if (!GetCursorInfo(ref ci)) return;
                if (ci.flags != 1) return;
                ICONINFO ii;
                if (!GetIconInfo(ci.hCursor, out ii)) return;
                int x = ci.ptScreenPos.X - ii.xHotspot - origin.X;
                int y = ci.ptScreenPos.Y - ii.yHotspot - origin.Y;
                IntPtr hdc = g.GetHdc();
                try
                {
                    DrawIconEx(hdc, x, y, ci.hCursor, 0, 0, 0, IntPtr.Zero, 0x0003);
                }
                finally
                {
                    g.ReleaseHdc(hdc);
                }
            }
            catch (Exception)
            {
            }
        }

        public static Bitmap Copy(Bitmap source)
        {
            if (source == null) return null;
            Bitmap copy = new Bitmap(source.Width, source.Height, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(copy))
            {
                g.DrawImageUnscaled(source, 0, 0);
            }
            return copy;
        }

        /// <summary>Returns a copy of source with every pixel forced to the given alpha (for the dim mask).</summary>
        public static Bitmap Dim(Bitmap source, int alpha)
        {
            Bitmap copy = new Bitmap(source.Width, source.Height, PixelFormat.Format32bppArgb);
            Rectangle rect = new Rectangle(0, 0, source.Width, source.Height);
            BitmapData src = source.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
            BitmapData dst = copy.LockBits(rect, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
            try
            {
                int bytes = src.Stride * src.Height;
                byte[] buffer = new byte[bytes];
                Marshal.Copy(src.Scan0, buffer, 0, bytes);
                for (int i = 0; i < bytes; i += 4)
                {
                    buffer[i] = 0;
                    buffer[i + 1] = 0;
                    buffer[i + 2] = 0;
                    buffer[i + 3] = (byte)alpha;
                }
                Marshal.Copy(buffer, 0, dst.Scan0, bytes);
            }
            finally
            {
                source.UnlockBits(src);
                copy.UnlockBits(dst);
            }
            return copy;
        }

        public static Bitmap Crop(Bitmap source, Rectangle r)
        {
            if (source == null) return null;
            r = Rectangle.Intersect(new Rectangle(0, 0, source.Width, source.Height), r);
            if (r.Width <= 0 || r.Height <= 0) return null;
            Bitmap bmp = new Bitmap(r.Width, r.Height, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.DrawImage(source, new Rectangle(0, 0, r.Width, r.Height), r, GraphicsUnit.Pixel);
            }
            return bmp;
        }

        // ---------- window capture for long screenshots ----------

        public static Bitmap CaptureWindowFrame(IntPtr hwnd, Rectangle windowRect, out Rectangle clientInFrame)
        {
            clientInFrame = Rectangle.Empty;
            POINT origin = new POINT();
            RECT clientRect = new RECT();
            if (!Native.GetClientRect(hwnd, out clientRect)) return null;
            if (!Native.ClientToScreen(hwnd, ref origin)) return null;

            Bitmap frame = new Bitmap(windowRect.Width, windowRect.Height, PixelFormat.Format32bppArgb);
            bool ok = false;
            using (Graphics g = Graphics.FromImage(frame))
            {
                IntPtr hdc = g.GetHdc();
                try
                {
                    ok = Native.PrintWindow(hwnd, hdc, Native.PW_RENDERFULLCONTENT);
                }
                finally
                {
                    g.ReleaseHdc(hdc);
                }
            }
            if (!ok)
            {
                // Some windows refuse PrintWindow; fall back to a plain screen copy.
                try
                {
                    using (Graphics g = Graphics.FromImage(frame))
                    {
                        g.CopyFromScreen(windowRect.X, windowRect.Y, 0, 0, windowRect.Size, CopyPixelOperation.SourceCopy);
                    }
                    ok = true;
                }
                catch (Exception)
                {
                    ok = false;
                }
            }
            if (!ok)
            {
                frame.Dispose();
                return null;
            }

            Rectangle clientInFrameRect = new Rectangle(
                origin.X - windowRect.X,
                origin.Y - windowRect.Y,
                clientRect.Right - clientRect.Left,
                clientRect.Bottom - clientRect.Top);
            clientInFrame = Rectangle.Intersect(new Rectangle(0, 0, frame.Width, frame.Height), clientInFrameRect);
            if (clientInFrame.Width < 16 || clientInFrame.Height < 16)
            {
                frame.Dispose();
                return null;
            }
            return frame;
        }

        public static bool IsWindowMinimized(IntPtr hwnd)
        {
            return Native.IsIconic(hwnd);
        }

        // ---------- shift estimation ----------

        /// <summary>
        /// Estimates how far the content of <paramref name="next"/> moved up/left relative to <paramref name="prev"/>
        /// inside the client region, in pixels. Score is the normalised correlation of the overlapping area
        /// (1 = identical). The search runs on a downsampled grayscale copy and the winner is refined on full pixels.
        /// </summary>
        public static bool EstimateShift(Bitmap prev, Bitmap next, Rectangle region, bool vertical,
            out int dx, out int dy, out double score, out string error)
        {
            dx = 0;
            dy = 0;
            score = 0;
            error = null;

            int w = Math.Min(prev.Width, next.Width);
            int h = Math.Min(prev.Height, next.Height);
            if (region.Width < 16 || region.Height < 16) { error = "窗口区域无效"; return false; }
            if (region.Right > w || region.Bottom > h)
            {
                region = Rectangle.Intersect(region, new Rectangle(0, 0, w, h));
                if (region.Width < 16 || region.Height < 16) { error = "窗口区域无效"; return false; }
            }

            // Downsample 4x for the search; this is both faster and less sensitive to anti-aliasing noise.
            const int Factor = 4;
            int sw = Math.Max(4, region.Width / Factor);
            int sh = Math.Max(4, region.Height / Factor);
            byte[] a = ToGraySmall(prev, region, sw, sh);
            byte[] b = ToGraySmall(next, region, sw, sh);
            if (a == null || b == null) { error = "无法读取画面像素。"; return false; }

            int maxShift = vertical ? (int)(sh * 0.85) : (int)(sw * 0.85);
            if (maxShift < 2) { error = "窗口太小，无法长截图。"; return false; }

            // Search from zero: a static frame matches itself best at shift 0, which is exactly how
            // "the content stopped scrolling" is detected without guessing a threshold.
            double bestCorr = -2;
            int bestS = 0;
            for (int s = 0; s <= maxShift; s++)
            {
                double corr = Correlation(a, b, sw, sh, vertical, s);
                if (corr > bestCorr) { bestCorr = corr; bestS = s; }
            }

            if (bestS == 0)
            {
                // Nothing moved (or the frames are unrelated). Report zero shift and the score.
                score = Math.Max(0, bestCorr);
                return true;
            }

            // Convert the coarse shift to full resolution and refine by +-Factor pixels.
            int coarse = bestS * Factor;
            int limit = vertical ? region.Height : region.Width;
            int finalShift = coarse;
            double finalScore = -1;
            for (int d = -Factor; d <= Factor; d++)
            {
                int s = coarse + d;
                if (s < 2 || s > limit * 0.9) continue;
                double sc = PixelCorrelation(prev, next, region, vertical, s);
                if (sc > finalScore) { finalScore = sc; finalShift = s; }
            }
            if (finalScore < 0)
            {
                finalShift = Math.Max(2, coarse);
                finalScore = Math.Max(0, bestCorr);
            }

            // If the refined search collapses back to (almost) no movement, treat it as stopped.
            if (finalShift <= 1)
            {
                score = Math.Max(0, finalScore);
                return true;
            }

            if (vertical) dy = finalShift; else dx = finalShift;
            score = finalScore;
            return true;
        }

        /// <summary>Normalised cross-correlation of a and b over the overlap when shifted by s pixels.</summary>
        private static double Correlation(byte[] a, byte[] b, int w, int h, bool vertical, int s)
        {
            int toA = vertical ? h : w;
            double sumA = 0, sumB = 0, sumAB = 0, sumAA = 0, sumBB = 0;
            int n = 0;
            if (vertical)
            {
                for (int y = s; y < toA; y++)
                {
                    int ya = y * w;
                    int yb = (y - s) * w;
                    for (int x = 0; x < w; x++)
                    {
                        double va = a[ya + x];
                        double vb = b[yb + x];
                        sumA += va; sumB += vb; sumAB += va * vb; sumAA += va * va; sumBB += vb * vb;
                        n++;
                    }
                }
            }
            else
            {
                for (int x = s; x < toA; x++)
                {
                    for (int y = 0; y < h; y++)
                    {
                        double va = a[y * w + x];
                        double vb = b[y * w + (x - s)];
                        sumA += va; sumB += vb; sumAB += va * vb; sumAA += va * va; sumBB += vb * vb;
                        n++;
                    }
                }
            }
            if (n < 32) return -1;
            double meanA = sumA / n;
            double meanB = sumB / n;
            double cov = sumAB / n - meanA * meanB;
            double varA = sumAA / n - meanA * meanA;
            double varB = sumBB / n - meanB * meanB;
            double denom = Math.Sqrt(Math.Max(1e-9, varA) * Math.Max(1e-9, varB));
            return cov / denom;
        }

        /// <summary>Full-resolution normalised correlation over the overlap.</summary>
        private static double PixelCorrelation(Bitmap prev, Bitmap next, Rectangle region, bool vertical, int shift)
        {
            int from = vertical ? region.Top + shift : region.Left + shift;
            int to = vertical ? region.Bottom : region.Right;
            int stepX = Math.Max(1, region.Width / 200);
            int stepY = Math.Max(1, region.Height / 200);

            double sumA = 0, sumB = 0, sumAB = 0, sumAA = 0, sumBB = 0;
            int n = 0;
            Rectangle ra = region;
            Rectangle rb = vertical
                ? new Rectangle(region.X, region.Y, region.Width, region.Height - shift)
                : new Rectangle(region.X, region.Y, region.Width - shift, region.Height);

            BitmapData da = prev.LockBits(ra, ImageLockMode.ReadOnly, prev.PixelFormat);
            BitmapData db = next.LockBits(rb, ImageLockMode.ReadOnly, next.PixelFormat);
            try
            {
                int sa = da.Stride;
                int sb = db.Stride;
                byte[] rawa = new byte[sa * ra.Height];
                byte[] rawb = new byte[sb * rb.Height];
                Marshal.Copy(da.Scan0, rawa, 0, rawa.Length);
                Marshal.Copy(db.Scan0, rawb, 0, rawb.Length);

                int x0 = vertical ? 0 : shift;
                int y0 = vertical ? shift : 0;
                int xEnd = ra.Width;
                int yEnd = vertical ? ra.Height : ra.Height;
                for (int y = y0; y < yEnd; y += stepY)
                {
                    int rowA = y * sa;
                    int rowB = (y - y0) * sb;
                    for (int x = x0; x < xEnd; x += stepX)
                    {
                        int pa = rowA + x * 4;
                        int pb = rowB + (x - x0) * 4;
                        double va = (rawa[pa] * 29 + rawa[pa + 1] * 150 + rawa[pa + 2] * 77) >> 8;
                        double vb = (rawb[pb] * 29 + rawb[pb + 1] * 150 + rawb[pb + 2] * 77) >> 8;
                        sumA += va; sumB += vb; sumAB += va * vb; sumAA += va * va; sumBB += vb * vb;
                        n++;
                    }
                }
            }
            finally
            {
                prev.UnlockBits(da);
                next.UnlockBits(db);
            }
            if (n < 64) return -1;
            double meanA = sumA / n;
            double meanB = sumB / n;
            double cov = sumAB / n - meanA * meanB;
            double varA = sumAA / n - meanA * meanA;
            double varB = sumBB / n - meanB * meanB;
            double denom = Math.Sqrt(Math.Max(1e-9, varA) * Math.Max(1e-9, varB));
            return cov / denom;
        }

        /// <summary>Extracts a grayscale copy of a region scaled down by integer sampling.</summary>
        private static byte[] ToGraySmall(Bitmap bmp, Rectangle region, int outW, int outH)
        {
            if (region.Width <= 0 || region.Height <= 0) return null;
            Rectangle rect = Rectangle.Intersect(region, new Rectangle(0, 0, bmp.Width, bmp.Height));
            if (rect.Width <= 0 || rect.Height <= 0) return null;
            BitmapData data = bmp.LockBits(rect, ImageLockMode.ReadOnly, bmp.PixelFormat);
            try
            {
                int stride = data.Stride;
                byte[] raw = new byte[stride * rect.Height];
                Marshal.Copy(data.Scan0, raw, 0, raw.Length);
                byte[] gray = new byte[outW * outH];
                int sx = rect.Width / outW;
                int sy = rect.Height / outH;
                if (sx < 1) sx = 1;
                if (sy < 1) sy = 1;
                for (int y = 0; y < outH; y++)
                {
                    int row = (y * sy) * stride;
                    int grayRow = y * outW;
                    for (int x = 0; x < outW; x++)
                    {
                        int p = row + (x * sx) * 4;
                        int g = (raw[p] * 29 + raw[p + 1] * 150 + raw[p + 2] * 77) >> 8;
                        gray[grayRow + x] = (byte)g;
                    }
                }
                return gray;
            }
            finally
            {
                bmp.UnlockBits(data);
            }
        }

        // ---------- scrolling ----------

        /// <summary>
        /// How many pixels on the right edge belong to a vertical scroll bar. Scroll bars change
        /// appearance (thumb moves, or the bar disappears at the end of the content), so they must be
        /// excluded before frames are compared and stitched.
        /// </summary>
        private static int DetectScrollBarWidth(Bitmap frame, Rectangle client)
        {
            // A scroll bar is a narrow strip whose colour barely changes down the window, while real
            // content varies. Only crop when the right edge is clearly uniform and the content next to
            // it is clearly not, so ordinary windows are left untouched.
            int band = 17;
            if (client.Width < band + 60) return 0;
            double edgeVariance = ColumnVariance(frame, client, client.Right - band + 2, client.Right - 2);
            double contentVariance = ColumnVariance(frame, client, client.Right - band - 24, client.Right - band - 8);
            if (edgeVariance < 6.0 && contentVariance > edgeVariance * 4 + 20.0) return band;
            return 0;
        }

        /// <summary>Average per-channel variance of a vertical strip of columns.</summary>
        private static double ColumnVariance(Bitmap frame, Rectangle client, int xFrom, int xTo)
        {
            if (xTo <= xFrom) return double.MaxValue;
            double total = 0;
            int columns = 0;
            for (int x = xFrom; x < xTo; x += 4)
            {
                double sumR = 0, sumG = 0, sumB = 0, sumR2 = 0, sumG2 = 0, sumB2 = 0;
                int n = 0;
                for (int y = client.Top + 4; y < client.Bottom - 4; y += 5)
                {
                    Color c = frame.GetPixel(x, y);
                    sumR += c.R; sumG += c.G; sumB += c.B;
                    sumR2 += c.R * c.R; sumG2 += c.G * c.G; sumB2 += c.B * c.B;
                    n++;
                }
                if (n < 2) continue;
                total += (sumR2 / n - (sumR / n) * (sumR / n))
                       + (sumG2 / n - (sumG / n) * (sumG / n))
                       + (sumB2 / n - (sumB / n) * (sumB / n));
                columns++;
            }
            return columns == 0 ? double.MaxValue : total / columns;
        }

        public static void Scroll(IntPtr hwnd, Rectangle clientOnScreen, bool vertical, bool up)
        {
            POINT pt = new POINT(clientOnScreen.X + clientOnScreen.Width / 2, clientOnScreen.Y + clientOnScreen.Height / 2);
            // Deliver to the deepest child under the point, which is where browsers, editors and
            // scrollable panels actually listen for the wheel.
            IntPtr target = Native.WindowFromPoint(pt);
            if (target == IntPtr.Zero) target = hwnd;
            if (Native.GetAncestor(target, Native.GA_ROOT) != hwnd) target = hwnd;
            Native.ScreenToClient(target, ref pt);
            int delta = up ? 120 : -120;
            int message = vertical ? Native.WM_MOUSEWHEEL : Native.WM_MOUSEHWHEEL;
            // WM_MOUSEWHEEL: high word of wParam is the delta; lParam holds client coords of the target.
            IntPtr wParam = new IntPtr((delta << 16) & 0xFFFF0000);
            IntPtr lParam = new IntPtr(((pt.Y & 0xFFFF) << 16) | (pt.X & 0xFFFF));
            Native.SendMessage(target, message, wParam, lParam);
        }

        public static Bitmap ScrollStitch(IntPtr hwnd, bool vertical, int maxSteps,
            Action<int, Bitmap> progress, Func<bool> stop, out string error)
        {
            error = null;
            RECT windowRect;
            if (!Native.GetWindowRect(hwnd, out windowRect)) { error = "无法读取窗口位置"; return null; }
            Rectangle wr = windowRect.ToRect();
            if (wr.Width < 16 || wr.Height < 16) { error = "窗口太小"; return null; }
            if (IsWindowMinimized(hwnd)) { error = "窗口已最小化，请先恢复窗口再试。"; return null; }

            Rectangle clientInFrame;
            Bitmap prev = CaptureWindowFrame(hwnd, wr, out clientInFrame);
            if (prev == null) { error = "无法截取该窗口画面（可能受权限限制）。"; return null; }

            Rectangle clientOnScreen;
            RECT cr = new RECT();
            POINT origin = new POINT();
            Native.GetClientRect(hwnd, out cr);
            Native.ClientToScreen(hwnd, ref origin);
            clientOnScreen = new Rectangle(origin.X, origin.Y, cr.Right - cr.Left, cr.Bottom - cr.Top);
            Rectangle clientInFrameSafe = clientInFrame;

            // A scroll bar on the right edge changes appearance as the content scrolls (and vanishes at
            // the end), which would otherwise leave a bright seam in the stitched result.
            int scrollBarWidth = DetectScrollBarWidth(prev, clientInFrameSafe);
            if (scrollBarWidth > 0 && clientInFrameSafe.Width - scrollBarWidth > 40)
            {
                clientInFrameSafe = new Rectangle(
                    clientInFrameSafe.X,
                    clientInFrameSafe.Y,
                    clientInFrameSafe.Width - scrollBarWidth,
                    clientInFrameSafe.Height);
            }
            Log("client=" + clientInFrame + " used=" + clientInFrameSafe + " scrollbar=" + scrollBarWidth);

            List<Bitmap> strips = new List<Bitmap>(); // content pieces from the top/left
            strips.Add(Crop(prev, clientInFrameSafe));
            Bitmap lastFrame = prev;
            int totalSize = vertical ? clientInFrameSafe.Height : clientInFrameSafe.Width;
            int step = 0;

            try
            {
                while (step < maxSteps)
                {
                    step++;
                    Scroll(hwnd, clientOnScreen, vertical, false);
                    for (int attempt = 0; attempt < 4; attempt++)
                    {
                        if (stop != null && stop()) { error = "已取消"; return null; }
                        Thread.Sleep(attempt == 0 ? 260 : 150);
                        Rectangle frameClient;
                        Bitmap next = CaptureWindowFrame(hwnd, wr, out frameClient);
                        if (next == null) { error = "截取窗口失败。"; return null; }
                        int dx;
                        int dy;
                        double score;
                        string shiftError;
                        bool ok = EstimateShift(lastFrame, next, clientInFrameSafe, vertical, out dx, out dy, out score, out shiftError);
                        Log("step=" + step + " attempt=" + attempt + " ok=" + ok + " dy=" + dy + " score=" + score.ToString("F3") + " err=" + shiftError);
                        if (!ok || shiftError != null)
                        {
                            next.Dispose();
                            if (attempt < 3) continue;
                            error = shiftError ?? "无法估算滚动距离。";
                            return null;
                        }
                        int moved = vertical ? dy : dx;
                        if (moved < 2)
                        {
                            next.Dispose();
                            if (attempt < 3) continue;
                            // Genuinely at the end of the scrollable content.
                            if (strips.Count == 1)
                            {
                                error = "画面没有滚动，无法生成长截图。";
                                return null;
                            }
                            return Compose(strips, vertical, out error);
                        }
                        // Correlation of real, smoothly scrolled content sits around 0.9-1.0.
                        // A low score means the window is animating or changed for unrelated reasons.
                        if (score < 0.80)
                        {
                            next.Dispose();
                            if (attempt < 3) continue;
                            error = "画面变化过大，拼接不可靠（可能是动态内容）。";
                            return null;
                        }

                        int stripSize = vertical ? clientInFrameSafe.Height - moved : clientInFrameSafe.Width - moved;
                        if (stripSize < 8) { next.Dispose(); error = "滚动幅度异常。"; return null; }

                        Rectangle stripRect;
                        if (vertical)
                            stripRect = new Rectangle(clientInFrameSafe.X, clientInFrameSafe.Y + moved, clientInFrameSafe.Width, stripSize);
                        else
                            stripRect = new Rectangle(clientInFrameSafe.X + moved, clientInFrameSafe.Y, stripSize, clientInFrameSafe.Height);
                        Bitmap strip = Crop(next, stripRect);
                        if (strip == null) { next.Dispose(); error = "拼接失败。"; return null; }

                        // Keep only the newly revealed part; the overlap rows already exist above.
                        strips.Add(strip);
                        totalSize += stripSize;
                        lastFrame.Dispose();
                        lastFrame = next;
                        if (progress != null) progress(step, next);
                        if (totalSize >= 60000) return Compose(strips, vertical, out error);
                        break;
                    }
                }
                return Compose(strips, vertical, out error);
            }
            finally
            {
                if (lastFrame != null) lastFrame.Dispose();
                foreach (Bitmap b in strips) b.Dispose();
            }
        }

        private static Bitmap Compose(List<Bitmap> strips, bool vertical, out string error)
        {
            error = null;
            if (strips.Count == 0) { error = "没有可用内容。"; return null; }
            int width = strips[0].Width;
            int height = strips[0].Height;
            foreach (Bitmap b in strips)
            {
                if (vertical) height += b.Height; else width += b.Width;
            }
            Bitmap result = new Bitmap(width, height, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(result))
            {
                // Frames may contain uncovered areas; fill them with white rather than transparent
                // black so the saved PNG and the clipboard preview look right everywhere.
                g.Clear(Color.White);
                int offset = 0;
                foreach (Bitmap b in strips)
                {
                    if (vertical)
                    {
                        g.DrawImageUnscaled(b, 0, offset);
                        offset += b.Height;
                    }
                    else
                    {
                        g.DrawImageUnscaled(b, offset, 0);
                        offset += b.Width;
                    }
                }
            }
            return result;
        }
    }
}
