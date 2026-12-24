using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Windows.Forms;

namespace LightSnap
{
    /// <summary>
    /// Preview window for a captured image. Keeps only what the tool needs:
    /// save, copy, and open the folder.
    /// </summary>
    internal sealed class EditorForm : Form
    {
        private readonly Settings settings;
        private readonly string caption;
        private Bitmap image;
        private readonly PictureBox canvas;
        private readonly ToolStrip strip;
        private readonly ToolStripButton saveButton;
        private readonly ToolStripButton copyButton;
        private readonly ToolStripButton folderButton;
        private readonly ToolStripLabel sizeLabel;

        public EditorForm(Bitmap image, string caption, Settings settings)
        {
            this.image = image;
            this.caption = caption;
            this.settings = settings;

            Text = "LightSnap - " + caption;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(32, 34, 40);
            Font = Ui.CreateFont(9.5f, false);
            KeyPreview = true;
            Icon = Ui.BuildAppIcon(32);

            strip = new ToolStrip();
            strip.GripStyle = ToolStripGripStyle.Hidden;
            strip.RenderMode = ToolStripRenderMode.System;
            strip.Padding = new Padding(Ui.S(6), Ui.S(3), Ui.S(6), Ui.S(3));

            saveButton = new ToolStripButton("保存  Ctrl+S");
            saveButton.DisplayStyle = ToolStripItemDisplayStyle.Text;
            saveButton.Click += delegate { SaveImage(); };
            copyButton = new ToolStripButton("复制  Ctrl+C");
            copyButton.Click += delegate { CopyImage(); };
            folderButton = new ToolStripButton("打开文件夹");
            folderButton.Click += delegate { OpenFolder(); };
            sizeLabel = new ToolStripLabel();
            sizeLabel.ForeColor = Color.Gray;
            sizeLabel.Alignment = ToolStripItemAlignment.Right;

            strip.Items.Add(saveButton);
            strip.Items.Add(copyButton);
            strip.Items.Add(new ToolStripSeparator());
            strip.Items.Add(folderButton);
            strip.Items.Add(sizeLabel);

            canvas = new PictureBox();
            canvas.Dock = DockStyle.Fill;
            canvas.SizeMode = PictureBoxSizeMode.Zoom;
            canvas.BackColor = Color.FromArgb(32, 34, 40);
            canvas.Image = image;
            canvas.Cursor = Cursors.Default;

            Controls.Add(canvas);
            Controls.Add(strip);

            SizeToImage();

            KeyDown += OnKeyDown;
        }

        private void SizeToImage()
        {
            Rectangle work = Screen.PrimaryScreen.WorkingArea;
            int maxW = (int)(work.Width * 0.86);
            int maxH = (int)(work.Height * 0.82);
            int w = image.Width + Ui.S(28);
            int h = image.Height + strip.Height + Ui.S(34);
            w = Math.Min(w, maxW);
            h = Math.Min(h, maxH);
            ClientSize = new Size(Math.Max(Ui.S(360), w), Math.Max(Ui.S(240), h));
            sizeLabel.Text = image.Width + " × " + image.Height;
        }

        private void OnKeyDown(object sender, KeyEventArgs e)
        {
            if (e.Control && e.KeyCode == Keys.S)
            {
                SaveImage();
                e.Handled = true;
            }
            else if (e.Control && e.KeyCode == Keys.C)
            {
                CopyImage();
                e.Handled = true;
            }
            else if (e.KeyCode == Keys.Escape)
            {
                Close();
            }
        }

        private void SaveImage()
        {
            string error;
            string path = settings.SaveImage(image, out error);
            if (path == null)
            {
                MessageBox.Show(this, "保存失败：" + error, "LightSnap", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (settings.CopyToClipboard) CopyToClipboard(image);
            if (settings.OpenFolderAfterSave) OpenFolder();

            Text = "LightSnap - 已保存：" + System.IO.Path.GetFileName(path);
            saveButton.Text = "已保存 ✓";
            Timer reset = new Timer();
            reset.Interval = 1600;
            reset.Tick += delegate
            {
                reset.Stop();
                reset.Dispose();
                saveButton.Text = "保存  Ctrl+S";
            };
            reset.Start();
        }

        private void CopyImage()
        {
            CopyToClipboard(image);
            copyButton.Text = "已复制 ✓";
            Timer reset = new Timer();
            reset.Interval = 1200;
            reset.Tick += delegate
            {
                reset.Stop();
                reset.Dispose();
                copyButton.Text = "复制  Ctrl+C";
            };
            reset.Start();
        }

        private static void CopyToClipboard(Bitmap image)
        {
            try
            {
                Clipboard.SetImage(image);
            }
            catch (Exception)
            {
            }
        }

        private void OpenFolder()
        {
            try
            {
                Process.Start("explorer.exe", "\"" + settings.SaveDirectory + "\"");
            }
            catch (Exception)
            {
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (canvas != null) canvas.Image = null;
                if (image != null)
                {
                    image.Dispose();
                    image = null;
                }
                if (strip != null) strip.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    /// <summary>Modal progress window shown while a long screenshot is being stitched.</summary>
    internal sealed class ProgressForm : Form
    {
        private readonly Label label;
        private bool cancelRequested;

        public event EventHandler CancelRequested;

        public ProgressForm(string windowTitle)
        {
            Text = "正在生成长截图";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(32, 34, 40);
            Font = Ui.CreateFont(9.5f, false);
            ClientSize = new Size(Ui.S(360), Ui.S(130));

            label = new Label();
            label.ForeColor = Color.FromArgb(235, 237, 241);
            label.Bounds = new Rectangle(Ui.S(20), Ui.S(18), ClientSize.Width - Ui.S(40), Ui.S(44));
            label.Text = "正在自动滚动并拼接窗口：\n" + Truncate(windowTitle, 48);
            Controls.Add(label);

            Button cancel = new Button();
            cancel.Text = "停止";
            cancel.Bounds = new Rectangle(ClientSize.Width - Ui.S(92), ClientSize.Height - Ui.S(46), Ui.S(72), Ui.S(30));
            cancel.Click += delegate
            {
                cancelRequested = true;
                if (CancelRequested != null) CancelRequested(this, EventArgs.Empty);
                cancel.Enabled = false;
                label.Text = "正在停止…";
            };
            Controls.Add(cancel);
        }

        public bool CancelRequestedFlag { get { return cancelRequested; } }

        public void UpdateProgress(int step)
        {
            label.Text = "正在自动滚动并拼接，已截取 " + step + " 屏…\n" + "请勿操作鼠标滚轮";
        }

        public void Pump()
        {
            Application.DoEvents();
        }

        private static string Truncate(string text, int max)
        {
            if (string.IsNullOrEmpty(text)) return "";
            return text.Length <= max ? text : text.Substring(0, max) + "…";
        }
    }
}
