export const COLOR_SCHEMES = {
  tui: {
    label: 'TUI（绿字黑底）',
    theme: {
      background: '#000000',
      foreground: '#33ff66',
      cursor: '#33ff66',
      cursorAccent: '#000000',
      selectionBackground: '#115522',
      black: '#000000',
      red: '#ff5f5f',
      green: '#33ff66',
      yellow: '#e5e510',
      blue: '#5fafff',
      magenta: '#d670d6',
      cyan: '#29b8db',
      white: '#c9d6c4',
      brightBlack: '#5f6f5f',
      brightRed: '#ff8787',
      brightGreen: '#66ff99',
      brightYellow: '#f5f543',
      brightBlue: '#79c0ff',
      brightMagenta: '#ff9ee0',
      brightCyan: '#5fe0e0',
      brightWhite: '#ffffff',
    },
  },
  traditional: {
    label: 'Traditional（白字黑底）',
    theme: {
      background: '#000000',
      foreground: '#e6e6e6',
      cursor: '#ffffff',
      cursorAccent: '#000000',
      selectionBackground: '#264f78',
      black: '#000000',
      red: '#cd3131',
      green: '#0dbc79',
      yellow: '#e5e510',
      blue: '#2472c8',
      magenta: '#bc3fbc',
      cyan: '#11a8cd',
      white: '#e5e5e5',
      brightBlack: '#666666',
      brightRed: '#f14c4c',
      brightGreen: '#23d18b',
      brightYellow: '#f5f543',
      brightBlue: '#3b8eea',
      brightMagenta: '#d670d6',
      brightCyan: '#29b8db',
      brightWhite: '#ffffff',
    },
  },
  classic: {
    label: 'Classic（绿字黑底）',
    theme: {
      background: '#000000',
      foreground: '#33ff33',
      cursor: '#33ff33',
      cursorAccent: '#000000',
      selectionBackground: '#115511',
      black: '#000000',
      red: '#33ff33',
      green: '#33ff33',
      yellow: '#55ff55',
      blue: '#33ff33',
      magenta: '#55ff55',
      cyan: '#33ff33',
      white: '#33ff33',
      brightBlack: '#1f8a1f',
      brightRed: '#55ff55',
      brightGreen: '#55ff55',
      brightYellow: '#77ff77',
      brightBlue: '#55ff55',
      brightMagenta: '#77ff77',
      brightCyan: '#55ff55',
      brightWhite: '#aaffaa',
    },
  },
  solarized: {
    label: 'Solarized Dark',
    theme: {
      background: '#002b36',
      foreground: '#93a1a1',
      cursor: '#93a1a1',
      cursorAccent: '#002b36',
      selectionBackground: '#0e4a5c',
      black: '#073642',
      red: '#dc322f',
      green: '#859900',
      yellow: '#b58900',
      blue: '#268bd2',
      magenta: '#d33682',
      cyan: '#2aa198',
      white: '#eee8d5',
      brightBlack: '#586e75',
      brightRed: '#cb4b16',
      brightGreen: '#93a1a1',
      brightYellow: '#657b83',
      brightBlue: '#839496',
      brightMagenta: '#6c71c4',
      brightCyan: '#93a1a1',
      brightWhite: '#fdf6e3',
    },
  },
  monokai: {
    label: 'Monokai',
    theme: {
      background: '#272822',
      foreground: '#f8f8f2',
      cursor: '#f8f8f0',
      cursorAccent: '#272822',
      selectionBackground: '#49483e',
      black: '#272822',
      red: '#f92672',
      green: '#a6e22e',
      yellow: '#f4bf75',
      blue: '#66d9ef',
      magenta: '#ae81ff',
      cyan: '#a1efe4',
      white: '#f8f8f2',
      brightBlack: '#75715e',
      brightRed: '#f92672',
      brightGreen: '#a6e22e',
      brightYellow: '#f4bf75',
      brightBlue: '#66d9ef',
      brightMagenta: '#ae81ff',
      brightCyan: '#a1efe4',
      brightWhite: '#f9f8f5',
    },
  },
  ubuntu: {
    label: 'Ubuntu',
    theme: {
      background: '#300a24',
      foreground: '#ffffff',
      cursor: '#ffffff',
      cursorAccent: '#300a24',
      selectionBackground: '#5e2a4d',
      black: '#2e3436',
      red: '#cc0000',
      green: '#4e9a06',
      yellow: '#c4a000',
      blue: '#3465a4',
      magenta: '#75507b',
      cyan: '#06989a',
      white: '#d3d7cf',
      brightBlack: '#555753',
      brightRed: '#ef2929',
      brightGreen: '#8ae234',
      brightYellow: '#fce94f',
      brightBlue: '#729fcf',
      brightMagenta: '#ad7fa8',
      brightCyan: '#34e2e2',
      brightWhite: '#eeeeec',
    },
  },
  white: {
    label: 'Monochrome（黑字白底）',
    theme: {
      background: '#ffffff',
      foreground: '#1a1a1a',
      cursor: '#1a1a1a',
      cursorAccent: '#ffffff',
      selectionBackground: '#bcd7f5',
      black: '#000000',
      red: '#8b0000',
      green: '#006400',
      yellow: '#8b8b00',
      blue: '#00008b',
      magenta: '#8b008b',
      cyan: '#008b8b',
      white: '#666666',
      brightBlack: '#444444',
      brightRed: '#b22222',
      brightGreen: '#228b22',
      brightYellow: '#b8860b',
      brightBlue: '#1e90ff',
      brightMagenta: '#c71585',
      brightCyan: '#20b2aa',
      brightWhite: '#000000',
    },
  },
};

