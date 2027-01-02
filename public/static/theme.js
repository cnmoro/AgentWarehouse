'use strict';
/* exported Theme */

// Colour themes. A theme is a background, a text colour, an accent and the sixteen terminal colours; everything else on
// the page is derived from those. Loaded in <head>, so that nothing is painted in the wrong colours first.
//
// Three things keep text readable whatever the colours:
//  - the page and the terminal palette are adjusted here (lightness only, the hue stays) where they would be too faint;
//  - the terminals enforce a minimum contrast for every cell (xterm's minimumContrastRatio), whatever a program asks for;
//  - what programs paint with their own colours for the other kind of background (dark boxes on a light theme) is
//    turned over as it arrives (adapt).
const Theme = (() => {
  // ---------------------------------------------------------------- colour maths
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const hex = (c) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
  const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * t)); };
  const toLinear = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const toSrgb = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  const luminance = (c) => 0.2126 * toLinear(c[0]) + 0.7152 * toLinear(c[1]) + 0.0722 * toLinear(c[2]);
  const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const contrast = (a, b) => ratio(luminance(rgb(a)), luminance(rgb(b)));
  // OKLab: lightness apart from hue and colourfulness, as the eye sees them.
  function toLab([r, g, b]) {
    const R = toLinear(r), G = toLinear(g), B = toLinear(b);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  }
  function linearOf(L, a, b) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  }
  // The sRGB colour of an OKLab one; what the screen cannot show loses colourfulness, not lightness or hue.
  function fromLab(L, a, b) {
    let k = 1, c = linearOf(L, a, b);
    for (let i = 0; i < 12 && c.some((v) => v < -0.0005 || v > 1.0005); i++) { k *= 0.85; c = linearOf(L, a * k, b * k); }
    return c.map((v) => Math.round(Math.max(0, Math.min(255, toSrgb(Math.max(0, Math.min(1, v)))))));
  }

  // `colour`, or the nearest lighter or darker shade of it that stands out by `want` from all the backgrounds.
  function readable(colour, backgrounds, want) {
    const bgs = backgrounds.map((b) => luminance(rgb(b)));
    const worst = (c) => Math.min(...bgs.map((b) => ratio(luminance(c), b)));
    const start = rgb(colour);
    if (worst(start) >= want) return colour;
    const [L, a, b] = toLab(start);
    const search = (end) => {
      if (worst(fromLab(end, a, b)) < want) return null;
      let near = L, far = end;
      for (let i = 0; i < 16; i++) {
        const mid = (near + far) / 2;
        if (worst(fromLab(mid, a, b)) >= want) far = mid; else near = mid;
      }
      return far;
    };
    const dark = bgs.reduce((s, v) => s + v, 0) / bgs.length < 0.18;
    let to = search(dark ? 1 : 0);
    if (to === null) to = search(dark ? 0 : 1);
    if (to === null) return worst([255, 255, 255]) > worst([0, 0, 0]) ? '#ffffff' : '#000000';
    return hex(fromLab(to, a, b));
  }

  // ---------------------------------------------------------------- the themes
  const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed',
    'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
  // name, background, text, accent, the sixteen terminal colours, and (some) the panel colour.
  const T = (id, name, bg, fg, accent, ansi, panel) => ({ id, name, bg, fg, accent, ansi: ansi.split(' ').map((c) => `#${c}`), panel });
  const PRESETS = [
    T('warehouse', 'Warehouse Dark', '#0e1116', '#d6dde6', '#5fb3ff', '1b2029 f0706a 4fce8a e0b04d 5fb3ff c792ea 56c8d8 d6dde6 5c6676 ff8c85 6fe3a2 f2c66b 82c4ff d7a9f5 7ad8e5 ffffff', '#151a21'),
    T('midnight', 'Midnight', '#07080f', '#c9d1e6', '#7aa2ff', '151726 ff6b81 5ee6a8 ffd166 6c9cff c58cff 5bd7e8 c9d1e6 4a5070 ff8fa0 86f0c0 ffe08a 93b6ff d7aeff 8ae6f2 ffffff'),
    T('dracula', 'Dracula', '#282a36', '#f8f8f2', '#bd93f9', '21222c ff5555 50fa7b f1fa8c bd93f9 ff79c6 8be9fd f8f8f2 6272a4 ff6e6e 69ff94 ffffa5 d6acff ff92df a4ffff ffffff'),
    T('darcula', 'Darcula', '#2b2b2b', '#a9b7c6', '#589df6', '000000 ff6b68 a8c023 d6bf55 5394ec ae8abe 299999 999999 555555 ff8785 bcd639 ffe66d 7eaef1 ff99ff 6cdada ffffff', '#313335'),
    T('solarized-dark', 'Solarized Dark', '#002b36', '#93a1a1', '#268bd2', '073642 dc322f 859900 b58900 268bd2 d33682 2aa198 eee8d5 657b83 e4584f 9fb800 d4a11a 4aa3e0 e0559a 3cc0b5 fdf6e3', '#073642'),
    T('nord', 'Nord', '#2e3440', '#d8dee9', '#88c0d0', '3b4252 bf616a a3be8c ebcb8b 81a1c1 b48ead 88c0d0 e5e9f0 4c566a d0737c b4d09d f2d79a 92b3d4 c59fbe 8fbcbb eceff4', '#3b4252'),
    T('gruvbox-dark', 'Gruvbox Dark', '#282828', '#ebdbb2', '#83a598', '282828 cc241d 98971a d79921 458588 b16286 689d6a a89984 928374 fb4934 b8bb26 fabd2f 83a598 d3869b 8ec07c ebdbb2', '#32302f'),
    T('one-dark', 'One Dark', '#282c34', '#abb2bf', '#61afef', '3f4451 e06c75 98c379 e5c07b 61afef c678dd 56b6c2 abb2bf 5c6370 ff7b86 b1e18b ffd68f 78c0ff de8af5 6cd8e6 ffffff', '#21252b'),
    T('monokai', 'Monokai', '#272822', '#f8f8f2', '#66d9ef', '272822 f92672 a6e22e f4bf75 66d9ef ae81ff a1efe4 f8f8f2 75715e ff5995 bdf04a e6db74 8fe6f7 c3a0ff bff7ee f9f8f5', '#1f201b'),
    T('monokai-pro', 'Monokai Pro', '#2d2a2e', '#fcfcfa', '#ffd866', '403e41 ff6188 a9dc76 ffd866 fc9867 ab9df2 78dce8 fcfcfa 727072 ff7a9c bde88c ffe083 ffab80 bdb2f7 93e6ef ffffff', '#221f22'),
    T('tokyo-night', 'Tokyo Night', '#1a1b26', '#c0caf5', '#7aa2f7', '15161e f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff a9b1d6 414868 ff899d b9e27f f0c07a 8db0ff c7a9ff a4daff c0caf5', '#16161e'),
    T('tokyo-storm', 'Tokyo Storm', '#24283b', '#c0caf5', '#7aa2f7', '1d202f f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff a9b1d6 414868 ff899d b9e27f f0c07a 8db0ff c7a9ff a4daff c0caf5', '#1f2335'),
    T('mocha', 'Catppuccin Mocha', '#1e1e2e', '#cdd6f4', '#89b4fa', '45475a f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 bac2de 585b70 f7a3ba bdeab9 fbeac2 a6c5fb f8d2ee b1eae0 a6adc8', '#181825'),
    T('macchiato', 'Catppuccin Macchiato', '#24273a', '#cad3f5', '#8aadf4', '494d64 ed8796 a6da95 eed49f 8aadf4 f5bde6 8bd5ca b8c0e0 5b6078 f29fac b9e2ab f2dfb4 a4bff7 f8ceed a2ddd4 a5adcb', '#1e2030'),
    T('frappe', 'Catppuccin Frappé', '#303446', '#c6d0f5', '#8caaee', '51576d e78284 a6d189 e5c890 8caaee f4b8e4 81c8be b5bfe2 626880 ed9a9c bbdca4 ecd5a8 a6bdf2 f7caeb 9bd3cb a5adce', '#292c3c'),
    T('everforest', 'Everforest', '#2d353b', '#d3c6aa', '#a7c080', '475258 e67e80 a7c080 dbbc7f 7fbbb3 d699b6 83c092 d3c6aa 859289 f09a9c bdd494 e8cc92 9aceC7 e3b0c9 9bd3a9 e8ddc4', '#343f44'),
    T('rose-pine', 'Rosé Pine', '#191724', '#e0def4', '#c4a7e7', '26233a eb6f92 31748f f6c177 9ccfd8 c4a7e7 ebbcba e0def4 6e6a86 f18ba8 4a91ae f9d096 b6dde4 d3bdef f1cfcd ffffff', '#1f1d2e'),
    T('rose-pine-moon', 'Rosé Pine Moon', '#232136', '#e0def4', '#c4a7e7', '393552 eb6f92 3e8fb0 f6c177 9ccfd8 c4a7e7 ea9a97 e0def4 6e6a86 f18ba8 5aa8c8 f9d096 b6dde4 d3bdef f0b3b1 ffffff', '#2a273f'),
    T('kanagawa', 'Kanagawa', '#1f1f28', '#dcd7ba', '#7e9cd8', '090618 c34043 76946a c0a36e 7e9cd8 957fb8 6a9589 c8c093 727169 e82424 98bb6c e6c384 7fb4ca 938aa9 7aa89f dcd7ba', '#2a2a37'),
    T('ayu-dark', 'Ayu Dark', '#0b0e14', '#bfbdb6', '#ffb454', '11151c ea6c73 7fd962 f9af4f 53bdfa cda1fa 90e1c6 c7c7c7 686868 f07178 aad94c ffb454 59c2ff d2a6ff 95e6cb ffffff', '#11151c'),
    T('ayu-mirage', 'Ayu Mirage', '#1f2430', '#cccac2', '#ffcc66', '171b24 ed8274 87d96c facc6e 6dcbfa dabafa 90e1c6 c7c7c7 686868 f28779 d5ff80 ffd173 73d0ff dfbfff 95e6cb ffffff', '#232834'),
    T('material', 'Material Ocean', '#0f111a', '#a6accd', '#82aaff', '2a2f45 ff5370 c3e88d ffcb6b 82aaff c792ea 89ddff eeffff 546e7a ff7a90 d5f0aa ffd98f a3c0ff d7aef0 adeaff ffffff', '#181a26'),
    T('palenight', 'Palenight', '#292d3e', '#bfc7d5', '#c792ea', '434758 ff5572 a9c77d ffcb6b 82aaff c792ea 89ddff d0d0d0 676e95 ff869a c3e88d ffd98f a3c0ff e1b3f7 adeaff ffffff', '#242837'),
    T('night-owl', 'Night Owl', '#011627', '#d6deeb', '#82aaff', '1d3b53 ef5350 22da6e addb67 82aaff c792ea 21c7a8 ffffff 637777 ff7775 4ae890 ffeb95 a5c2ff d7aef0 7fdbca ffffff', '#0b2942'),
    T('github-dark', 'GitHub Dark', '#0d1117', '#c9d1d9', '#58a6ff', '484f58 ff7b72 3fb950 d29922 58a6ff bc8cff 39c5cf b1bac4 6e7681 ffa198 56d364 e3b341 79c0ff d2a8ff 56d4dd ffffff', '#161b22'),
    T('github-dimmed', 'GitHub Dimmed', '#22272e', '#adbac7', '#539bf5', '545d68 f47067 57ab5a c69026 539bf5 b083f0 39c5cf 909dab 636e7b ff938a 6bc46d daaa3f 6cb6ff dcbdfb 56d4dd cdd9e5', '#2d333b'),
    T('synthwave', 'Synthwave ’84', '#262335', '#f0eff8', '#ff7edb', '241b2f fe4450 72f1b8 fede5d 03edf9 ff7edb 36f9f6 f0eff8 6d77b3 ff6e78 98f7cc fff08f 5cf4fd ffa3e6 7dfcfa ffffff', '#241b2f'),
    T('cobalt', 'Cobalt', '#193549', '#ffffff', '#ffc600', '000000 ff628c 3ad900 ffc600 0088ff fb94ff 80fcff ffffff 6a8aa8 ff8ba9 6df03a ffd945 4aa8ff fcb3ff a8fdff ffffff', '#15232d'),
    T('zenburn', 'Zenburn', '#3f3f3f', '#dcdccc', '#8cd0d3', '4d4d4d cc9393 7f9f7f e3ceab 8cd0d3 dc8cc3 93e0e3 dcdccc 709080 dca3a3 bfebbf f0dfaf 94bff3 ec93d3 93e0e3 ffffff', '#4a4a4a'),
    T('horizon', 'Horizon', '#1c1e26', '#d5d8da', '#26bbd9', '16161c e95678 29d398 fab795 26bbd9 ee64ac 59e1e3 d5d8da 6c6f93 ec6a88 3fdaa4 fbc3a7 3fc4de f075b5 6be4e6 ffffff', '#232530'),
    T('oxocarbon', 'Oxocarbon', '#161616', '#dde1e6', '#78a9ff', '262626 ee5396 42be65 ffe97b 33b1ff be95ff 3ddbd9 dde1e6 6f6f6f ff7eb6 6fdc8c fff1a8 82cfff d4bbff 08bdba ffffff', '#262626'),
    T('matrix', 'Matrix', '#050805', '#8cf59a', '#3dff6e', '0b120b ff5f5f 39d353 c7e35b 4fd6a0 7ee787 5cf2c0 b7f7bf 3d6b43 ff8b8b 6dff86 e4ff7a 7cf0c4 a6ffb0 8fffdc e6ffe8', '#0a110a'),
    T('amber', 'Amber CRT', '#120c02', '#ffc14d', '#ffb000', '1c1304 ff6a3d c9a227 ffc533 d98c00 ff9c5b e7b75c ffd27a 8a6a2a ff8a66 e3bd45 ffd866 f0a93a ffb784 f5cd83 ffe7b0', '#1c1304'),
    T('contrast-dark', 'High Contrast Dark', '#000000', '#ffffff', '#4cc2ff', '000000 ff6b6b 5cff7a ffe14d 6ab0ff ff7df4 4dfff3 ffffff 9a9a9a ff9b9b 9dffb0 fff08a a5d0ff ffb0f8 a0fff8 ffffff', '#0d0d0d'),

    T('warehouse-light', 'Warehouse Light', '#fbfcfe', '#1f2630', '#1d6fcf', '2e3440 c4312b 1e7f4c 8a6100 1d6fcf 8b3fb5 0f7c8a 9aa3b2 6b7486 d9403a 23935a a37300 2a7fe0 a352c9 128b9b 1f2630', '#eef1f6'),
    T('solarized-light', 'Solarized Light', '#fdf6e3', '#586e75', '#268bd2', '073642 dc322f 718200 9a7500 1f7cc0 c02e76 22847c 93a1a1 657b83 cb4b16 5f7000 866600 1a6aa6 6c71c4 1b716a 002b36', '#eee8d5'),
    T('github-light', 'GitHub Light', '#ffffff', '#24292f', '#0969da', '24292f cf222e 116329 7d4e00 0969da 8250df 1b7c83 8c959f 57606a a40e26 1a7f37 9a6700 218bff a475f9 3192aa 6e7781', '#f6f8fa'),
    T('one-light', 'One Light', '#fafafa', '#383a42', '#4078f2', '383a42 e45649 50a14f b07801 4078f2 a626a4 0184bc a0a1a7 696c77 ca1243 3e8e3d 986801 2f5fd0 8f1f8d 01709f 202227', '#eaeaeb'),
    T('latte', 'Catppuccin Latte', '#eff1f5', '#4c4f69', '#1e66f5', '5c5f77 d20f39 40a02b b97615 1e66f5 c6529f 179299 9ca0b0 6c6f85 e64553 2f8f1c a86a10 0d52d6 8839ef 0f7d84 4c4f69', '#e6e9ef'),
    T('gruvbox-light', 'Gruvbox Light', '#fbf1c7', '#3c3836', '#076678', '3c3836 cc241d 79740e b57614 076678 8f3f71 427b58 a89984 7c6f64 9d0006 686308 9a640f 05525f 7a325f 356647 282828', '#ebdbb2'),
    T('tokyo-day', 'Tokyo Day', '#e1e2e7', '#3760bf', '#2e7de9', '50587a c64343 587539 8c6c3e 2e7de9 9854f1 007197 848cb5 6172b0 d52a5a 46622b 75592f 1f62c9 7847bd 005a78 3760bf', '#d5d6db'),
    T('rose-pine-dawn', 'Rosé Pine Dawn', '#faf4ed', '#575279', '#907aa9', '575279 b4637a 286983 c47f1d 56949f 907aa9 c96a66 9893a5 797593 9f4e66 1d546b a86a10 3f7a84 75608d b05450 393552', '#f2e9e1'),
    T('ayu-light', 'Ayu Light', '#fcfcfc', '#5c6166', '#399ee6', '3b3f44 e65050 6c9400 c98a1b 2f86d0 8f63bd 2f9e7d 9a9fa6 787b80 f07171 86b300 b07a15 399ee6 a37acc 4cbf99 1f2328', '#f3f4f5'),
    T('everforest-light', 'Everforest Light', '#fdf6e3', '#5c6a72', '#6f8100', '5c6a72 d94a47 6f8100 b88300 2f7fac c4559f 2a8a65 a6b0a0 829181 f85552 5a6900 9a6e00 236a92 a8438a 1f7050 3f4a50', '#f4f0d9'),
    T('paper', 'Paper', '#eeeeee', '#444444', '#005f87', '262626 af0000 008700 5f8700 0087af 8700af 005f5f 878787 666666 d70000 006400 8a5a00 005faf d70087 00767a 262626', '#e4e4e4'),
    T('nord-light', 'Nord Light', '#eceff4', '#2e3440', '#4c72a4', '3b4252 ab4b55 527a3b 8f6510 4c72a4 8c5883 2e7785 9aa5bb 4c566a 963e48 43662f 7a550c 3d5f8c 764a6e 24636f 2e3440', '#e5e9f0'),
    T('sepia', 'Sepia', '#f4ecd8', '#433422', '#8a5a14', '433422 a8321f 4f6b1a 8a5a14 2f5d8c 86427a 1f6f6b a89a7c 76664c 8f2a1a 405814 73490d 234a72 6f3465 175855 2b2115', '#e9dfc6'),
    T('sakura', 'Sakura', '#fff5f7', '#4a2b36', '#d6336c', '4a2b36 c92a4b 3f7d4a 9a6a00 3b6fc4 a23b97 1f7f86 b59aa3 80606b a81f3c 326a3c 815800 2c59a3 87307d 166a70 2e1a22', '#fbe8ed'),
    T('mint', 'Mint', '#f4fbf8', '#1f3a30', '#0f8a5f', '1f3a30 b8383d 13794f 8a6300 1f6fa8 7d4a9e 0f766e 90a89f 5a766b 9c2b30 0f6542 735200 185a89 683c85 0b615b 10241d', '#e4f4ec'),
    T('contrast-light', 'High Contrast Light', '#ffffff', '#000000', '#0047ab', '000000 a80000 006100 6b4e00 0036a8 74008a 005f66 767676 4d4d4d c00000 007500 825f00 0047d6 8f00a8 00747c 000000', '#f0f0f0'),
  ];
  const byId = new Map(PRESETS.map((p) => [p.id, p]));
  const DEFAULT = 'warehouse';
  const isDark = (bg) => luminance(rgb(bg)) < 0.2;

  // ---------------------------------------------------------------- derivation
  // What can be chosen one by one in a custom theme.
  const UI_KEYS = [['bg', 'Background'], ['panel', 'Panels'], ['panel2', 'Raised panels'], ['line', 'Borders'], ['text', 'Text'],
    ['muted', 'Secondary text'], ['accent', 'Accent'], ['ok', 'Success'], ['warn', 'Warning'], ['err', 'Error']];
  const TERM_KEYS = [['background', 'Background'], ['foreground', 'Text'], ['cursor', 'Cursor'], ['selectionBackground', 'Selection'],
    ...ANSI.map((k) => [k, k.replace(/^bright(.)/, (m, c) => `Bright ${c.toLowerCase()}`).replace(/^./, (c) => c.toUpperCase())])];

  // The other colours of the style sheets: [exactly what the built-in dark theme uses, how any other theme gets it].
  const lit = (t, c, pct = 0) => (pct ? mix(c, t.text, pct) : c);
  const on = (t, colour, want = 4.5) => readable(colour, [t.bg, t.panel, t.panel2], want);
  const DERIVED = {
    // Depth (the sidebar): the lit top edge of a raised surface, the surface itself, the chrome and the sunken list.
    edge: ['#ffffff12', (t) => (t.dark ? '#ffffff12' : '#ffffffd0')],
    raise: ['#252e3b', (t) => (t.dark ? mix(t.panel2, t.text, 0.06) : mix(t.bg, '#ffffff', 0.7))],
    chrome: ['#1a2029', (t) => (t.dark ? mix(t.panel, t.text, 0.03) : mix(t.panel, '#ffffff', 0.35))],
    well: ['#10141a', (t) => (t.dark ? mix(t.panel, '#000000', 0.22) : mix(t.panel, t.text, 0.035))],
    'line-2': ['#323b48', (t) => mix(t.line, t.text, 0.1)],
    'line-3': ['#47617f', (t) => mix(t.line, t.accent, 0.45)],
    'line-4': ['#2b3441', (t) => t.line],
    'line-5': ['#3a4656', (t) => mix(t.line, t.text, 0.18)],
    sunken: ['#0b0d11', (t) => mix(t.bg, t.dark ? '#000000' : t.text, t.dark ? 0.2 : 0.06)],
    hover: ['#26303d', (t) => mix(t.panel2, t.text, 0.08)],
    sel: ['#1d3550', (t) => mix(t.panel, t.accent, t.dark ? 0.24 : 0.18)],
    'sel-text': ['#2f4a66', (t) => t.term.selectionBackground],
    faint: ['#4b5666', (t) => readable(mix(t.muted, t.panel, 0.35), [t.bg, t.panel], 2.4)],
    'faint-2': ['#5b6676', (t) => readable(mix(t.muted, t.panel, 0.25), [t.bg, t.panel], 2.8)],
    'muted-2': ['#66748a', (t) => mix(t.muted, t.panel, 0.2)],
    'zone': ['#46536a', (t) => mix(t.line, t.text, 0.3)],
    head: ['#141a22', (t) => t.panel],
    'head-focus': ['#1b2430', (t) => mix(t.panel2, t.accent, t.dark ? 0.08 : 0.12)],
    float: ['#1c232e', (t) => t.panel2],
    'float-2': ['#131922', (t) => t.panel],
    'float-3': ['#0c1119', (t) => mix(t.bg, t.panel2, 0.5)],
    tile: ['#1c2733', (t) => t.panel2],
    'tile-2': ['#16202b', (t) => t.panel],
    primary: ['#1d6fcf', (t) => readable(t.accent, ['#ffffff'], 4.6)],
    'primary-hover': ['#2a7fe0', (t) => mix(readable(t.accent, ['#ffffff'], 4.6), '#000000', 0.1)],
    'primary-line': ['#3b86e0', (t) => mix(readable(t.accent, ['#ffffff'], 4.6), t.text, 0.15)],
    'primary-line-2': ['#6aa8f0', (t) => t.accent],
    switch: ['#2c6aa0', (t) => readable(t.accent, ['#ffffff'], 3)],
    knob: ['#aab4c2', (t) => (t.dark ? mix(t.muted, t.text, 0.5) : '#ffffff')],
    'on-accent': ['#0b1220', (t) => (contrast('#000000', t.accent) > contrast('#ffffff', t.accent) ? '#0b0f16' : '#ffffff')],
    'err-bg': ['#3a1f1f', (t) => mix(t.panel, t.err, t.dark ? 0.2 : 0.12)],
    'err-btn': ['#4a2624', (t) => mix(t.panel, t.err, t.dark ? 0.28 : 0.2)],
    'err-btn-hover': ['#5c2f2c', (t) => mix(t.panel, t.err, t.dark ? 0.38 : 0.3)],
    'err-line': ['#6b3230', (t) => mix(t.panel, t.err, 0.45)],
    'err-line-2': ['#8a4542', (t) => mix(t.panel, t.err, 0.62)],
    'err-ink': ['#ffd6d3', (t) => readable(mix(t.text, t.err, 0.35), [mix(t.panel, t.err, 0.38)], 4.5)],
    'ok-bg': ['#173a28', (t) => mix(t.panel, t.ok, t.dark ? 0.2 : 0.14)],
    'warn-bg': ['#4a3c17', (t) => mix(t.panel, t.warn, t.dark ? 0.22 : 0.14)],
    'danger-hover': ['#c4393c', () => '#c4393c'],
    'del-ink': ['#c98a86', (t) => on(t, mix(t.err, t.muted, 0.35))],
    'del-ink-2': ['#e08a86', (t) => on(t, mix(t.err, t.text, 0.2))],
    'add-ink': ['#7fc9a2', (t) => on(t, mix(t.ok, t.muted, 0.25))],
    guide: ['#ff6fae', (t) => on(t, t.term.magenta, 3)],
    'syn-kw': ['#569cd6', (t) => on(t, t.term.blue)],
    'syn-type': ['#4ec9b0', (t) => on(t, t.term.cyan)],
    'syn-fn': ['#dcdcaa', (t) => on(t, t.term.yellow)],
    'syn-str': ['#ce9178', (t) => on(t, mix(t.term.red, t.term.yellow, 0.45))],
    'syn-num': ['#b5cea8', (t) => on(t, t.term.green)],
    'syn-com': ['#6a9955', (t) => on(t, mix(t.term.green, t.muted, 0.6), 3.5)],
    'syn-attr': ['#9cdcfe', (t) => on(t, mix(t.term.brightCyan, t.term.brightBlue, 0.5))],
    'syn-meta': ['#d7ba7d', (t) => on(t, mix(t.term.yellow, t.text, 0.2))],
    'ico-orange': ['#e08a4d', (t) => on(t, mix(t.term.red, t.term.yellow, 0.5), 3)],
    'ico-purple': ['#b58cff', (t) => on(t, t.term.magenta, 3)],
    'ico-text': ['#aab4c2', (t) => on(t, mix(t.muted, t.text, 0.5), 3)],
    'ico-folder': ['#d9a845', (t) => on(t, t.term.yellow, 2.6)],
    'tint-red': ['#e5534b', (t) => t.term.red],
    'tint-orange': ['#e0823d', (t) => mix(t.term.red, t.term.yellow, 0.5)],
    'tint-yellow': ['#d4b13f', (t) => t.term.yellow],
    'tint-green': ['#4fae6a', (t) => t.term.green],
    'tint-teal': ['#3fb1a8', (t) => t.term.cyan],
    'tint-blue': ['#4c8fe0', (t) => t.term.blue],
    'tint-purple': ['#9a6ee0', (t) => t.term.magenta],
    'tint-pink': ['#d9649f', (t) => mix(t.term.magenta, t.term.red, 0.5)],
    'tint-gray': ['#8b95a3', (t) => t.muted],
    'desk-1': ['#0f1620', (t) => mix(t.bg, t.accent, 0.035)],
    'desk-2': ['#0a0d12', (t) => mix(t.bg, t.dark ? '#000000' : t.text, t.dark ? 0.25 : 0.035)],
    'glow-1': ['#4884d6', (t) => t.accent],
    'glow-2': ['#7e57c2', (t) => t.term.magenta],
    dot: ['#aabedc', (t) => mix(t.muted, t.text, t.dark ? 0.6 : 0.2)],
    // Writing on the canvas, and the marks of the programs in the windows.
    'ink-0': ['#e8eef7', (t) => on(t, t.text, 4.5)],
    'ink-1': ['#8ab4f8', (t) => on(t, t.term.blue, 3)],
    'ink-2': ['#7fe0c3', (t) => on(t, t.term.cyan, 3)],
    'ink-3': ['#f2c55c', (t) => on(t, t.term.yellow, 3)],
    'ink-4': ['#f28b82', (t) => on(t, t.term.red, 3)],
    'ink-5': ['#c3a6ff', (t) => on(t, t.term.magenta, 3)],
    ...Object.fromEntries(Object.entries({
      claude: '#e08660', codex: '#7fe0c3', opencode: '#e6e2da', agy: '#7c9cff', gemini: '#8ab4f8', aider: '#6fd08c', vim: '#6fbf5f', ssh: '#e0b04d',
      python: '#5a9fd4', python2: '#ffd45e', node: '#7cc56a', git: '#f07a5a', docker: '#4fb0f0', top: '#4fce8a', tmux: '#4fce8a',
      shell: '#5fb3ff', files: '#f2c55c', vnc: '#b58cf0', teams: '#6fc7d9', supervisor: '#ef8fbe',
    }).map(([k, c]) => [`app-${k}`, [c, (t) => on(t, c, 3)]])),
  };

  // The colours of one theme: a built-in one, with what a custom theme changes on top.
  function resolve(preset, over = {}, keep = true) {
    const ui = over.ui || {}, term = over.term || {};
    const bg = ui.bg || preset.bg;
    const dark = isDark(bg);
    const fg = ui.text || preset.fg;
    const accent = ui.accent || preset.accent;
    const panel = ui.panel || (!ui.bg && preset.panel) || mix(bg, fg, 0.045);
    const panel2 = ui.panel2 || mix(panel, fg, 0.05);
    const t = {
      dark, bg, panel, panel2,
      line: ui.line || mix(panel2, fg, 0.09),
      text: fg,
      muted: ui.muted || mix(fg, bg, 0.4),
      accent,
      ok: ui.ok || preset.ansi[2], warn: ui.warn || preset.ansi[3], err: ui.err || preset.ansi[1],
    };
    const exact = preset.id === DEFAULT && !over.ui && !over.term;
    if (exact) Object.assign(t, { panel2: '#1c222b', line: '#262d38', muted: '#7d8898' });
    const adjusted = new Set(); // the keys a legibility rule changed
    const fix = (obj, key, backgrounds, want, tag) => {
      const next = readable(obj[key], backgrounds, want);
      if (next !== obj[key]) { obj[key] = next; adjusted.add(tag); }
    };
    if (keep && !exact) {
      const surfaces = [t.bg, t.panel, t.panel2];
      fix(t, 'text', surfaces, 5.5, 'ui.text');
      fix(t, 'muted', surfaces, 4, 'ui.muted');
      for (const k of ['accent', 'ok', 'warn', 'err']) fix(t, k, surfaces, 3.5, `ui.${k}`);
    }
    const x = {
      background: term.background || bg,
      foreground: term.foreground || (ui.text ? t.text : preset.fg),
      cursor: term.cursor || accent,
      selectionBackground: term.selectionBackground || mix(term.background || bg, accent, dark ? 0.32 : 0.25),
    };
    ANSI.forEach((k, i) => { x[k] = term[k] || preset.ansi[i]; });
    if (exact) x.selectionBackground = '#2f4a66';
    if (keep && !exact) {
      const b = [x.background];
      fix(x, 'foreground', b, 6, 'term.foreground');
      fix(x, 'cursor', b, 3, 'term.cursor');
      // Black and white are used as backgrounds as much as for text: every cell's own contrast rule covers them.
      for (const i of [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14]) fix(x, ANSI[i], b, 3, `term.${ANSI[i]}`);
      fix(x, 'brightBlack', b, 2.6, 'term.brightBlack');
      if (contrast(x.foreground, x.selectionBackground) < 4.5) {
        x.selectionBackground = mix(x.background, x.selectionBackground, 0.55);
        adjusted.add('term.selectionBackground');
      }
    }
    x.cursorAccent = x.background;
    x.selectionInactiveBackground = exact ? '#26374a' : mix(x.background, x.selectionBackground, 0.7);
    t.term = x;
    const vars = { bg: t.bg, panel: t.panel, 'panel-2': t.panel2, line: t.line, text: t.text, muted: t.muted, accent: t.accent, ok: t.ok, warn: t.warn, err: t.err,
      hi: dark ? '#ffffff' : '#000000', shade: dark ? '#000000' : '#1b263b73', 'term-bg': x.background, 'term-fg': x.foreground };
    for (const [name, [given, how]] of Object.entries(DERIVED)) vars[name] = exact ? given : lit(t, how(t));
    t.vars = vars;
    t.adjusted = adjusted;
    return t;
  }

  // ---------------------------------------------------------------- settings
  const KEY = 'wt.theme';
  const clean = (s) => {
    const colours = (o, keys) => {
      const out = {};
      for (const [k] of keys) if (o && /^#[0-9a-f]{6}$/i.test(o[k])) out[k] = o[k].toLowerCase();
      return Object.keys(out).length ? out : undefined;
    };
    const c = s && typeof s.custom === 'object' && s.custom;
    return {
      id: s && (s.id === 'custom' || byId.has(s.id)) ? s.id : DEFAULT,
      adapt: !s || s.adapt !== false,
      keep: !s || s.keep !== false,
      custom: c ? { base: byId.has(c.base) ? c.base : DEFAULT, ui: colours(c.ui, UI_KEYS), term: colours(c.term, TERM_KEYS) } : null,
      at: Number(s && s.at) || 0,
    };
  };
  const stored = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
  let settings = clean(stored());
  if (settings.id === 'custom' && !settings.custom) settings.id = DEFAULT;

  let now = null;
  const listeners = new Set();
  function compute(s) {
    if (s.id === 'custom' && s.custom) return resolve(byId.get(s.custom.base), s.custom, s.keep);
    return resolve(byId.get(s.id) || byId.get(DEFAULT), {}, s.keep);
  }
  function paint() {
    const root = document.documentElement;
    for (const [k, v] of Object.entries(now.vars)) root.style.setProperty(`--${k}`, v);
    root.style.colorScheme = now.dark ? 'dark' : 'light';
    root.dataset.theme = now.dark ? 'dark' : 'light';
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.append(meta); }
    meta.content = now.panel;
  }
  function apply() {
    now = compute(settings);
    paint();
    for (const f of listeners) { try { f(now, settings); } catch (err) { console.error(err); } }
  }
  function set(change, { save = true } = {}) {
    settings = clean({ ...settings, ...change, at: save ? Date.now() : settings.at });
    if (settings.id === 'custom' && !settings.custom) settings.id = DEFAULT;
    if (save) store();
    apply();
  }
  function store() {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private window: the choice lasts this page */ }
    for (const f of savers) f(settings);
  }
  const savers = new Set();

  // ---------------------------------------------------------------- what programs paint themselves
  const CUBE = [0, 95, 135, 175, 215, 255];
  const indexed = (n) => {
    if (n >= 232) return [8 + 10 * (n - 232), 8 + 10 * (n - 232), 8 + 10 * (n - 232)];
    const i = n - 16;
    return [CUBE[Math.floor(i / 36)], CUBE[Math.floor(i / 6) % 6], CUBE[i % 6]];
  };
  // Which kind of background the terminals have, or null when programs' colours are left as they are. What is turned
  // over depends only on this, so output already drawn stays right when the theme changes within the same kind.
  const mode = () => (settings.adapt ? (now.dark ? 'dark' : 'light') : null);
  const memo = new Map();
  // A background a program asked for itself, as it should be shown: itself (null), the theme's own ('default'),
  // or another.
  function turn(kind, c) {
    const key = `${kind}${c[0]},${c[1]},${c[2]}`;
    let out = memo.get(key);
    if (out !== undefined) return out;
    const [L, a, b] = toLab(c);
    out = null;
    // A neutral near black is a program painting its whole screen: that is the theme's background.
    if (Math.hypot(a, b) < 0.035 && L < 0.19) out = 'default';
    // Dark boxes become pale ones of the same hue, still standing out from the page. On a dark theme light
    // backgrounds are left, and so are strong colours on a light one: highlights, meant to stand out.
    else if (kind === 'light' && L < 0.55 && !(L > 0.45 && Math.hypot(a, b) > 0.14)) out = fromLab(Math.max(0.74, Math.min(0.9, 0.99 - L * 0.45)), a * 0.55, b * 0.55);
    if (memo.size > 4000) memo.clear();
    memo.set(key, out);
    return out;
  }
  // A text colour a program asked for, judged by what it is painted on: `under` is the program's own background
  // (null: the default, true: one of the 16 colours). Half block and box characters draw surfaces with the text
  // colour, and the terminal's contrast rule leaves them alone: those must follow the backgrounds. `surfaces` holds
  // the colours the program has painted backgrounds with. Returns the colour to show, or null to keep it.
  function turnText(kind, c, under, surfaces) {
    if (under === true) return null;
    const [L, a, b] = toLab(c);
    const floor = under ? toLab(under)[0] : null;
    const asBackground = () => {
      const next = turn(kind, c);
      return next === 'default' ? rgb(now.term.background) : next;
    };
    // Near black on something dark is not text to read: it is the edge of a surface.
    if (floor !== null && floor < 0.4 && L < (kind === 'light' ? 0.4 : 0.19)) return asBackground();
    if (kind !== 'light') return null;
    if (under && !turn(kind, under)) return null; // on a light or strong colour that stays: the program's choice
    if (under === null && L >= 0.19 && surfaces?.has(`${c}`)) return asBackground();
    if (L <= 0.64) return null;
    // Pale greys become dark ones; a pale colour is only deepened, or yellow and green would end up black.
    return fromLab(Math.hypot(a, b) < 0.06 ? Math.max(0.22, 1.06 - L * 0.86) : 0.53, a, b);
  }

  const SGR = /\x1b(?:\[([0-9;:]*)m|8|\[u|\[\?1049l)/g;
  const PARTIAL = /^\x1b(\[\??[0-9;:]*)?$/;

  // The parts of an SGR sequence, each with the colour it sets: { fg | bg: [r, g, b] | true | null }.
  function read(params) {
    const parts = params.split(';');
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const colon = p.includes(':');
      const s = colon ? p.split(':') : null;
      const head = colon ? s[0] : p;
      if (head === '38' || head === '48' || head === '58') {
        // 38;2;r;g;b and 38;5;n, or 38:2::r:g:b, 38:2:r:g:b and 38:5:n
        const sort = colon ? s[1] : parts[i + 1];
        const n = colon ? 0 : sort === '2' ? 4 : sort === '5' ? 2 : 0;
        if (!colon && (!n || i + n >= parts.length)) { out.push({ text: parts.slice(i).join(';') }); break; }
        const args = colon ? s.slice(2) : parts.slice(i + 2, i + n + 1);
        const text = colon ? p : parts.slice(i, i + n + 1).join(';');
        let colour = true;
        if (sort === '2' && args.length >= 3) colour = args.slice(-3).map((v) => Number(v) & 255);
        else if (sort === '5' && Number(args[0]) >= 16 && Number(args[0]) < 256) colour = indexed(Number(args[0]));
        out.push(head === '38' ? { text, fg: colour } : head === '48' ? { text, bg: colour } : { text });
        i += n;
        continue;
      }
      const v = Number(head);
      if (v === 0) out.push({ text: p, fg: null, bg: null });
      else if (v === 39) out.push({ text: p, fg: null });
      else if (v === 49) out.push({ text: p, bg: null });
      else if ((v >= 30 && v <= 37) || (v >= 90 && v <= 97)) out.push({ text: p, fg: true });
      else if ((v >= 40 && v <= 47) || (v >= 100 && v <= 107)) out.push({ text: p, bg: true });
      else out.push({ text: p });
    }
    return out;
  }

  // One SGR sequence, with the colours turned over where needed; null when it stays as it is. The colours in force
  // are kept in `stream`, since a background may be set after the text colour it changes the meaning of.
  function sgr(stream, kind, params) {
    const parts = read(params);
    let fgAt = -1;
    parts.forEach((part, i) => {
      if (part.fg !== undefined) { stream.fg = Array.isArray(part.fg) ? part.fg : null; fgAt = i; }
      if (part.bg !== undefined) {
        stream.bg = part.bg;
        if (Array.isArray(part.bg)) {
          if (stream.surfaces.size > 500) stream.surfaces.clear();
          stream.surfaces.add(`${part.bg}`);
        }
      }
    });
    let changed = false;
    const out = parts.map((part) => {
      const next = Array.isArray(part.bg) && turn(kind, part.bg);
      if (!next) return part.text;
      changed = true;
      return next === 'default' ? '49' : `48;2;${next.join(';')}`;
    });
    if (stream.fg) {
      const next = turnText(kind, stream.fg, stream.bg, stream.surfaces);
      if (next && `${next}` === `${rgb(now.term.background)}`) stream.baked = now.term.background;
      const want = `38;2;${(next || stream.fg).join(';')}`;
      const set = fgAt >= 0 && Array.isArray(parts[fgAt].fg); // this sequence sets it
      if (set) {
        if (next) { out[fgAt] = want; changed = true; }
      } else if (want !== stream.shown) {
        out.push(want);
        changed = true;
      }
      stream.shown = want;
    }
    return changed ? out.join(';') : null;
  }

  // What adapt() remembers between the pieces of one terminal's output; a new one for a cleared screen.
  const newStream = () => ({ held: '', fg: null, bg: null, shown: null, baked: null, surfaces: new Set() });
  // Terminal output on its way to the screen. A sequence may arrive in two pieces.
  function adapt(stream, data, kind) {
    let text = stream.held ? stream.held + data : data;
    stream.held = '';
    if (!kind) return text;
    const esc = text.lastIndexOf('\x1b');
    if (esc >= 0 && text.length - esc < 64 && PARTIAL.test(text.slice(esc))) {
      stream.held = text.slice(esc);
      text = text.slice(0, esc);
    }
    return text.replace(SGR, (whole, params) => {
      if (params === undefined) { stream.fg = stream.bg = null; return whole; } // the colours in force are not known
      const next = sgr(stream, kind, params);
      return next === null ? whole : `\x1b[${next}m`;
    });
  }
  // The same for what is drawn outside a terminal (the history view). `fg`, `bg`: what the program asked for,
  // [r, g, b], true (one of the 16) or null. Returns the pair to show, each [r, g, b], 'default' or null (keep).
  function turned(fg, bg, surfaces) {
    const kind = mode();
    if (!kind) return [null, null];
    return [Array.isArray(fg) ? turnText(kind, fg, bg, surfaces) : null, Array.isArray(bg) ? turn(kind, bg) : null];
  }

  // ---------------------------------------------------------------- the minimum contrast, as the terminals apply it
  // xterm's own rule, for what is drawn outside it (the pictures of terminals in window mode): darken or lighten the
  // text in steps of a tenth until it stands out enough, or take whichever of the two ways got further.
  function ensureContrast(fg, bg, want) {
    const f = rgb(fg), b = rgb(bg);
    const lf = luminance(f), lb = luminance(b);
    if (ratio(lf, lb) >= want) return fg;
    const down = (c) => {
      const o = [...c];
      while (ratio(luminance(o), lb) < want && (o[0] > 0 || o[1] > 0 || o[2] > 0)) for (let i = 0; i < 3; i++) o[i] -= Math.max(0, Math.ceil(o[i] * 0.1));
      return o;
    };
    const up = (c) => {
      const o = [...c];
      while (ratio(luminance(o), lb) < want && (o[0] < 255 || o[1] < 255 || o[2] < 255)) for (let i = 0; i < 3; i++) o[i] = Math.min(255, o[i] + Math.ceil((255 - o[i]) * 0.1));
      return o;
    };
    const [first, second] = lf < lb ? [down, up] : [up, down];
    let out = first(f);
    if (ratio(luminance(out), lb) < want) {
      const other = second(f);
      if (ratio(luminance(other), lb) > ratio(luminance(out), lb)) out = other;
    }
    return hex(out);
  }

  now = compute(settings);
  paint();
  // Another tab of the same browser changed it.
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return;
    settings = clean(stored());
    apply();
  });

  return {
    presets: PRESETS, UI_KEYS, TERM_KEYS, ANSI, DEFAULT,
    current: () => now,
    settings: () => settings,
    get: (name) => now.vars[name],
    xterm: () => ({ ...now.term }),
    set,
    // Settings saved on the server by another browser: taken when newer than what this one has.
    merge(remote) {
      if (!remote || !(Number(remote.at) > settings.at)) return;
      settings = clean(remote);
      try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* lasts this page */ }
      apply();
    },
    onChange: (f) => { listeners.add(f); },
    onSave: (f) => { savers.add(f); },
    resolve, contrast, readable, ensureContrast, mode, newStream, adapt, turned,
  };
})();
