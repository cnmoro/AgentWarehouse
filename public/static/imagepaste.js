'use strict';
// Pasting an image (Ctrl+V / ⌘V with an image and no text on the clipboard):
// a dialog shows it and offers to turn it into text, by OCR on the server
// (faster-paddle) or a prompt to a multimodal model (OpenRouter), or to save it
// as a file on the server (/tmp) and give its path, for an agent. The text comes
// back in a second dialog, to copy or paste into the terminal (or Notes) it was
// pasted in. Needs a server with the 'image-paste' feature (lib/image.js).
// Uses from app.js: state, toast, sendInput, isMac.
(() => {
  const MAX_BYTES = 20 * 1024 * 1024;
  const MODE_KEY = 'wt.imagePasteMode';
  const MD_KEY = 'wt.imagePasteMarkdown'; // '1': the OCR gives Markdown
  const WRAP_KEY = 'wt.imagePasteWrap'; // '0': long lines of the result are not wrapped
  let open = false;  // one image at a time

  const h = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
    }
    n.append(...kids.flat().filter((x) => x != null && x !== false));
    return n;
  };
  const remember = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* private mode */ } return null; };

  // Asked on every paste (it is small), so OCR or a key set up later shows without a reload.
  async function getStatus() {
    const r = await fetch('/api/image/status');
    if (r.status === 401) { location.href = '/login'; throw new Error('Signed out.'); }
    if (!r.ok) throw new Error(`Error ${r.status}`);
    return r.json();
  }

  // The text without control characters but tab and newline: an ESC in a model's answer could
  // otherwise end the bracketed paste and run what follows in the shell.
  const clean = (t) => String(t).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

  function editable(el) {
    return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  }

  // Where the text can go back to: the Notes pad, or the terminal that had the keyboard.
  function destination(target) {
    if (target && target.classList && target.classList.contains('notes-text') && window.Notes) return { notes: true };
    return state.active ? { tab: state.active } : null;
  }

  function onPaste(e) {
    if (open || !Array.isArray(state.features) || !state.features.includes('image-paste')) return;
    const dt = e.clipboardData;
    if (!dt) return;
    const t = e.target;
    const ours = t && t.classList && (t.classList.contains('xterm-helper-textarea') || t.classList.contains('notes-text'));
    if (!ours && editable(t)) return; // other fields keep the browser's paste
    if (dt.getData('text/plain')) return; // text and an image (a spreadsheet's cells): the text wins
    const item = [...dt.items].find((i) => i.kind === 'file' && i.type.startsWith('image/'));
    const file = item && item.getAsFile();
    if (!file) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (file.size > MAX_BYTES) { toast('That image is larger than 20 MB.'); return; }
    chooseDialog(file, destination(t));
  }

  // The image as a data: URL (the page's CSP allows data: images, not blob:).
  function dataUrl(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new Error('Could not read the image.'));
      fr.readAsDataURL(file);
    });
  }

  async function call(url, init) {
    const res = await fetch(url, init);
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { location.href = '/login'; throw new Error('Signed out.'); }
    if (res.status === 413) throw new Error('That image is too large for the server.');
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  function modal(cls, form) {
    const dlg = h('dialog', { class: `tm-dialog ip-dialog ${cls}` }, form);
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
    document.body.append(dlg);
    dlg.showModal();
    return dlg;
  }

  function refocus(dest) {
    if (dest && dest.custom) { dest.custom.focus(); return; }
    if (dest && dest.tab) { const v = state.views.get(dest.tab); if (v && v.term) v.term.focus(); }
  }

  async function chooseDialog(file, dest) {
    open = true;
    let url;
    try { url = await dataUrl(file); } catch (x) { open = false; toast(x.message || String(x)); return; }
    const err = h('div', { class: 'tm-error', hidden: true });
    const note = h('small', { class: 'tm-muted', text: 'Checking what this server offers…' });
    const radio = (value, label) => {
      const input = h('input', { type: 'radio', name: 'mode', value, disabled: true }); // until the server says what it offers
      return { input, row: h('label', { class: 'ip-choice' }, input, h('span', {}, label)) };
    };
    const ocr = radio('ocr', 'Extract the text (OCR)');
    const ask = radio('ask', 'Ask a multimodal model');
    const save = radio('save', 'Save it as a file on the server (its path, for an agent)');
    const custom = dest && dest.custom;
    const send = custom && custom.attach ? radio('send', custom.attach.label) : null;
    const all = { ...(send ? { send } : {}), ocr, ask, save };
    if (send) send.input.disabled = false;
    const md = h('input', { type: 'checkbox', name: 'markdown' });
    const mdText = h('span', { text: 'As Markdown (headings, lists and tables)' });
    const mdRow = h('label', { class: 'ip-choice ip-sub', hidden: true }, md, mdText);
    const prompt = h('textarea', { name: 'prompt', rows: 3, spellcheck: 'false', 'aria-label': 'Prompt' });
    const promptBox = h('label', { class: 'tm-field', hidden: true }, h('span', { class: 'tm-label', text: 'Prompt' }), prompt,
      h('small', { class: 'tm-muted', text: 'Ctrl+Enter runs it.' }));
    const run = h('button', { class: 'tool-btn primary-btn', type: 'submit', text: 'Run', disabled: true });
    let ctl = null;
    const form = h('form', { class: 'tm-form', method: 'dialog' },
      h('h3', { text: 'Pasted image' }),
      h('div', { class: 'ip-preview' }, h('img', { src: url, alt: 'The pasted image' })),
      h('fieldset', { class: 'tm-fieldset ip-modes' }, h('legend', { text: 'What to do with it' }), send ? send.row : null, ocr.row, mdRow, ask.row, save.row, note),
      promptBox, err,
      h('div', { class: 'tm-row tm-buttons' }, h('span', { class: 'tm-spacer' }),
        h('button', { class: 'tool-btn', type: 'button', text: 'Cancel', onclick: () => dlg.close() }), run));
    const dlg = modal('', form);
    dlg.addEventListener('close', () => {
      if (ctl) ctl.abort();
      dlg.remove();
      if (!dlg.dataset.done) { open = false; refocus(dest); } // else the result dialog is open now
    });

    const mode = () => Object.keys(all).find((k) => all[k].input.checked) || null;
    const enable = () => { ocr.input.disabled = !st.ocr; ask.input.disabled = !st.ask; save.input.disabled = !st.save; };
    const sync = () => {
      promptBox.hidden = mode() !== 'ask';
      mdRow.hidden = mode() !== 'ocr' || st.markdown === undefined; // a server still running the older code
      run.disabled = !mode();
      if (mode() === 'ask') prompt.focus();
    };
    for (const r of Object.values(all)) r.input.addEventListener('change', sync);
    form.onsubmit = (e) => e.preventDefault(); // until the server has answered
    prompt.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });

    let st;
    try { st = await getStatus(); } catch (x) { note.textContent = `Could not ask the server: ${x.message || x}`; return; }
    if (!dlg.open) return;
    prompt.value = st.prompt || '';
    enable();
    md.disabled = !st.markdown;
    md.checked = !!st.markdown && remember(MD_KEY) === '1';
    if (st.markdown === false) mdText.textContent = 'As Markdown (needs faster-indra, see the README)';
    md.addEventListener('change', () => remember(MD_KEY, md.checked ? '1' : '0'));
    ask.row.querySelector('span').textContent = `Ask a multimodal model (${st.model})`;
    const off = [];
    if (!st.ocr) off.push('OCR is not installed on this server');
    if (!st.ask) off.push('there is no OpenRouter key on this server');
    note.textContent = off.length ? `${off.join('; ')} (see the README).` : '';
    note.hidden = !off.length;
    const last = remember(MODE_KEY);
    const pick = [all[custom ? 'send' : last], ocr, ask, save].find((r) => r && !r.input.disabled);
    if (pick) pick.input.checked = true;
    sync();
    if (mode() !== 'ask') run.focus();

    form.onsubmit = async (e) => {
      e.preventDefault();
      const m = mode();
      if (!m) return;
      if (m === 'send') { dlg.close(); custom.attach.run(); return; }
      remember(MODE_KEY, m);
      err.hidden = true;
      run.disabled = true;
      for (const r of Object.values(all)) r.input.disabled = true;
      prompt.disabled = true;
      const asMarkdown = m === 'ocr' && md.checked;
      md.disabled = true;
      run.textContent = { ocr: 'Reading…', ask: 'Asking…', save: 'Saving…' }[m];
      ctl = new AbortController();
      try {
        const data = m !== 'ask'
          ? await call(`/api/image/${m}${asMarkdown ? '?format=markdown' : ''}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file, signal: ctl.signal })
          : await call('/api/image/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image: url.slice(url.indexOf(',') + 1), prompt: prompt.value }), signal: ctl.signal });
        ctl = null;
        dlg.dataset.done = '1';
        dlg.close();
        if (m === 'save') resultDialog('Saved on the server', clean(data.text || ''), dest, { rows: 2, hint: 'Paste the path to your agent: it reads the image from there. Files older than 7 days are removed.' });
        else resultDialog(m === 'ocr' ? `Text in the image${asMarkdown ? ' (Markdown)' : ''}` : `Answer of ${data.model || st.model}`, clean(data.text || ''), dest);
      } catch (x) {
        ctl = null;
        if (!dlg.open) return; // cancelled
        err.textContent = x.message || String(x);
        err.hidden = false;
        run.textContent = 'Run';
        run.disabled = false;
        enable();
        md.disabled = !st.markdown;
        prompt.disabled = false;
      }
    };
  }

  function resultDialog(title, text, dest, { rows = 14, hint = '' } = {}) {
    const empty = !text.trim();
    const note = h('div', { class: 'tm-error', hidden: true });
    const box = h('textarea', { class: `ip-text${rows < 4 ? ' short' : ''}`, rows, spellcheck: 'false', 'aria-label': title });
    box.value = empty ? '' : text;
    // Wrapping is only how the box shows the text: what is copied or pasted keeps its own lines.
    let wrap = null; // a path (the short box) always wraps
    if (!empty && rows >= 4) {
      const input = h('input', { type: 'checkbox', name: 'wrap' });
      input.checked = remember(WRAP_KEY) !== '0';
      const apply = () => box.classList.toggle('wrap', input.checked);
      input.addEventListener('change', () => { apply(); remember(WRAP_KEY, input.checked ? '1' : '0'); });
      apply();
      wrap = h('label', { class: 'ip-choice ip-wrap' }, input, h('span', { text: 'Word wrap' }));
    }
    const target = dest && dest.custom ? dest.custom.label : dest && dest.notes ? 'Insert in Notes' : 'Paste into terminal';
    const canSend = !empty && dest && (dest.custom ? dest.custom.ready() : dest.notes ? !!window.Notes : state.tabs.some((t) => t.id === dest.tab));
    const form = h('form', { class: 'tm-form', method: 'dialog' },
      h('h3', { text: title }),
      empty ? h('p', { class: 'tm-muted', text: 'No text was found in the image.' }) : box,
      wrap,
      hint ? h('small', { class: 'tm-muted', text: hint }) : null,
      note,
      h('div', { class: 'tm-row tm-buttons' },
        canSend ? h('button', { class: 'tool-btn', type: 'button', text: target, onclick: () => {
          const v = clean(box.value);
          dlg.close();
          if (dest.custom) dest.custom.insert(v);
          else if (dest.notes) window.Notes.insert(v);
          else {
            // Through xterm when it is loaded: bracketed paste, so a shell or an agent takes it as one paste.
            const view = state.views.get(dest.tab);
            if (view && view.term) view.term.paste(v); else sendInput(dest.tab, v);
          }
        } }) : null,
        h('span', { class: 'tm-spacer' }),
        h('button', { class: 'tool-btn', type: 'button', text: 'Close', onclick: () => dlg.close() }),
        empty ? null : h('button', { class: 'tool-btn primary-btn', type: 'submit', text: 'Copy' })));
    const dlg = modal('wide', form);
    open = true;
    form.onsubmit = async (e) => {
      e.preventDefault();
      let ok = false;
      if (navigator.clipboard && window.isSecureContext) {
        try { await navigator.clipboard.writeText(box.value); ok = true; } catch { /* below */ }
      }
      if (!ok) { // plain http: copy from the textarea itself (the rest of the page is inert under the modal)
        box.focus(); box.select();
        try { ok = document.execCommand('copy'); } catch { /* nothing else to try */ }
      }
      if (ok) { dlg.close(); toast('Copied', 1500); return; }
      box.select();
      note.textContent = `The browser blocked the copy: the text is selected, press ${isMac ? '⌘C' : 'Ctrl+C'}.`;
      note.hidden = false;
    };
    dlg.addEventListener('close', () => { dlg.remove(); open = false; refocus(dest); });
    if (!empty) { box.focus(); box.setSelectionRange(0, 0); box.scrollTop = 0; }
  }

  document.addEventListener('paste', onPaste, true);

  // For a screen with its own place for the text (the Supervisor): { label, ready(), insert(text), focus(), attach? }.
  window.ImagePaste = {
    available: () => Array.isArray(state.features) && state.features.includes('image-paste'),
    choose(file, custom) {
      if (open) return;
      if (file.size > MAX_BYTES) { toast('That image is larger than 20 MB.'); return; }
      chooseDialog(file, { custom });
    },
  };
})();
