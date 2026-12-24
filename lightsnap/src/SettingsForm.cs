using System;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;

namespace LightSnap
{
    /// <summary>Small settings dialog: save folder, format, recording options and hotkey.</summary>
    internal sealed class SettingsForm : Form
    {
        private readonly Settings settings;
        private TextBox dirBox;
        private ComboBox imageFormat;
        private TrackBar quality;
        private Label qualityLabel;
        private CheckBox clipboard;
        private CheckBox openFolder;
        private ComboBox recordFormat;
        private NumericUpDown recordFps;
        private TextBox hotkeyBox;
        private CheckBox modCtrl;
        private CheckBox modAlt;
        private CheckBox modShift;
        private Button okButton;

        public SettingsForm(Settings settings)
        {
            this.settings = settings;
            Text = "LightSnap 设置";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            Font = Ui.CreateFont(9.5f, false);
            ClientSize = new Size(Ui.S(470), Ui.S(452));
            BackColor = Color.FromArgb(246, 247, 249);

            int left = Ui.S(18);
            int labelWidth = Ui.S(96);
            int fieldX = left + labelWidth;
            int fieldWidth = ClientSize.Width - fieldX - Ui.S(18);
            int y = Ui.S(16);

            // --- saving section
            AddHeader("保存", left, ref y);
            AddLabel("保存文件夹", left, y + 4);
            dirBox = new TextBox();
            dirBox.Bounds = new Rectangle(fieldX, y, fieldWidth - Ui.S(64), Ui.S(26));
            dirBox.Text = settings.SaveDirectory;
            Controls.Add(dirBox);
            Button browse = new Button();
            browse.Text = "浏览…";
            browse.Bounds = new Rectangle(fieldX + fieldWidth - Ui.S(58), y, Ui.S(58), Ui.S(26));
            browse.Click += delegate
            {
                using (FolderBrowserDialog dialog = new FolderBrowserDialog())
                {
                    dialog.SelectedPath = dirBox.Text;
                    if (dialog.ShowDialog(this) == DialogResult.OK) dirBox.Text = dialog.SelectedPath;
                }
            };
            Controls.Add(browse);
            y += Ui.S(38);

            AddLabel("图片格式", left, y + 4);
            imageFormat = new ComboBox();
            imageFormat.DropDownStyle = ComboBoxStyle.DropDownList;
            imageFormat.Items.AddRange(new object[] { "PNG（无损）", "JPG（体积小）" });
            imageFormat.SelectedIndex = settings.Format == "jpg" ? 1 : 0;
            imageFormat.Bounds = new Rectangle(fieldX, y, Ui.S(150), Ui.S(26));
            Controls.Add(imageFormat);
            y += Ui.S(34);

            AddLabel("JPG 质量", left, y + 4);
            quality = new TrackBar();
            quality.Minimum = 50;
            quality.Maximum = 100;
            quality.TickFrequency = 10;
            quality.Value = settings.JpegQuality;
            quality.Bounds = new Rectangle(fieldX, y, fieldWidth - Ui.S(48), Ui.S(34));
            Controls.Add(quality);
            qualityLabel = new Label();
            qualityLabel.Bounds = new Rectangle(fieldX + fieldWidth - Ui.S(44), y + Ui.S(8), Ui.S(44), Ui.S(20));
            qualityLabel.Text = settings.JpegQuality.ToString();
            Controls.Add(qualityLabel);
            quality.ValueChanged += delegate
            {
                qualityLabel.Text = quality.Value.ToString();
                imageFormat.SelectedIndex = 1;
            };
            y += Ui.S(40);

            clipboard = new CheckBox();
            clipboard.Text = "保存后同时复制到剪贴板";
            clipboard.Checked = settings.CopyToClipboard;
            clipboard.Bounds = new Rectangle(fieldX, y, fieldWidth, Ui.S(22));
            Controls.Add(clipboard);
            y += Ui.S(26);

            openFolder = new CheckBox();
            openFolder.Text = "保存后打开所在文件夹";
            openFolder.Checked = settings.OpenFolderAfterSave;
            openFolder.Bounds = new Rectangle(fieldX, y, fieldWidth, Ui.S(22));
            Controls.Add(openFolder);
            y += Ui.S(34);

            // --- recording section
            AddHeader("录制", left, ref y);
            AddLabel("录制格式", left, y + 4);
            recordFormat = new ComboBox();
            recordFormat.DropDownStyle = ComboBoxStyle.DropDownList;
            recordFormat.Items.AddRange(new object[] { "MP4（H.264 视频）", "GIF（动图）" });
            recordFormat.SelectedIndex = settings.RecordFormat == "gif" ? 1 : 0;
            recordFormat.Bounds = new Rectangle(fieldX, y, Ui.S(190), Ui.S(26));
            Controls.Add(recordFormat);
            y += Ui.S(34);

            AddLabel("帧率", left, y + 4);
            recordFps = new NumericUpDown();
            recordFps.Minimum = 5;
            recordFps.Maximum = 30;
            recordFps.Value = settings.RecordFps;
            recordFps.Bounds = new Rectangle(fieldX, y, Ui.S(70), Ui.S(26));
            Controls.Add(recordFps);
            Label fpsHint = new Label();
            fpsHint.Text = "fps（GIF 建议 10–12）";
            fpsHint.AutoSize = true;
            fpsHint.ForeColor = Color.Gray;
            fpsHint.Location = new Point(fieldX + Ui.S(78), y + Ui.S(4));
            Controls.Add(fpsHint);
            y += Ui.S(34);

            // --- hotkey section
            AddHeader("热键", left, ref y);
            AddLabel("截图热键", left, y + 4);
            modCtrl = new CheckBox();
            modCtrl.Text = "Ctrl";
            modCtrl.Checked = settings.HotkeyModCtrl;
            modCtrl.AutoSize = true;
            modCtrl.Location = new Point(fieldX, y + Ui.S(3));
            Controls.Add(modCtrl);
            modShift = new CheckBox();
            modShift.Text = "Shift";
            modShift.Checked = settings.HotkeyModShift;
            modShift.AutoSize = true;
            modShift.Location = new Point(fieldX + Ui.S(62), y + Ui.S(3));
            Controls.Add(modShift);
            modAlt = new CheckBox();
            modAlt.Text = "Alt";
            modAlt.Checked = settings.HotkeyModAlt;
            modAlt.AutoSize = true;
            modAlt.Location = new Point(fieldX + Ui.S(126), y + Ui.S(3));
            Controls.Add(modAlt);
            hotkeyBox = new TextBox();
            hotkeyBox.MaxLength = 1;
            hotkeyBox.Width = Ui.S(30);
            hotkeyBox.Text = ((char)settings.HotkeyKey).ToString();
            hotkeyBox.Location = new Point(fieldX + Ui.S(178), y);
            Controls.Add(hotkeyBox);
            y += Ui.S(38);

            Label note = new Label();
            note.Text = "同一热键用于截图、长截图与录制开始/停止。\n修改热键后需重启 LightSnap 生效。";
            note.ForeColor = Color.Gray;
            note.Bounds = new Rectangle(left, y, ClientSize.Width - left * 2, Ui.S(36));
            Controls.Add(note);

            okButton = new Button();
            okButton.Text = "保存";
            okButton.DialogResult = DialogResult.OK;
            okButton.Bounds = new Rectangle(ClientSize.Width - Ui.S(170), ClientSize.Height - Ui.S(46), Ui.S(74), Ui.S(30));
            Controls.Add(okButton);
            Button cancel = new Button();
            cancel.Text = "取消";
            cancel.DialogResult = DialogResult.Cancel;
            cancel.Bounds = new Rectangle(ClientSize.Width - Ui.S(90), ClientSize.Height - Ui.S(46), Ui.S(74), Ui.S(30));
            Controls.Add(cancel);
            AcceptButton = okButton;
            CancelButton = cancel;

            Button openSaved = new Button();
            openSaved.Text = "打开保存文件夹";
            openSaved.Bounds = new Rectangle(left, ClientSize.Height - Ui.S(46), Ui.S(128), Ui.S(30));
            openSaved.Click += delegate
            {
                try
                {
                    Process.Start("explorer.exe", dirBox.Text);
                }
                catch (Exception)
                {
                }
            };
            Controls.Add(openSaved);
        }

