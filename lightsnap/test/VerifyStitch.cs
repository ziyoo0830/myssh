using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

class VerifyStitch
{
    [STAThread]
    static void Main(string[] args)
    {
        string path = args.Length > 0 ? args[0] : @"D:\deepseek-harness\default-workspace\myssh\lightsnap\build\scrollout\longshot.png";
        using (Bitmap bmp = new Bitmap(path))
        {
            int w = bmp.Width;
            int h = bmp.Height;
            Console.WriteLine("size=" + w + "x" + h);

            BitmapData d = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            byte[] raw = new byte[d.Stride * h];
            Marshal.Copy(d.Scan0, raw, 0, raw.Length);
            int stride = d.Stride;
            bmp.UnlockBits(d);

            Func<int, int, int, int> at = delegate(int x, int y, int c) { return raw[y * stride + x * 4 + c]; };

            // Check 1: no fully transparent rows - the stitched image must be opaque everywhere.
            int transparentRows = 0;
            for (int y = 0; y < h; y++)
            {
                bool allClear = true;
                for (int x = 0; x < w; x += 17)
                {
                    if (at(x, y, 3) != 0) { allClear = false; break; }
                }
                if (allClear) transparentRows++;
            }
            Console.WriteLine("transparent rows=" + transparentRows);

            // Check 2: row-to-row continuity. A wrong seam shows up as an abrupt jump that is far
            // outside the normal variation of neighbouring rows.
            double[] diff = new double[h];
            for (int y = 1; y < h; y++)
            {
                long sum = 0;
                for (int x = 0; x < w; x += 3)
                {
                    sum += Math.Abs(at(x, y, 0) - at(x, y - 1, 0))
                         + Math.Abs(at(x, y, 1) - at(x, y - 1, 1))
                         + Math.Abs(at(x, y, 2) - at(x, y - 1, 2));
                }
                diff[y] = sum / (double)(((w + 2) / 3) * 3);
            }
            double mean = 0;
            for (int y = 1; y < h; y++) mean += diff[y];
            mean /= (h - 1);
            double sd = 0;
            for (int y = 1; y < h; y++) sd += (diff[y] - mean) * (diff[y] - mean);
            sd = Math.Sqrt(sd / (h - 1));
            Console.WriteLine("row diff mean=" + mean.ToString("F2") + " sd=" + sd.ToString("F2"));

            int jumps = 0;
            double worst = 0;
            for (int y = 1; y < h; y++)
            {
                if (diff[y] > mean + 8 * sd) { jumps++; if (diff[y] > worst) worst = diff[y]; }
            }
            Console.WriteLine("row jumps beyond 8sd=" + jumps + " worst=" + worst.ToString("F1"));

            // Check 3: the page rhythm. Test content repeats every 46px, so a dropped or duplicated
            // band would shift that rhythm. Measure the phase at a few probe rows: the content at
            // row y should match the content at y+46 when the rhythm is intact.
            double bestPhase = double.MaxValue;
            for (int offset = 0; offset < 46; offset += 1)
            {
                long sum = 0;
                int n = 0;
                for (int y = offset + 46; y < h; y += 46)
                {
                    for (int x = 0; x < w; x += 13)
                    {
                        sum += Math.Abs(at(x, y, 0) - at(x, y - 46, 0));
                        n++;
                    }
                }
                if (n > 0)
                {
                    double mad = sum / (double)n;
                    if (mad < bestPhase) bestPhase = mad;
                }
            }
            Console.WriteLine("best phase MAD=" + bestPhase.ToString("F2"));

            bool ok = transparentRows == 0 && jumps <= 2 && bestPhase < 20.0;
            Console.WriteLine(ok ? "PASS  stitch is opaque, continuous and keeps the page rhythm" : "FAIL  stitch has defects");
            Environment.Exit(ok ? 0 : 1);
        }
    }
}
