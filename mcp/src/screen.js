'use strict';
// A terminal's screen as text, and what can be told from it: a question waiting for an answer, a sign of work, text
// typed and not yet sent. Rendered with the same terminal emulator the page uses, from the server's snapshot.
const { Terminal } = require('@xterm/headless');
const { Unicode11Addon } = require('@xterm/addon-unicode11');

function terminal(cols = 120, rows = 32, scrollback = 5000) {
  const term = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  return term;
}

// The text of buffer rows [from, to), lines the terminal wrapped joined back into one.
function text(term, from = 0, to = term.buffer.active.length) {
  const buf = term.buffer.active;
  const out = [];
  for (let i = Math.max(0, from); i < Math.min(to, buf.length); i++) {
    const line = buf.getLine(i);
    if (!line) continue;
    const s = line.translateToString(!buf.getLine(i + 1)?.isWrapped);
    if (line.isWrapped && out.length) out[out.length - 1] += s;
    else out.push(s);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out.map((l) => l.trimEnd()).join('\n');
}

// The last `n` rows that have something on them at the end: a screen not yet filled has blank rows below.
function lastLines(term, n) {
  const buf = term.buffer.active;
  let end = buf.length;
  while (end > 0 && !buf.getLine(end - 1)?.translateToString(true).trim()) end--;
  return text(term, end - n, end);
}
const visible = (term) => text(term, term.buffer.active.baseY);

// The rows as shown, without joining.
function rows(term) {
  const buf = term.buffer.active;
  const out = [];
  for (let i = buf.baseY; i < buf.length; i++) out.push(buf.getLine(i)?.translateToString(true) || '');
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out;
}

const CURSOR_OPTION = /^[\s│┃|]*[❯›>▶]\s*\d{1,2}\.\s+\S/;
const OPTION = /^[\s│┃|]*(?:[❯›>▶]\s*)?\d{1,2}\.\s+\S/;
const ASKS = /(Do you (want|trust)|Would you like|Allow (this|the|command)|Permission required|requires approval|Press enter to (confirm|continue)|Enter to (select|confirm)|Esc to cancel)/i;
// Menus without numbers ("Trust this folder?"): told by the keys they offer at the foot of the screen.
const MENU_FOOT = /(enter to (confirm|select|submit)|esc to (cancel|reject))/i;
const CURSOR_ROW = /^[\s│┃|]*❯\s+\S/;
const APPROVAL = /(proceed|allow|permission|approve|run the following|make this edit|trust)/i;
// Antigravity's foot line while it works: "esc to cancel" at the left edge, the model's name far to the right.
const WORKING = /(esc to interrupt|esc\s+interrupt|esc again to interrupt|ctrl\+c to interrupt|^esc to cancel\s{3,}.*·)/i;
// Antigravity's menus without numbers (trusting a folder) keep a ">" cursor.
const AGY_MENU_FOOT = /↑\/↓ navigate · enter confirm/i;

// A list of choices with the cursor on one of them, at the bottom of the screen: the program is waiting for an answer.
// The cursor is required, so that a numbered list in an answer is not taken for a menu.
// The question: what precedes the row `at`, up to a rule or a blank stretch.
function asked(tail, at) {
  let from = at;
  for (let blank = 0; from > 0 && at - from < 18; from--) {
    const l = tail[from - 1].trim();
    if (/^[─━╌]{10,}$/.test(l)) break;
    blank = l ? 0 : blank + 1;
    if (blank >= 3) break;
  }
  const shown = tail.slice(from).map((l) => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { kind: APPROVAL.test(shown) ? 'approval' : 'question', text: shown };
}

function dialog(term) {
  const all = rows(term);
  const tail = all.slice(-30);
  let at = -1;
  for (let i = tail.length - 1; i >= 0; i--) if (CURSOR_OPTION.test(tail[i])) { at = i; break; }
  const opencode = tail.findIndex((l) => /Permission required/i.test(l));
  if (at < 0) {
    // OpenCode draws its own side panel on the same rows: what is far to the right of the question is not part of it.
    if (opencode >= 0 && tail.slice(opencode).some((l) => /Allow once|Reject/i.test(l))) {
      const own = tail.slice(opencode).map((l) => l.replace(/^\s*┃ ?/, '').split(/\s{12,}/)[0].trim()).filter(Boolean);
      return { kind: 'approval', text: own.join('\n') };
    }
    if (tail.slice(-4).some((l) => AGY_MENU_FOOT.test(l))) {
      for (let i = tail.length - 2; i >= Math.max(0, tail.length - 16); i--) if (/^\s*>\s+\S/.test(tail[i])) return asked(tail, i);
    }
    if (tail.slice(-4).some((l) => MENU_FOOT.test(l))) {
      for (let i = tail.length - 2; i >= Math.max(0, tail.length - 16); i--) if (CURSOR_ROW.test(tail[i])) return asked(tail, i);
    }
    return null;
  }
  const below = tail.slice(at);
  const options = tail.filter((l) => OPTION.test(l));
  if (options.length < 2 && !below.some((l) => ASKS.test(l))) return null;
  return asked(tail, at);
}

const working = (term) => rows(term).slice(-14).some((l) => WORKING.test(l));

// Text sitting in the agent's input box (typed by someone and not sent). Placeholders are dim and do not count.
const PROMPT_ROW = /^([\s│┃|]{0,3})([❯›>])(\s)/;
// OpenCode's input is a box with a bar at the left and the model's name in its last row.
function boxDraft(all) {
  let bottom = all.length - 1;
  while (bottom >= 0 && !/╹▀{5,}/.test(all[bottom])) bottom--;
  if (bottom < 2) return undefined;
  const typed = [];
  for (let i = bottom - 2; i >= 0 && /^\s*┃/.test(all[i]); i--) {
    const s = all[i].replace(/^\s*┃ {0,3}/, '').split(/\s{12,}/)[0].trim(); // not the side panel
    if (s) typed.unshift(s);
  }
  const text = typed.join(' ');
  return text.length > 1 && !/^Ask anything/i.test(text) ? text : null;
}

// Antigravity's input sits between two rules, above a foot line of its own; its empty box shows the mode it is in.
function agyDraft(all) {
  const foot = all.length - 1;
  if (foot < 2 || !/^(\? for shortcuts|esc to cancel)\s{3,}/.test(all[foot])) return undefined;
  const rule = (l) => /^─{20,}/.test(l);
  let bottom = foot - 1;
  while (bottom > 0 && !rule(all[bottom])) bottom--;
  let top = bottom - 1;
  while (top >= 0 && !rule(all[top])) top--;
  if (top < 0 || !/^>/.test(all[top + 1] || '')) return undefined;
  const typed = all.slice(top + 1, bottom).map((l) => l.replace(/^>?\s*/, '').trim()).filter(Boolean).join(' ');
  return typed.length > 1 && !/\(shift\+tab to cycle\)$/.test(typed) ? typed : null;
}

function draft(term) {
  const box = boxDraft(rows(term));
  if (box !== undefined) return box;
  const agy = agyDraft(rows(term));
  if (agy !== undefined) return agy;
  const buf = term.buffer.active;
  const end = buf.baseY + rows(term).length;
  for (let i = end - 1; i >= Math.max(buf.baseY, end - 14); i--) {
    const line = buf.getLine(i);
    const s = line?.translateToString(true) || '';
    const m = s.match(PROMPT_ROW);
    if (!m || CURSOR_OPTION.test(s)) continue;
    let typed = '';
    const cell = buf.getNullCell();
    for (let x = m[0].length; x < line.length; x++) {
      if (!line.getCell(x, cell)) break;
      if (cell.isDim() || cell.isInverse()) continue;
      typed += cell.getChars() || ' ';
    }
    typed = typed.replace(/[│┃|]\s*$/, '').trim();
    return typed.length > 1 ? typed : null;
  }
  return null;
}

module.exports = { terminal, text, lastLines, visible, rows, dialog, working, draft };