        private void AddHeader(string text, int left, ref int y)
        {
            Label label = new Label();
            label.Text = text;
            label.Font = Ui.CreateFont(10f, true);
            label.ForeColor = Ui.Accent;
            label.AutoSize = true;
            label.Location = new Point(left, y);
            Controls.Add(label);
            y += Ui.S(30);
        }

        private void AddLabel(string text, int left, int top)
        {
            Label label = new Label();
            label.Text = text;
            label.AutoSize = true;
            label.Location = new Point(left, top);
            Controls.Add(label);
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (DialogResult == DialogResult.OK)
            {
                settings.SaveDirectory = dirBox.Text.Trim();
                if (settings.SaveDirectory.Length == 0) settings.SaveDirectory = Settings.DefaultDirectory();
                settings.Format = imageFormat.SelectedIndex == 1 ? "jpg" : "png";
                settings.JpegQuality = quality.Value;
                settings.CopyToClipboard = clipboard.Checked;
                settings.OpenFolderAfterSave = openFolder.Checked;
                settings.RecordFormat = recordFormat.SelectedIndex == 1 ? "gif" : "mp4";
                settings.RecordFps = (int)recordFps.Value;
                settings.HotkeyModCtrl = modCtrl.Checked;
                settings.HotkeyModAlt = modAlt.Checked;
                settings.HotkeyModShift = modShift.Checked;
                string key = hotkeyBox.Text.Trim();
                if (key.Length == 1)
                {
                    char c = char.ToUpperInvariant(key[0]);
                    if ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z')) settings.HotkeyKey = c;
                }
                settings.Normalize();
            }
            base.OnFormClosing(e);
        }
    }
}
