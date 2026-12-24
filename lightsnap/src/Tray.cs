using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

namespace LightSnap
{
    internal sealed class TrayContext : ApplicationContext
    {
        private readonly Settings settings;
        private readonly NotifyIcon tray;
        private readonly Icon trayIcon;
        private readonly HotkeyWindow hotkeyWindow;
        private readonly MenuItem recordItem;
        private readonly MenuItem longItem;
        private readonly MenuItem hotkeyInfo;
        private RecordingEngine recording;
        private RecordingHud hud;
        private EditorForm editor;
        private bool longRunning;

        public TrayContext()
        {
            settings = Settings.Load();
            Ui.InitScale();
            trayIcon = Ui.BuildAppIcon(Ui.S(32));
            tray = new NotifyIcon();
            tray.Icon = trayIcon;
            tray.Text = "LightSnap";
            tray.Visible = true;

            hotkeyInfo = new MenuItem("热键：" + settings.HotkeyText() + "（截图 / 长截图 / 录制）");
            hotkeyInfo.Enabled = false;
            recordItem = new MenuItem("开始录制（" + (settings.RecordFormat == "gif" ? "GIF" : "MP4") + "）", OnRecordMenu);
            longItem = new MenuItem("长截图（选取窗口）", OnLongMenu);
            MenuItem captureItem = new MenuItem("截图（选取区域）", delegate { BeginRegionCapture(); });
            MenuItem settingsItem = new MenuItem("设置…", OnSettingsMenu);
            MenuItem openFolderItem = new MenuItem("打开保存文件夹", delegate { OpenFolder(settings.SaveDirectory); });
            MenuItem exitItem = new MenuItem("退出", delegate { ExitThread(); });

            ContextMenu menu = new ContextMenu(new MenuItem[]
            {
                captureItem,
                longItem,
                recordItem,
                new MenuItem("-"),
                hotkeyInfo,
                settingsItem,
                openFolderItem,
                new MenuItem("-"),
                exitItem
            });
            tray.ContextMenu = menu;
            tray.DoubleClick += delegate { BeginRegionCapture(); };

            hotkeyWindow = new HotkeyWindow();
            hotkeyWindow.HotkeyPressed += OnHotkey;

            if (!hotkeyWindow.Register(settings))
            {
                tray.ShowBalloonTip(4000, "LightSnap", "热键 " + settings.HotkeyText() + " 已被占用，请右键托盘图标修改。", ToolTipIcon.Warning);
            }
            tray.ShowBalloonTip(3000, "LightSnap 已启动", "按 " + settings.HotkeyText() + " 截图，再按一次可开始/停止录制。", ToolTipIcon.Info);
        }

        private void OnHotkey()
        {
            if (recording != null)
            {
                StopRecording();
                return;
            }
            if (longRunning) return;
            if (editor != null)
            {
                editor.Activate();
                return;
            }
            BeginRegionCapture();
        }

        private void BeginRegionCapture()
        {
            if (recording != null || longRunning) return;
            if (editor != null)
            {
                editor.Activate();
                return;
            }
            using (RegionOverlay overlay = new RegionOverlay())
            {
                overlay.ShowDialog();
                if (overlay.Result == null) return;
                ShowEditor(overlay.Result, "区域截图 " + overlay.Result.Width + " × " + overlay.Result.Height);
            }
        }

        private void OnLongMenu(object sender, EventArgs e)
        {
            if (recording != null || longRunning) return;
            IntPtr hwnd = IntPtr.Zero;
            using (WindowPicker picker = new WindowPicker())
            {
                picker.ShowDialog();
                hwnd = picker.Selected;
            }
            if (hwnd == IntPtr.Zero) return;
            BeginLongCapture(hwnd);
        }

        private void BeginLongCapture(IntPtr hwnd)
        {
            if (longRunning) return;
            longRunning = true;
            longItem.Enabled = false;
            StringBuilder title = new StringBuilder(256);
            Native.GetWindowText(hwnd, title, title.Capacity);
            string windowTitle = title.ToString();
            bool aborted = false;

            using (ProgressForm progress = new ProgressForm(windowTitle))
            {
                progress.CancelRequested += delegate { aborted = true; };
                progress.Show();
                progress.Pump();
                Bitmap result = null;
                string error;
                try
                {
                    result = Snapshot.ScrollStitch(hwnd, true, 400, delegate(int step, Bitmap frame)
                    {
                        progress.UpdateProgress(step);
                        progress.Pump();
                    }, delegate { return aborted; }, out error);
                }
                catch (Exception ex)
                {
                    error = ex.Message;
                }
                progress.Hide();
                longRunning = false;
                longItem.Enabled = true;

                if (aborted)
                {
                    if (result != null) result.Dispose();
                    return;
                }
                if (result == null)
                {
                    tray.ShowBalloonTip(4000, "长截图失败", error ?? "未知错误", ToolTipIcon.Warning);
                    return;
                }
                if (result.Height < 40)
                {
                    result.Dispose();
                    tray.ShowBalloonTip(4000, "长截图失败", "拼接结果为空。", ToolTipIcon.Warning);
                    return;
                }
                ShowEditor(result, "长截图 " + result.Width + " × " + result.Height);
            }
        }

