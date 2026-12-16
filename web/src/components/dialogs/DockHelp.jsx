import React from 'react';
import { closeDialog } from '../../store.js';
import DialogShell from './DialogShell.jsx';

const SECTIONS = [
  {
    title: '面板停靠',
    lines: [
      '按住面板顶部的 MySSH 标题行不放，拖到窗口的左边或右边，出现蓝色高亮后松手即可停靠。',
      '左右两侧都是竖排布局；停靠位置会被记住，下次打开还在原处。',
      '面板平时收成一条细边，鼠标移上去自动展开，移开自动收回。',
    ],
  },
  {
    title: '连接会话',
    lines: [
      '左侧「已保存的会话」里双击会话即可连接；文件夹默认折叠，双击展开。',
      '新建会话用 Ctrl+N，快速连接用 Alt+Q；按 Ctrl+K 打开命令面板可以搜到所有操作。',
      '右键会话行可以打开属性、复制会话或删除。',
    ],
  },
  {
    title: '窗口与分屏',
    lines: [
      '在终端里右键：左/右/上/下新建窗口会开出一个空白窗格，并显示欢迎页让你挑选要连接的会话。',
      '同一个右键菜单里的 左/右/上/下 clone 会复制当前窗格的会话到新窗格。',
      '窗格之间的分隔线可以拖动调整比例；关闭窗格会弹出确认框，避免误关掉正在跑的会话。',
    ],
  },
  {
    title: '文件传输',
    lines: [
      '终端里执行 rz 会自动弹出选择文件对话框，选好后直接上传；执行 sz 直接下载到系统的「下载」文件夹。',
      '传输过程中底部会显示进度条，点「取消」会中止传输并回到 shell。',
      '右键终端 → SFTP 窗口，可以打开该窗格对应的 SFTP 面板，浏览、上传、下载文件。',
    ],
  },
  {
    title: '界面',
    lines: [
      '界面配色跟随系统深浅色自动切换；终端配色固定为 Traditional（白字黑底）。',
      '终端字体为 JetBrains Mono，未安装时回退到 Cascadia Mono / Consolas。',
      '状态栏默认不显示，按 Ctrl+K 在命令面板里搜索「状态栏」即可打开。',
    ],
  },
];

/** 帮助：把常用操作说明集中放在一个对话框里。 */
export default function DockHelpDialog({ dialog }) {
  const close = () => closeDialog(dialog.id, true);
  return (
    <DialogShell
      title="帮助"
      width={560}
      onClose={close}
      closeReason={true}
      onBackdrop={close}
      footer={
        <button type="button" className="btn primary" onClick={close}>
          知道了
        </button>
      }
    >
      {SECTIONS.map((section) => (
        <div className="settings-group" key={section.title}>
          <div className="settings-group-title">{section.title}</div>
          <ul className="dock-help-list">
            {section.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ))}
    </DialogShell>
  );
}
