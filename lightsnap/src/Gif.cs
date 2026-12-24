using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace LightSnap
{
    /// <summary>Streams a GIF87a/89a file directly, so long recordings do not fill memory.</summary>
    internal sealed class GifEncoder : IDisposable
    {
        private readonly FileStream stream;
        private readonly int width;
        private readonly int height;
        private readonly int delayCentis;
        private int frameCount;
        private byte[] palette;
        private readonly int fps;

        public GifEncoder(string path, int width, int height, int fps)
        {
            this.width = Math.Max(1, Math.Min(65535, width));
            this.height = Math.Max(1, Math.Min(65535, height));
            this.fps = Math.Max(2, Math.Min(25, fps));
            this.delayCentis = Math.Max(2, 100 / this.fps);
            stream = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 16);
        }

        public string Error { get; private set; }

        public void AddFrame(Bitmap frame)
        {
            using (Bitmap scaled = Fit(frame))
            {
                if (frameCount == 0)
                {
                    palette = BuildPalette(scaled);
                    WriteHeader();
                }
                byte[] indices = Quantize(scaled);
                if (frameCount == 0)
                {
                    WritePalette();
                }
                WriteFrame(indices);
                frameCount++;
            }
        }

        private Bitmap Fit(Bitmap source)
        {
            Bitmap canvas = new Bitmap(width, height, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(canvas))
            {
                g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                float scale = Math.Min((float)width / source.Width, (float)height / source.Height);
                int dw = Math.Max(1, (int)Math.Round(source.Width * scale));
                int dh = Math.Max(1, (int)Math.Round(source.Height * scale));
                g.DrawImage(source, new Rectangle((width - dw) / 2, (height - dh) / 2, dw, dh));
            }
            return canvas;
        }

        // A fixed 6x6x6 color cube plus 40 grays: predictable quality, small and fast.
        private static readonly int CubeLevels = 6;

        private byte[] BuildPalette(Bitmap frame)
        {
            byte[] table = new byte[256 * 3];
            int index = 0;
            int[] levels = new int[CubeLevels];
            for (int i = 0; i < CubeLevels; i++) levels[i] = i * 255 / (CubeLevels - 1);
            for (int r = 0; r < CubeLevels; r++)
            {
                for (int g = 0; g < CubeLevels; g++)
                {
                    for (int b = 0; b < CubeLevels; b++)
                    {
                        table[index * 3] = (byte)levels[r];
                        table[index * 3 + 1] = (byte)levels[g];
                        table[index * 3 + 2] = (byte)levels[b];
                        index++;
                    }
                }
            }
            for (int i = 0; i < 40; i++)
            {
                int v = 216 + i * 39 / 40;
                if (v > 255) v = 255;
                table[index * 3] = (byte)v;
                table[index * 3 + 1] = (byte)v;
                table[index * 3 + 2] = (byte)v;
                index++;
            }
            for (int i = index; i < 256; i++)
            {
                table[i * 3] = 0;
                table[i * 3 + 1] = 0;
                table[i * 3 + 2] = 0;
            }
            return table;
        }

        private byte[] Quantize(Bitmap frame)
        {
            Rectangle rect = new Rectangle(0, 0, width, height);
            BitmapData data = frame.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            byte[] indices = new byte[width * height];
            try
            {
                byte[] row = new byte[data.Stride];
                for (int y = 0; y < height; y++)
                {
                    Marshal.Copy(data.Scan0 + y * data.Stride, row, 0, data.Stride);
                    int outRow = y * width;
                    for (int x = 0; x < width; x++)
                    {
                        int p = x * 4;
                        int b = row[p];
                        int g = row[p + 1];
                        int r = row[p + 2];
                        int ri = r * (CubeLevels - 1) / 255;
                        int gi = g * (CubeLevels - 1) / 255;
                        int bi = b * (CubeLevels - 1) / 255;
                        int cube = (ri * CubeLevels + gi) * CubeLevels + bi;
                        // Compare cube color against the gray ramp and pick the closer one.
                        int cr = ri * 255 / (CubeLevels - 1);
                        int cg = gi * 255 / (CubeLevels - 1);
                        int cb = bi * 255 / (CubeLevels - 1);
                        int cubeErr = (r - cr) * (r - cr) + (g - cg) * (g - cg) + (b - cb) * (b - cb);
                        int gray = (r * 30 + g * 59 + b * 11) / 100;
                        int gi2 = Math.Min(39, Math.Max(0, (gray - 216) * 40 / 40));
                        int gv = 216 + gi2 * 39 / 40;
                        int grayErr = (r - gv) * (r - gv) + (g - gv) * (g - gv) + (b - gv) * (b - gv);
                        indices[outRow + x] = (byte)(grayErr < cubeErr ? 216 + gi2 : cube);
                    }
                }
            }
            finally
            {
                frame.UnlockBits(data);
            }
            return indices;
        }

        private void WriteHeader()
        {
            byte[] header = System.Text.Encoding.ASCII.GetBytes("GIF89a");
            stream.Write(header, 0, header.Length);
            WriteShort(width);
            WriteShort(height);
            // global color table flag, 8 bit color resolution, 256 entries
            stream.WriteByte(0xF7);
            stream.WriteByte(0);
            stream.WriteByte(0);
        }

        private void WritePalette()
        {
            stream.Write(palette, 0, palette.Length);
            // Netscape looping extension
            byte[] loop = new byte[] { 0x21, 0xFF, 0x0B, (byte)'N', (byte)'E', (byte)'T', (byte)'S', (byte)'C', (byte)'A', (byte)'P', (byte)'E', (byte)'2', (byte)'0', 0x03, 0x01, 0x00, 0x00, 0x00 };
            stream.Write(loop, 0, loop.Length);
        }

        private void WriteFrame(byte[] indices)
        {
            // graphic control extension: frame delay
            stream.WriteByte(0x21);
            stream.WriteByte(0xF9);
            stream.WriteByte(0x04);
            stream.WriteByte(0x04); // disposal: restore to background, no transparency
            WriteShort(delayCentis);
            stream.WriteByte(0);
            stream.WriteByte(0);

            // image descriptor
            stream.WriteByte(0x2C);
            WriteShort(0);
            WriteShort(0);
            WriteShort(width);
            WriteShort(height);
            stream.WriteByte(0); // no local color table, not interlaced

            LzwEncode(indices, 8);
        }

        private void WriteShort(int value)
        {
            stream.WriteByte((byte)(value & 0xFF));
            stream.WriteByte((byte)((value >> 8) & 0xFF));
        }

        private void LzwEncode(byte[] pixels, int minCodeSize)
        {
            stream.WriteByte((byte)minCodeSize);
            int clearCode = 1 << minCodeSize;
            int endCode = clearCode + 1;
            int nextCode = endCode + 1;
            int codeSize = minCodeSize + 1;

            // dictionary keyed by (prefix code << 8) | byte
            System.Collections.Generic.Dictionary<int, int> table = new System.Collections.Generic.Dictionary<int, int>();
            MemoryStream bits = new MemoryStream();
            int bitBuffer = 0;
            int bitCount = 0;
            int chunkCount = 0;
            MemoryStream chunk = new MemoryStream();

            Action<int> emit = delegate(int code)
            {
                bitBuffer |= code << bitCount;
                bitCount += codeSize;
                while (bitCount >= 8)
                {
                    chunk.WriteByte((byte)(bitBuffer & 0xFF));
                    bitBuffer >>= 8;
                    bitCount -= 8;
                    if (chunk.Length == 255)
                    {
                        stream.WriteByte(255);
                        byte[] block = chunk.ToArray();
                        stream.Write(chunk.ToArray(), 0, 255);
                        chunk.SetLength(0);
                        chunkCount++;
                    }
                }
            };

            emit(clearCode);
            int prefix = pixels[0];
            for (int i = 1; i < pixels.Length; i++)
            {
                int b = pixels[i];
                int key = (prefix << 8) | b;
                int code;
                if (table.TryGetValue(key, out code))
                {
                    prefix = code;
                }
                else
                {
                    emit(prefix);
                    if (nextCode < 4096)
                    {
                        table[key] = nextCode;
                        nextCode++;
                        if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
                    }
                    else
                    {
                        emit(clearCode);
                        table.Clear();
                        nextCode = endCode + 1;
                        codeSize = minCodeSize + 1;
                    }
                    prefix = b;
                }
            }
            emit(prefix);
            emit(endCode);
            if (bitCount > 0)
            {
                chunk.WriteByte((byte)(bitBuffer & 0xFF));
            }
            FlushChunk(chunk);
            stream.WriteByte(0); // block terminator
        }

        private void FlushChunk(MemoryStream chunk)
        {
            byte[] data = chunk.ToArray();
            int offset = 0;
            while (offset < data.Length)
            {
                int n = Math.Min(255, data.Length - offset);
                stream.WriteByte((byte)n);
                stream.Write(data, offset, n);
                offset += n;
            }
            chunk.SetLength(0);
        }

        public void Finish()
        {
            if (frameCount == 0) return;
            stream.WriteByte(0x3B);
            stream.Flush();
        }

        public void Dispose()
        {
            try
            {
                stream.Dispose();
            }
            catch (Exception)
            {
            }
        }
    }
}
