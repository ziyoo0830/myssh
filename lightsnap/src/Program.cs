using System;
using System.Windows.Forms;

namespace LightSnap
{
    /// <summary>Message-only window that owns the global hotkey.</summary>
    internal sealed class HotkeyWindow : NativeWindow
    {
        private const int HotkeyId = 0xB10C;
        private bool registered;

        public event Action HotkeyPressed;

        public HotkeyWindow()
        {
            CreateParams cp = new CreateParams();
            cp.Caption = "LightSnapHotkey";
            cp.Style = 0;
            cp.ExStyle = 0;
            cp.Parent = new IntPtr(-3); // HWND_MESSAGE
            CreateHandle(cp);
        }

        public bool Register(Settings settings)
        {
            Unregister();
            bool ok = Native.RegisterHotKey(Handle, HotkeyId, settings.HotkeyModifiers(), (uint)settings.HotkeyKey);
            registered = ok;
            return ok;
        }

        public void Unregister()
        {
            if (registered)
            {
                Native.UnregisterHotKey(Handle, HotkeyId);
                registered = false;
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == Native.WM_HOTKEY && m.WParam.ToInt32() == HotkeyId)
            {
                if (HotkeyPressed != null) HotkeyPressed();
                return;
            }
            base.WndProc(ref m);
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            bool created;
            using (System.Threading.Mutex mutex = new System.Threading.Mutex(true, "LightSnap.SingleInstance", out created))
            {
                if (!created)
                {
                    MessageBox.Show("LightSnap 已经在运行，请查看系统托盘。", "LightSnap", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                try
                {
                    Application.Run(new TrayContext());
                }
                catch (Exception ex)
                {
                    MessageBox.Show("LightSnap 发生错误：" + ex.Message, "LightSnap", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            }
        }
    }
}
