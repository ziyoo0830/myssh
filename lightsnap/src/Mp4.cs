using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;

namespace LightSnap
{
    [ComImport, Guid("44ae0fa8-ea31-4109-8d2e-4cae4997c555"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMFAttributes
    {
        [PreserveSig] int GetItem(ref Guid guidKey, IntPtr pValue);
        [PreserveSig] int GetItemType(ref Guid guidKey, out int pType);
        [PreserveSig] int CompareItem(ref Guid guidKey, IntPtr value, out bool pbResult);
        [PreserveSig] int Compare(IMFAttributes pTheirs, int matchType, out bool pbResult);
        [PreserveSig] int GetUINT32(ref Guid guidKey, out uint punValue);
        [PreserveSig] int GetUINT64(ref Guid guidKey, out ulong punValue);
        [PreserveSig] int GetDouble(ref Guid guidKey, out double pfValue);
        [PreserveSig] int GetGUID(ref Guid guidKey, out Guid pguidValue);
        [PreserveSig] int GetStringLength(ref Guid guidKey, out uint pcchLength);
        [PreserveSig] int GetString(ref Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pwszValue, uint cchBufSize, out uint pcchLength);
        [PreserveSig] int GetAllocatedString(ref Guid guidKey, out IntPtr ppwszValue, out uint pcchLength);
        [PreserveSig] int GetBlobSize(ref Guid guidKey, out uint pcbBlobSize);
        [PreserveSig] int GetBlob(ref Guid guidKey, IntPtr pBuf, uint cbBufSize, out uint pcbBlobSize);
        [PreserveSig] int GetAllocatedBlob(ref Guid guidKey, out IntPtr ppBuf, out uint pcbSize);
        [PreserveSig] int GetUnknown(ref Guid guidKey, ref Guid riid, out IntPtr ppv);
        [PreserveSig] int SetItem(ref Guid guidKey, IntPtr value);
        [PreserveSig] int DeleteItem(ref Guid guidKey);
        [PreserveSig] int DeleteAllItems();
        [PreserveSig] int SetUINT32(ref Guid guidKey, uint unValue);
        [PreserveSig] int SetUINT64(ref Guid guidKey, ulong unValue);
        [PreserveSig] int SetDouble(ref Guid guidKey, double fValue);
        [PreserveSig] int SetGUID(ref Guid guidKey, ref Guid guidValue);
        [PreserveSig] int SetString(ref Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] string wszValue);
        [PreserveSig] int SetBlob(ref Guid guidKey, byte[] pBuf, uint cbBufSize);
        [PreserveSig] int SetUnknown(ref Guid guidKey, [MarshalAs(UnmanagedType.IUnknown)] object pUnknown);
        [PreserveSig] int LockStore();
        [PreserveSig] int UnlockStore();
        [PreserveSig] int GetCount(out uint pcItems);
        [PreserveSig] int GetItemByIndex(uint unIndex, out Guid pguidKey, IntPtr pValue);
        [PreserveSig] int CopyAllItems(IMFAttributes pDest);
    }

    [ComImport, Guid("2cd2d921-c447-44a7-a13c-4adabfc247e3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMFMediaType
    {
        // IMFAttributes subset needed for media types
        [PreserveSig] int GetItem(ref Guid guidKey, IntPtr pValue);
        [PreserveSig] int GetItemType(ref Guid guidKey, out int pType);
        [PreserveSig] int CompareItem(ref Guid guidKey, IntPtr value, out bool pbResult);
        [PreserveSig] int Compare(IMFAttributes pTheirs, int matchType, out bool pbResult);
        [PreserveSig] int GetUINT32(ref Guid guidKey, out uint punValue);
        [PreserveSig] int GetUINT64(ref Guid guidKey, out ulong punValue);
        [PreserveSig] int GetDouble(ref Guid guidKey, out double pfValue);
        [PreserveSig] int GetGUID(ref Guid guidKey, out Guid pguidValue);
        [PreserveSig] int GetStringLength(ref Guid guidKey, out uint pcchLength);
        [PreserveSig] int GetString(ref Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pwszValue, uint cchBufSize, out uint pcchLength);
        [PreserveSig] int GetAllocatedString(ref Guid guidKey, out IntPtr ppwszValue, out uint pcchLength);
        [PreserveSig] int GetBlobSize(ref Guid guidKey, out uint pcbBlobSize);
        [PreserveSig] int GetBlob(ref Guid guidKey, IntPtr pBuf, uint cbBufSize, out uint pcbBlobSize);
        [PreserveSig] int GetAllocatedBlob(ref Guid guidKey, out IntPtr ppBuf, out uint pcbSize);
        [PreserveSig] int GetUnknown(ref Guid guidKey, ref Guid riid, out IntPtr ppv);
        [PreserveSig] int SetItem(ref Guid guidKey, IntPtr value);
        [PreserveSig] int DeleteItem(ref Guid guidKey);
        [PreserveSig] int DeleteAllItems();
        [PreserveSig] int SetUINT32(ref Guid guidKey, uint unValue);
        [PreserveSig] int SetUINT64(ref Guid guidKey, ulong unValue);
        [PreserveSig] int SetDouble(ref Guid guidKey, double fValue);
        [PreserveSig] int SetGUID(ref Guid guidKey, ref Guid guidValue);
        [PreserveSig] int SetString(ref Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] string wszValue);
        [PreserveSig] int SetBlob(ref Guid guidKey, byte[] pBuf, uint cbBufSize);
        [PreserveSig] int SetUnknown(ref Guid guidKey, [MarshalAs(UnmanagedType.IUnknown)] object pUnknown);
        [PreserveSig] int LockStore();
        [PreserveSig] int UnlockStore();
        [PreserveSig] int GetCount(out uint pcItems);
        [PreserveSig] int GetItemByIndex(uint unIndex, out Guid pguidKey, IntPtr pValue);
        [PreserveSig] int CopyAllItems(IMFAttributes pDest);
        [PreserveSig] int GetMajorType(out Guid pguidMajorType);
        [PreserveSig] int IsCompressedFormat(out bool pfCompressed);
        [PreserveSig] int IsEqual(IMFMediaType pIMediaType, out uint pdwFlags);
        [PreserveSig] int GetRepresentation(Guid guidRepresentation, out IntPtr ppvRepresentation);
        [PreserveSig] int FreeRepresentation(Guid guidRepresentation, IntPtr pvRepresentation);
    }

    [ComImport, Guid("045fa593-8799-42b8-bc8d-8968c6453507"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMFMediaBuffer
    {
        [PreserveSig] int Lock(out IntPtr ppbBuffer, out int pcbMaxLength, out int pcbCurrentLength);
        [PreserveSig] int Unlock();
        [PreserveSig] int GetCurrentLength(out int pcbCurrentLength);
        [PreserveSig] int SetCurrentLength(int cbCurrentLength);
        [PreserveSig] int GetMaxLength(out int pcbMaxLength);
    }

    [ComImport, Guid("c40a00f2-b93a-4d80-ae8c-5a1c634f58e4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMFSample
    {
        [PreserveSig] int GetItem(ref Guid guidKey, IntPtr pValue);
        [PreserveSig] int GetItemType(ref Guid guidKey, out int pType);
        [PreserveSig] int CompareItem(ref Guid guidKey, IntPtr value, out bool pbResult);
        [PreserveSig] int Compare(IMFAttributes pTheirs, int matchType, out bool pbResult);
        [PreserveSig] int GetUINT32(ref Guid guidKey, out uint punValue);
        [PreserveSig] int GetUINT64(ref Guid guidKey, out ulong punValue);
        [PreserveSig] int GetDouble(ref Guid guidKey, out double pfValue);
        [PreserveSig] int GetGUID(ref Guid guidKey, out Guid pguidValue);
        [PreserveSig] int GetStringLength(ref Guid guidKey, out uint pcchLength);
        [PreserveSig] int GetString(ref Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pwszValue, uint cchBufSize, out uint pcchLength);
        [PreserveSig] int GetAllocatedString(ref Guid guidKey, out IntPtr ppwszValue, out uint pcchLength);
        [PreserveSig] int GetBlobSize(ref Guid guidKey, out uint pcbBlobSize);
        [PreserveSig] int GetBlob(ref Guid guidKey, IntPtr pBuf, uint cbBufSize, out uint pcbBlobSize);
        [PreserveSig] int GetAllocatedBlob(ref Guid guidKey, out IntPtr ppBuf, out uint pcbSize);
        [PreserveSig] int GetUnknown(ref Guid guidKey, ref Guid riid, out IntPtr ppv);
        [PreserveSig] int SetItem(ref Guid guidKey, IntPtr value);
        [PreserveSig] int DeleteItem(ref Guid guidKey);
        [PreserveSig] int DeleteAllItems();
        [PreserveSig] int SetUINT32(ref Guid guidKey, uint unValue);
        [PreserveSig] int SetUINT64(ref Guid guidKey, ulong unValue);
        [PreserveSig] int SetDouble(ref Guid guidKey, double fValue);
        [PreserveSig] int SetGUID(ref Guid guidKey, ref Guid guidValue);
        [PreserveSig] int SetString(ref Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] string wszValue);
        [PreserveSig] int SetBlob(ref Guid guidKey, byte[] pBuf, uint cbBufSize);
        [PreserveSig] int SetUnknown(ref Guid guidKey, [MarshalAs(UnmanagedType.IUnknown)] object pUnknown);
        [PreserveSig] int LockStore();
        [PreserveSig] int UnlockStore();
        [PreserveSig] int GetCount(out uint pcItems);
        [PreserveSig] int GetItemByIndex(uint unIndex, out Guid pguidKey, IntPtr pValue);
        [PreserveSig] int CopyAllItems(IMFAttributes pDest);
        [PreserveSig] int GetSampleFlags(out int pdwSampleFlags);
        [PreserveSig] int SetSampleFlags(int dwSampleFlags);
        [PreserveSig] int GetSampleTime(out long phnsSampleTime);
        [PreserveSig] int SetSampleTime(long hnsSampleTime);
        [PreserveSig] int GetSampleDuration(out long phnsSampleDuration);
        [PreserveSig] int SetSampleDuration(long hnsSampleDuration);
        [PreserveSig] int GetBufferCount(out int pdwBufferCount);
        [PreserveSig] int GetBufferByIndex(int dwIndex, out IntPtr ppBuffer);
        [PreserveSig] int ConvertToContiguousBuffer(out IntPtr ppBuffer);
        [PreserveSig] int AddBuffer(IMFMediaBuffer pBuffer);
        [PreserveSig] int RemoveBufferByIndex(int dwIndex);
        [PreserveSig] int RemoveAllBuffers();
        [PreserveSig] int GetTotalLength(out int pcbTotalLength);
        [PreserveSig] int CopyToBuffer(IMFMediaBuffer pBuffer);
    }

    [ComImport, Guid("3137f1cd-fe5e-4805-a5d8-fb477448cb3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMFSinkWriter
    {
        [PreserveSig] int AddStream(IMFMediaType pTargetMediaType, out int pdwStreamIndex);
        [PreserveSig] int SetInputMediaType(int dwStreamIndex, IMFMediaType pInputMediaType, IMFAttributes pEncodingParameters);
        [PreserveSig] int BeginWriting();
        [PreserveSig] int WriteSample(int dwStreamIndex, IMFSample pSample);
        [PreserveSig] int SendStreamTick(int dwStreamIndex, long llTimestamp);
        [PreserveSig] int PlaceMarker(int dwStreamIndex, IntPtr pvContext);
        [PreserveSig] int NotifyEndOfSegment(int dwStreamIndex);
        [PreserveSig] int Flush(int dwStreamIndex);
        [PreserveSig] int DoFinalize();
        [PreserveSig] int GetServiceForStream(int dwStreamIndex, ref Guid guidService, ref Guid riid, out IntPtr ppvObject);
        [PreserveSig] int GetStatistics(int dwStreamIndex, IntPtr pStats);
    }

    internal static class MfApi
    {
        public const int MF_VERSION = 0x00020070;
        public const int MFSTARTUP_LITE = 1;

        [DllImport("mfplat.dll", ExactSpelling = true)]
        public static extern int MFStartup(int version, int flags);

        [DllImport("mfplat.dll", ExactSpelling = true)]
        public static extern int MFShutdown();

        [DllImport("mfplat.dll", ExactSpelling = true)]
        public static extern int MFCreateMediaType(out IMFMediaType ppMFType);

        [DllImport("mfplat.dll", ExactSpelling = true)]
        public static extern int MFCreateMemoryBuffer(int maxLength, out IMFMediaBuffer ppBuffer);

        [DllImport("mfplat.dll", ExactSpelling = true)]
        public static extern int MFCreateSample(out IMFSample ppIMFSample);

        [DllImport("mfplat.dll", ExactSpelling = true)]
        public static extern int MFCreateAttributes(out IMFAttributes ppMFAttributes, int cInitialSize);

        [DllImport("mfreadwrite.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
        public static extern int MFCreateSinkWriterFromURL(
            [MarshalAs(UnmanagedType.LPWStr)] string pwszOutputURL,
            IntPtr pByteStream,
            IMFAttributes pAttributes,
            out IMFSinkWriter ppSinkWriter);

        [DllImport("ole32.dll")]
        public static extern int CoInitializeEx(IntPtr pvReserved, int dwCoInit);

        [DllImport("ole32.dll")]
        public static extern void CoUninitialize();
    }

    internal static class MfGuids
    {
        public static readonly Guid MFMediaType_Video = new Guid("73646976-0000-0010-8000-00AA00389B71");
        public static readonly Guid MFVideoFormat_H264 = new Guid("34363248-0000-0010-8000-00AA00389B71");
        public static readonly Guid MFVideoFormat_RGB32 = new Guid("00000016-0000-0010-8000-00AA00389B71");
        public static readonly Guid MFTranscodeContainerType_MPEG4 = new Guid("dc6cd05d-b9d0-40bd-9fae-4d9d1f1c7d6d");

        public static readonly Guid MF_MT_MAJOR_TYPE = new Guid("48eba18e-f8c9-4687-bf11-0a74c9f96a8f");
        public static readonly Guid MF_MT_SUBTYPE = new Guid("f7e34c9a-42e8-4714-b74b-cb29d72c35e5");
        public static readonly Guid MF_MT_AVG_BITRATE = new Guid("20332624-fb0d-4d9e-bd0d-cbf6786c102e");
        public static readonly Guid MF_MT_FRAME_SIZE = new Guid("1652c33d-d6b2-4012-b834-72030849a37d");
        public static readonly Guid MF_MT_FRAME_RATE = new Guid("c459a2e8-3d2c-4e44-b132-fee5156c7bb0");
        public static readonly Guid MF_MT_PIXEL_ASPECT_RATIO = new Guid("c6376a1e-8d0a-4027-be45-6d9a0ad39bb6");
        public static readonly Guid MF_MT_INTERLACE_MODE = new Guid("e2724bb8-e676-4806-b4b2-a8d6efb44ccd");
        public static readonly Guid MF_MT_ALL_SAMPLES_INDEPENDENT = new Guid("c9173739-5e56-461c-b713-46fb995cb95f");
        public static readonly Guid MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS = new Guid("a634a91c-822b-41b9-a494-4de4643612b0");
    }

    /// <summary>Writes H.264 MP4 with the system Media Foundation encoder (no external tools).</summary>
    internal sealed class Mp4Encoder : IDisposable
    {
        private readonly int width;
        private readonly int height;
        private readonly int fps;
        private readonly int bitrate;
        private IMFSinkWriter writer;
        private bool started;
        private bool comInitialized;
        private bool mfStarted;
        private long nextTime;

        public Mp4Encoder(int width, int height, int fps, int bitrate)
        {
            this.width = Math.Max(2, width - (width & 1));
            this.height = Math.Max(2, height - (height & 1));
            this.fps = Math.Max(5, Math.Min(30, fps));
            this.bitrate = Math.Max(500000, bitrate);
        }

        public string Error { get; private set; }

        /// <summary>Initialises Media Foundation and opens the sink writer for the given file.</summary>
        public bool Begin(string path)
        {
            if (MfApi.CoInitializeEx(IntPtr.Zero, 2) >= 0) comInitialized = true;
            if (MfApi.MFStartup(MfApi.MF_VERSION, MfApi.MFSTARTUP_LITE) != 0)
            {
                Error = "无法初始化 Media Foundation。";
                return false;
            }
            mfStarted = true;

            IMFMediaType output;
            if (MfApi.MFCreateMediaType(out output) != 0) { Error = "无法创建输出媒体类型。"; return false; }
            int index;
            try
            {
                SetGuid(output, MfGuids.MF_MT_MAJOR_TYPE, MfGuids.MFMediaType_Video);
                SetGuid(output, MfGuids.MF_MT_SUBTYPE, MfGuids.MFVideoFormat_H264);
                SetUInt32(output, MfGuids.MF_MT_AVG_BITRATE, (uint)bitrate);
                SetUInt32(output, MfGuids.MF_MT_INTERLACE_MODE, 2);
                SetUInt64(output, MfGuids.MF_MT_FRAME_SIZE, Pack(width, height));
                SetUInt64(output, MfGuids.MF_MT_FRAME_RATE, Pack(fps, 1));
                SetUInt64(output, MfGuids.MF_MT_PIXEL_ASPECT_RATIO, Pack(1, 1));
                int hr = MfApi.MFCreateSinkWriterFromURL(path, IntPtr.Zero, null, out writer);
                if (hr != 0) { Error = "无法写入文件（0x" + hr.ToString("X8") + "）。"; return false; }
                hr = writer.AddStream(output, out index);
                if (hr != 0) { Error = "当前系统没有可用的 H.264 编码器（0x" + hr.ToString("X8") + "）。"; return false; }
            }
            finally
            {
                Marshal.ReleaseComObject(output);
            }

            IMFMediaType input;
            if (MfApi.MFCreateMediaType(out input) != 0) { Error = "无法创建输入媒体类型。"; return false; }
            try
            {
                SetGuid(input, MfGuids.MF_MT_MAJOR_TYPE, MfGuids.MFMediaType_Video);
                SetGuid(input, MfGuids.MF_MT_SUBTYPE, MfGuids.MFVideoFormat_RGB32);
                SetUInt32(input, MfGuids.MF_MT_INTERLACE_MODE, 2);
                SetUInt64(input, MfGuids.MF_MT_FRAME_SIZE, Pack(width, height));
                SetUInt64(input, MfGuids.MF_MT_FRAME_RATE, Pack(fps, 1));
                SetUInt64(input, MfGuids.MF_MT_PIXEL_ASPECT_RATIO, Pack(1, 1));
                SetUInt32(input, MfGuids.MF_MT_ALL_SAMPLES_INDEPENDENT, 1);
                int hr = writer.SetInputMediaType(index, input, null);
                if (hr != 0)
                {
                    Error = "H.264 编码器拒绝了该画面尺寸（0x" + hr.ToString("X8") + "）。";
                    return false;
                }
            }
            finally
            {
                Marshal.ReleaseComObject(input);
            }
            if (writer.BeginWriting() != 0)
            {
                Error = "无法开始写入视频。";
                return false;
            }
            started = true;
            nextTime = 0;
            return true;
        }

        public void WriteFrame(Bitmap source)
        {
            if (!started) return;
            Bitmap frame = Fit(source);
            IMFSample sample = null;
            IMFMediaBuffer buffer = null;
            try
            {
                Rectangle rect = new Rectangle(0, 0, width, height);
                BitmapData data = frame.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                try
                {
                    int size = width * height * 4;
                    if (MfApi.MFCreateMemoryBuffer(size, out buffer) != 0) return;
                    IntPtr dest;
                    int max;
                    int current;
                    if (buffer.Lock(out dest, out max, out current) != 0) return;
                    try
                    {
                        if (data.Stride == width * 4)
                        {
                            Native.CopyMemory(dest, data.Scan0, (uint)size);
                        }
                        else
                        {
                            for (int y = 0; y < height; y++)
                            {
                                Native.CopyMemory(dest + y * width * 4, data.Scan0 + y * data.Stride, (uint)(width * 4));
                            }
                        }
                    }
                    finally
                    {
                        buffer.Unlock();
                    }
                    buffer.SetCurrentLength(size);

                    if (MfApi.MFCreateSample(out sample) != 0) return;
                    sample.AddBuffer(buffer);
                    sample.SetSampleTime(nextTime);
                    sample.SetSampleDuration(10000000L / fps);
                    writer.WriteSample(0, sample);
                    nextTime += 10000000L / fps;
                }
                finally
                {
                    frame.UnlockBits(data);
                }
            }
            finally
            {
                if (sample != null) Marshal.ReleaseComObject(sample);
                if (buffer != null) Marshal.ReleaseComObject(buffer);
                frame.Dispose();
            }
        }

        private Bitmap Fit(Bitmap source)
        {
            Bitmap canvas = new Bitmap(width, height, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(canvas))
            {
                g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                float scale = Math.Min((float)width / source.Width, (float)height / source.Height);
                int dw = Math.Max(2, (int)Math.Round(source.Width * scale));
                int dh = Math.Max(2, (int)Math.Round(source.Height * scale));
                g.DrawImage(source, new Rectangle((width - dw) / 2, (height - dh) / 2, dw, dh));
            }
            return canvas;
        }

        public bool Finish()
        {
            if (!started) return false;
            started = false;
            int hr = writer.DoFinalize();
            if (hr != 0)
            {
                Error = "完成 MP4 写入失败（0x" + hr.ToString("X8") + "）。";
                return false;
            }
            return true;
        }

        private static void SetGuid(IMFMediaType type, Guid key, Guid value)
        {
            type.SetGUID(ref key, ref value);
        }

        private static void SetUInt32(IMFMediaType type, Guid key, uint value)
        {
            type.SetUINT32(ref key, value);
        }

        private static void SetUInt64(IMFMediaType type, Guid key, ulong value)
        {
            type.SetUINT64(ref key, value);
        }

        private static ulong Pack(int a, int b)
        {
            return ((ulong)(uint)a << 32) | (uint)b;
        }

        public void Dispose()
        {
            if (started)
            {
                try { writer.DoFinalize(); } catch (Exception) { }
                started = false;
            }
            if (writer != null)
            {
                Marshal.ReleaseComObject(writer);
                writer = null;
            }
            if (mfStarted)
            {
                MfApi.MFShutdown();
                mfStarted = false;
            }
            if (comInitialized)
            {
                MfApi.CoUninitialize();
                comInitialized = false;
            }
        }
    }
}