export const FONTS = ['Consolas', 'Cascadia Mono', 'Courier New', 'Lucida Console', 'DejaVu Sans Mono'];
export const TERM_TYPES = ['xterm-256color', 'xterm', 'vt100', 'screen-256color', 'ansi'];

/* ------------------------------------------------------------------ */
/* 导入主题（P1-8）：支持 Ghostty / Warp / iTerm2 常见格式，存 localStorage */
/* ------------------------------------------------------------------ */

const IMPORTED_KEY = 'myssh.importedSchemes';

function loadImported() {
  try {
    const raw = localStorage.getItem(IMPORTED_KEY);
    const data = raw ? JSON.parse(raw) : {};
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function saveImported(schemes) {
  try {
    localStorage.setItem(IMPORTED_KEY, JSON.stringify(schemes));
  } catch {
    /* ignore */
  }
}

/** 内置 + 导入的主题合并（导入的覆盖同名 id）。 */
export function getAllSchemes() {
  return { ...COLOR_SCHEMES, ...loadImported() };
}

function normalizeColor(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  if (/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) return v;
  // 命名色或 rgb() 简单兜底：非 # 一律当作无效，避免 xterm 崩溃
  return '';
}

function normalizeTheme(raw) {
  const theme = {};
  const keys = [
    'background', 'foreground', 'cursor', 'cursorAccent', 'selectionBackground',
    'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue',
    'brightMagenta', 'brightCyan', 'brightWhite',
  ];
  for (const key of keys) {
    const val = normalizeColor(raw[key]);
    if (val) theme[key] = val;
  }
  return Object.keys(theme).length ? theme : null;
}

/**
 * 解析并导入一个主题文件文本。
 * 支持：Ghostty（key = value 或 key=value）、Warp 的 theme 文件（JSON 的
 * colors 对象）、以及简单的 key: value JSON。
 * 返回 { id, label } 或抛错。
 */
export function importThemeFromText(text, fallbackName = 'Imported') {
  const content = String(text || '').trim();
  if (!content) throw new Error('主题内容为空');
  let raw = {};
  let label = fallbackName;

  // 1) JSON 格式（Warp / 自定义 JSON）
  if (content.startsWith('{')) {
    try {
      const json = JSON.parse(content);
      if (json && json.colors && typeof json.colors === 'object') {
        raw = json.colors;
      } else if (json && typeof json === 'object') {
        raw = json;
      }
      label = (json && (json.name || json.themeName)) || fallbackName;
    } catch {
      /* not JSON, try INI */
    }
  }

  // 2) INI / key = value（Ghostty 风格）
  if (!Object.keys(raw).length) {
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      const key = eq > 0 ? trimmed.slice(0, eq).trim() : '';
      const val = eq > 0 ? trimmed.slice(eq + 1).trim() : '';
      if (key && val) raw[key] = val;
    }
  }

  const theme = normalizeTheme(raw);
  if (!theme) throw new Error('未能从文件中解析出颜色主题');

  const id = 'imported_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const imported = loadImported();
  imported[id] = { label, theme };
  saveImported(imported);
  return { id, label };
}

export function importedSchemeIds() {
  return Object.keys(loadImported());
}

export function schemeOptions() {
  return Object.entries(getAllSchemes()).map(([id, s]) => ({ value: id, label: s.label }));
}

export function themeOf(id) {
  return (getAllSchemes()[id] || COLOR_SCHEMES.traditional).theme;
}
