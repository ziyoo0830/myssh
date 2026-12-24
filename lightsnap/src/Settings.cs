using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Text;

namespace LightSnap
{
    internal sealed class Settings
    {
        public string SaveDirectory = "";
        public string Format = "png";
        public int JpegQuality = 92;
        public bool CopyToClipboard = true;
        public bool OpenFolderAfterSave = false;

        public bool HotkeyModCtrl = true;
        public bool HotkeyModAlt = false;
        public bool HotkeyModShift = true;
        public int HotkeyKey = 0x34; // '4'

        public string RecordFormat = "mp4";
        public int RecordFps = 15;
        public int RecordBitrate = 4000000;
        public bool ShowRecordingBorder = true;

        private static string ConfigDirectory()
        {
            string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "LightSnap");
            try
            {
                Directory.CreateDirectory(dir);
            }
            catch (Exception)
            {
            }
            return dir;
        }

        private static string ConfigFile()
        {
            return Path.Combine(ConfigDirectory(), "settings.ini");
        }

        public static Settings Load()
        {
            Settings s = new Settings();
            s.SaveDirectory = DefaultDirectory();
            try
            {
                if (File.Exists(ConfigFile()))
                {
                    foreach (string raw in File.ReadAllLines(ConfigFile()))
                    {
                        string line = raw.Trim();
                        if (line.Length == 0 || line.StartsWith("#")) continue;
                        int eq = line.IndexOf('=');
                        if (eq <= 0) continue;
                        string key = line.Substring(0, eq).Trim();
                        string value = line.Substring(eq + 1).Trim();
                        switch (key)
                        {
                            case "SaveDirectory":
                                if (value.Length > 0) s.SaveDirectory = value;
                                break;
                            case "Format":
                                s.Format = value.ToLowerInvariant() == "jpg" ? "jpg" : "png";
                                break;
                            case "JpegQuality":
                            {
                                int q;
                                if (int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out q))
                                    s.JpegQuality = q;
                                break;
                            }
                            case "CopyToClipboard":
                                s.CopyToClipboard = value != "0";
                                break;
                            case "OpenFolderAfterSave":
                                s.OpenFolderAfterSave = value == "1";
                                break;
                            case "HotkeyModCtrl":
                                s.HotkeyModCtrl = value == "1";
                                break;
                            case "HotkeyModAlt":
                                s.HotkeyModAlt = value == "1";
                                break;
                            case "HotkeyModShift":
                                s.HotkeyModShift = value == "1";
                                break;
                            case "HotkeyKey":
                            {
                                int k;
                                if (int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out k))
                                    s.HotkeyKey = k;
                                break;
                            }
                            case "RecordFormat":
                                s.RecordFormat = value.ToLowerInvariant() == "gif" ? "gif" : "mp4";
                                break;
                            case "RecordFps":
                            {
                                int f;
                                if (int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out f))
                                    s.RecordFps = f;
                                break;
                            }
                            case "RecordBitrate":
                            {
                                int b;
                                if (int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out b))
                                    s.RecordBitrate = b;
                                break;
                            }
                            case "ShowRecordingBorder":
                                s.ShowRecordingBorder = value != "0";
                                break;
                        }
                    }
                }
            }
            catch (Exception)
            {
            }
            s.Normalize();
            return s;
        }

        public void Normalize()
        {
            if (Format != "jpg" && Format != "png") Format = "png";
            JpegQuality = Math.Max(50, Math.Min(100, JpegQuality));
            if (!HotkeyModCtrl && !HotkeyModAlt && !HotkeyModShift) HotkeyModCtrl = true;
            if (HotkeyKey < 0x30 || HotkeyKey > 0x5A) HotkeyKey = 0x34;
            if (RecordFormat != "gif") RecordFormat = "mp4";
            RecordFps = Math.Max(5, Math.Min(30, RecordFps));
            RecordBitrate = Math.Max(1000000, Math.Min(20000000, RecordBitrate));
        }

        public void Save()
        {
            StringBuilder sb = new StringBuilder();
            sb.AppendLine("# LightSnap 设置");
            sb.AppendLine("SaveDirectory=" + SaveDirectory);
            sb.AppendLine("Format=" + Format);
            sb.AppendLine("JpegQuality=" + JpegQuality.ToString(CultureInfo.InvariantCulture));
            sb.AppendLine("CopyToClipboard=" + (CopyToClipboard ? "1" : "0"));
            sb.AppendLine("OpenFolderAfterSave=" + (OpenFolderAfterSave ? "1" : "0"));
            sb.AppendLine("HotkeyModCtrl=" + (HotkeyModCtrl ? "1" : "0"));
            sb.AppendLine("HotkeyModAlt=" + (HotkeyModAlt ? "1" : "0"));
            sb.AppendLine("HotkeyModShift=" + (HotkeyModShift ? "1" : "0"));
            sb.AppendLine("HotkeyKey=" + HotkeyKey.ToString(CultureInfo.InvariantCulture));
            sb.AppendLine("RecordFormat=" + RecordFormat);
            sb.AppendLine("RecordFps=" + RecordFps.ToString(CultureInfo.InvariantCulture));
            sb.AppendLine("RecordBitrate=" + RecordBitrate.ToString(CultureInfo.InvariantCulture));
            sb.AppendLine("ShowRecordingBorder=" + (ShowRecordingBorder ? "1" : "0"));
            try
            {
                File.WriteAllText(ConfigFile(), sb.ToString(), new UTF8Encoding(false));
            }
            catch (Exception)
            {
            }
        }

        public static string DefaultDirectory()
        {
            string pictures = Environment.GetFolderPath(Environment.SpecialFolder.MyPictures);
            if (string.IsNullOrEmpty(pictures)) pictures = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string dir = Path.Combine(pictures, "LightSnap");
            try
            {
                Directory.CreateDirectory(dir);
                return dir;
            }
            catch (Exception)
            {
                return pictures;
            }
        }

        public uint HotkeyModifiers()
        {
            uint mods = Native.MOD_NOREPEAT;
            if (HotkeyModCtrl) mods |= Native.MOD_CONTROL;
            if (HotkeyModAlt) mods |= Native.MOD_ALT;
            if (HotkeyModShift) mods |= Native.MOD_SHIFT;
            return mods;
        }

        public string HotkeyText()
        {
            StringBuilder sb = new StringBuilder();
            if (HotkeyModCtrl) sb.Append("Ctrl+");
            if (HotkeyModAlt) sb.Append("Alt+");
            if (HotkeyModShift) sb.Append("Shift+");
            sb.Append((char)HotkeyKey);
            return sb.ToString();
        }

        public string Extension()
        {
            return Format == "jpg" ? ".jpg" : ".png";
        }

        public string BuildFilePath(DateTime now)
        {
            try
            {
                Directory.CreateDirectory(SaveDirectory);
            }
            catch (Exception)
            {
            }
            string baseName = "Snap_" + now.ToString("yyyyMMdd_HHmmss", CultureInfo.InvariantCulture);
            string ext = Extension();
            string candidate = Path.Combine(SaveDirectory, baseName + ext);
            int i = 2;
            while (File.Exists(candidate))
            {
                candidate = Path.Combine(SaveDirectory, baseName + "_" + i.ToString(CultureInfo.InvariantCulture) + ext);
                i++;
            }
            return candidate;
        }

        public void SaveBitmap(Bitmap bitmap, string path)
        {
            ImageCodecInfo codec = null;
            ImageFormat format = Format == "jpg" ? ImageFormat.Jpeg : ImageFormat.Png;
            foreach (ImageCodecInfo info in ImageCodecInfo.GetImageEncoders())
            {
                if (info.FormatID == format.Guid) { codec = info; break; }
            }
            if (codec == null)
            {
                bitmap.Save(path, ImageFormat.Png);
                return;
            }
            using (EncoderParameters parameters = new EncoderParameters(1))
            {
                parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)JpegQuality);
                bitmap.Save(path, codec, parameters);
            }
        }

        public string SaveImage(Bitmap bitmap, out string error)
        {
            error = null;
            string path = BuildFilePath(DateTime.Now);
            try
            {
                SaveBitmap(bitmap, path);
                return path;
            }
            catch (Exception)
            {
                try
                {
                    string fallback = Path.Combine(DefaultDirectory(), Path.GetFileName(path));
                    SaveBitmap(bitmap, fallback);
                    return fallback;
                }
                catch (Exception ex)
                {
                    error = ex.Message;
                    return null;
                }
            }
        }
    }
}
