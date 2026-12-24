using System;
using System.Drawing;
using System.Threading;

namespace LightSnap
{
    /// <summary>
    /// Drives a recording session: grabs frames at a fixed rate, then feeds either the
    /// Media Foundation MP4 writer or the GIF writer. Runs on its own thread.
    /// </summary>
    internal sealed class RecordingEngine : IDisposable
    {
        private readonly Settings settings;
        private readonly Rectangle area;
        private readonly string path;
        private Thread thread;
        private volatile bool running;
        private volatile bool stopRequested;
        private volatile int frames;
        private string error;
        private string output;

        public RecordingEngine(Settings settings, Rectangle screenArea)
        {
            this.settings = settings;
            this.area = screenArea;
            path = BuildPath(settings, DateTime.Now);
        }

        public string Error { get { return error; } }
        public int Frames { get { return frames; } }
        public string OutputPath { get { return output ?? path; } }

        public bool IsRunning { get { return running; } }

        private static string BuildPath(Settings settings, DateTime now)
        {
            string ext = settings.RecordFormat == "gif" ? ".gif" : ".mp4";
            string baseName = "Rec_" + now.ToString("yyyyMMdd_HHmmss");
            string candidate = System.IO.Path.Combine(settings.SaveDirectory, baseName + ext);
            int i = 2;
            while (System.IO.File.Exists(candidate))
            {
                candidate = System.IO.Path.Combine(settings.SaveDirectory, baseName + "_" + i + ext);
                i++;
            }
            return candidate;
        }

        public void Start()
        {
            running = true;
            stopRequested = false;
            thread = new Thread(Loop);
            thread.IsBackground = true;
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
        }

        public void RequestStop()
        {
            stopRequested = true;
        }

        /// <summary>Blocks until the encoder has flushed the file (or the timeout expires).</summary>
        public bool WaitForFinish(int milliseconds)
        {
            if (thread == null) return true;
            return thread.Join(milliseconds);
        }

        private void Loop()
        {
            int fps = settings.RecordFormat == "gif" ? Math.Min(12, settings.RecordFps) : settings.RecordFps;
            int interval = Math.Max(20, 1000 / Math.Max(2, fps));
            Mp4Encoder mp4 = null;
            GifEncoder gif = null;
            try
            {
                if (settings.RecordFormat == "gif")
                {
                    gif = new GifEncoder(path, area.Width, area.Height, fps);
                }
                else
                {
                    mp4 = new Mp4Encoder(area.Width, area.Height, fps, settings.RecordBitrate);
                    if (!mp4.Begin(path))
                    {
                        error = mp4.Error;
                        return;
                    }
                }

                DateTime start = DateTime.UtcNow;
                long nextDue = 0;
                while (!stopRequested)
                {
                    long elapsed = (long)(DateTime.UtcNow - start).TotalMilliseconds;
                    if (elapsed < nextDue)
                    {
                        int wait = (int)Math.Min(interval, nextDue - elapsed);
                        Thread.Sleep(Math.Max(1, wait));
                        continue;
                    }
                    Bitmap frame = Snapshot.CaptureRect(area, false);
                    if (frame != null)
                    {
                        try
                        {
                            if (gif != null) gif.AddFrame(frame);
                            else mp4.WriteFrame(frame);
                            frames++;
                        }
                        finally
                        {
                            frame.Dispose();
                        }
                    }
                    nextDue += interval;
                    if (nextDue < elapsed) nextDue = elapsed;
                }

                if (gif != null)
                {
                    gif.Finish();
                    output = path;
                }
                else if (mp4 != null)
                {
                    if (!mp4.Finish()) error = mp4.Error;
                    else output = path;
                }
            }
            catch (Exception ex)
            {
                error = ex.Message;
            }
            finally
            {
                if (mp4 != null) mp4.Dispose();
                if (gif != null) gif.Dispose();
                running = false;
            }
        }

        public void Dispose()
        {
            RequestStop();
            WaitForFinish(8000);
        }
    }
}