        private void ShowEditor(Bitmap image, string caption)
        {
            if (editor != null)
            {
                editor.Dispose();
                editor = null;
            }
            editor = new EditorForm(image, caption, settings);
            editor.FormClosed += delegate
            {
                if (editor != null) editor = null;
                tray.ContextMenu.MenuItems[0].Enabled = true;
            };
            tray.ContextMenu.MenuItems[0].Enabled = false;
            editor.Show();
            editor.Activate();
        }

        private void OnRecordMenu(object sender, EventArgs e)
        {
            if (recording != null)
            {
                StopRecording();
                return;
            }
            if (longRunning) return;
            Rectangle area;
            if (!ChooseRecordingArea(out area)) return;
            StartRecording(area);
        }

        private bool ChooseRecordingArea(out Rectangle area)
        {
            area = Rectangle.Empty;
            using (RegionOverlay overlay = new RegionOverlay())
            {
                overlay.ShowDialog();
                if (overlay.Result == null) return false;
                area = overlay.ResultRect;
            }
            return area.Width > 4 && area.Height > 4;
        }

        private void StartRecording(Rectangle area)
        {
            if (editor != null)
            {
                editor.Close();
                editor = null;
            }
            recording = new RecordingEngine(settings, area);
            recording.Start();
            System.Threading.Thread.Sleep(120);
            if (recording.Error != null)
            {
                string message = recording.Error;
                recording.Dispose();
                recording = null;
                tray.ShowBalloonTip(5000, "无法开始录制", message, ToolTipIcon.Warning);
                return;
            }
            hud = new RecordingHud(settings.RecordFormat);
            hud.StopRequested += delegate { StopRecording(); };
            hud.Show();
            hud.MarkStarted();
            recordItem.Text = "停止录制";
            tray.Text = "LightSnap（录制中）";
        }

        private void StopRecording()
        {
            if (recording == null) return;
            RecordingEngine engine = recording;
            if (hud != null)
            {
                hud.MarkSaving();
                hud.Hide();
            }
            engine.RequestStop();
            bool finished = engine.WaitForFinish(20000);
            string path = engine.OutputPath;
            string error = engine.Error;
            int frames = engine.Frames;
            engine.Dispose();
            recording = null;
            if (hud != null)
            {
                hud.Dispose();
                hud = null;
            }
            recordItem.Text = "开始录制（" + (settings.RecordFormat == "gif" ? "GIF" : "MP4") + "）";
            tray.Text = "LightSnap";

            if (!finished || error != null || frames == 0)
            {
                tray.ShowBalloonTip(5000, "录制未完成", error ?? (frames == 0 ? "没有捕获到任何画面。" : "保存超时。"), ToolTipIcon.Warning);
                return;
            }
            tray.ShowBalloonTip(3500, "录制已保存", Path.GetFileName(path), ToolTipIcon.Info);
        }

        private void OnSettingsMenu(object sender, EventArgs e)
        {
            if (recording != null) return;
            using (SettingsForm form = new SettingsForm(settings))
            {
                if (form.ShowDialog() == DialogResult.OK)
                {
                    settings.Save();
                    hotkeyInfo.Text = "热键：" + settings.HotkeyText() + "（截图 / 长截图 / 录制）";
                    if (!hotkeyWindow.Register(settings))
                    {
                        tray.ShowBalloonTip(4000, "LightSnap", "新热键 " + settings.HotkeyText() + " 已被占用。", ToolTipIcon.Warning);
                    }
                }
            }
        }

        private static void OpenFolder(string path)
        {
            try
            {
                Process.Start("explorer.exe", "\"" + path + "\"");
            }
            catch (Exception)
            {
            }
        }

        protected override void ExitThreadCore()
        {
            if (recording != null)
            {
                recording.Dispose();
                recording = null;
            }
            if (hud != null)
            {
                hud.Dispose();
                hud = null;
            }
            if (editor != null)
            {
                editor.Dispose();
                editor = null;
            }
            if (hotkeyWindow != null)
            {
                hotkeyWindow.Unregister();
                hotkeyWindow.DestroyHandle();
            }
            if (tray != null)
            {
                tray.Visible = false;
                tray.Dispose();
            }
            if (trayIcon != null) trayIcon.Dispose();
            base.ExitThreadCore();
        }
    }
}
