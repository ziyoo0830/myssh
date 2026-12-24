using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

namespace LightSnapTest
{
    internal static class Program
    {
        private static int failures;

        private static void Check(bool condition, string name, string detail)
        {
            if (condition) Log("PASS  " + name);
            else
            {
                Log("FAIL  " + name + "  -> " + detail);
                failures++;
            }
        }

        private static readonly System.Text.StringBuilder log = new System.Text.StringBuilder();

        private static void Log(string message)
        {
            log.AppendLine(message);
            Console.WriteLine(message);
            Console.Out.Flush();
        }

        private static Bitmap MakeFrame(int w, int h, int offset, Color bg)
        {
            Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.Clear(bg);
                g.FillRectangle(Brushes.OrangeRed, 10, offset, 60, 40);
                g.FillRectangle(Brushes.LimeGreen, 90, offset + 30, 50, 60);
                g.DrawString("Frame " + offset, SystemFonts.DefaultFont, Brushes.White, 8, 120);
            }
            return bmp;
        }

        [STAThread]
        private static void Main(string[] args)
        {
            AppDomain.CurrentDomain.UnhandledException += delegate(object sender, UnhandledExceptionEventArgs e)
            {
                Log("UNHANDLED: " + (e.ExceptionObject != null ? e.ExceptionObject.ToString() : "null"));
            };
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += delegate(object sender, System.Threading.ThreadExceptionEventArgs e)
            {
                Log("THREAD EXCEPTION: " + e.Exception.ToString());
            };

            Application.EnableVisualStyles();
            Assembly asm = Assembly.Load(File.ReadAllBytes(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "LightSnap.exe")));
            string outDir = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "lightsnap-test");
            Directory.CreateDirectory(outDir);

            // --- GIF encoder
            Log("--- GIF encoder ---");
            string gifPath = Path.Combine(outDir, "test.gif");
            Type gifType = asm.GetType("LightSnap.GifEncoder");
            object gif = Activator.CreateInstance(gifType, new object[] { gifPath, 160, 120, 10 });
            try
            {
                for (int i = 0; i < 5; i++)
                {
                    using (Bitmap f = MakeFrame(160, 120, i * 10, Color.DarkSlateBlue))
                    {
                        gifType.GetMethod("AddFrame").Invoke(gif, new object[] { f });
                    }
                }
                gifType.GetMethod("Finish").Invoke(gif, null);
            }
            catch (Exception ex)
            {
                Log("GIF FAILED: " + ex.ToString());
                failures++;
            }
            finally
            {
                ((IDisposable)gif).Dispose();
            }
            FileInfo gifInfo = new FileInfo(gifPath);
            Check(gifInfo.Exists && gifInfo.Length > 500, "GIF file written", gifInfo.Exists ? gifInfo.Length.ToString() : "missing");
            try
            {
                using (Image img = Image.FromFile(gifPath))
                {
                    Check(img.Width == 160 && img.Height == 120, "GIF readable with correct size", img.Width + "x" + img.Height);
                    Check(img.FrameDimensionsList.Length > 0, "GIF has frame dimension", img.FrameDimensionsList.Length.ToString());
                }
            }
            catch (Exception ex)
            {
                Check(false, "GIF readable with correct size", ex.Message);
            }

            // --- MP4 encoder
            Log("--- MP4 encoder ---");
            string mp4Path = Path.Combine(outDir, "test.mp4");
            Type mp4Type = asm.GetType("LightSnap.Mp4Encoder");
            object mp4 = Activator.CreateInstance(mp4Type, new object[] { 320, 240, 15, 2000000 });
            string mp4Error = null;
            try
            {
                bool begin = (bool)mp4Type.GetMethod("Begin").Invoke(mp4, new object[] { mp4Path });
                if (!begin) mp4Error = (string)mp4Type.GetProperty("Error").GetValue(mp4, null);
                else
                {
                    MethodInfo write = mp4Type.GetMethod("WriteFrame");
                    for (int i = 0; i < 15; i++)
                    {
                        using (Bitmap f = MakeFrame(320, 240, i * 4, Color.FromArgb(40, 44, 52)))
                        {
                            write.Invoke(mp4, new object[] { f });
                        }
                    }
                    bool fin = (bool)mp4Type.GetMethod("Finish").Invoke(mp4, null);
                    if (!fin) mp4Error = (string)mp4Type.GetProperty("Error").GetValue(mp4, null);
                }
            }
            catch (Exception ex)
            {
                mp4Error = (ex.InnerException != null ? ex.InnerException.Message : ex.Message);
            }
            finally
            {
                ((IDisposable)mp4).Dispose();
            }
            FileInfo mp4Info = new FileInfo(mp4Path);
            Check(mp4Error == null && mp4Info.Exists && mp4Info.Length > 1000, "MP4 file written", mp4Error ?? (mp4Info.Exists ? mp4Info.Length.ToString() : "missing"));
            if (mp4Info.Exists && mp4Info.Length > 12)
            {
                byte[] head = new byte[12];
                using (FileStream fs = File.OpenRead(mp4Path)) fs.Read(head, 0, 12);
                string box = System.Text.Encoding.ASCII.GetString(head, 4, 4);
                Check(box == "ftyp", "MP4 has ftyp header", box);
            }

            // --- shift estimation on synthetic scrolling content
            Log("--- shift estimation ---");
            Type snapType = asm.GetType("LightSnap.Snapshot");
            MethodInfo estimate = snapType.GetMethod("EstimateShift", BindingFlags.Public | BindingFlags.Static);
            using (Bitmap tall = new Bitmap(200, 600, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(tall))
                {
                    g.Clear(Color.White);
                    Random rnd = new Random(7);
                    for (int i = 0; i < 400; i++)
                    {
                        g.FillRectangle(new SolidBrush(Color.FromArgb(rnd.Next(256), rnd.Next(256), rnd.Next(256))),
                            rnd.Next(0, 180), rnd.Next(0, 580), rnd.Next(4, 30), rnd.Next(4, 20));
                    }
                }
                Bitmap top = new Bitmap(200, 200);
                Bitmap shifted = new Bitmap(200, 200);
                using (Graphics g = Graphics.FromImage(top)) g.DrawImage(tall, new Rectangle(0, 0, 200, 200), new Rectangle(0, 0, 200, 200), GraphicsUnit.Pixel);
                using (Graphics g = Graphics.FromImage(shifted)) g.DrawImage(tall, new Rectangle(0, 0, 200, 200), new Rectangle(0, 57, 200, 200), GraphicsUnit.Pixel);
                object[] p = new object[] { top, shifted, new Rectangle(0, 0, 200, 200), true, 0, 0, 0.0, null };
                bool ok = (bool)estimate.Invoke(null, p);
                int dy = (int)p[5];
                double score = (double)p[6];
                Check(ok && dy == 57 && score > 0.9, "Shift estimation finds dy=57", "ok=" + ok + " dy=" + dy + " score=" + score.ToString("F3"));
                top.Dispose();
                shifted.Dispose();
            }

            Log(failures == 0 ? "ALL TESTS PASSED" : (failures + " TEST(S) FAILED"));
            try
            {
                File.WriteAllText(Path.Combine(outDir, "result.txt"), log.ToString());
            }
            catch (Exception)
            {
            }
            Environment.Exit(failures == 0 ? 0 : 1);
        }
    }
}
