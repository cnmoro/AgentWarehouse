'use strict';
// Dictation button (bottom right of the terminals): hold, speak, release. The
// recording goes to /api/stt/transcribe and the text is typed into the tab that
// was on screen when the button was pressed, or into the Notes pad (notes.js)
// when that was open. Needs a server with faster-tinyasr
// installed (the button does not show otherwise) and a page the browser
// treats as secure (HTTPS or localhost), because that is when it allows the
// microphone.
(() => {
  const MIN_MS = 400;
  const MAX_MS = 60 * 1000;
  const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

  let btn = null;
  let rec = null; // { recorder, stream, chunks, started, tab, timer, aborted }
  let busy = false;

  const pickType = () => (window.MediaRecorder && TYPES.find((t) => MediaRecorder.isTypeSupported(t))) || '';

  function setState(s, btn) {
    btn.classList.toggle('rec', s === 'rec');
    btn.classList.toggle('busy', s === 'busy');
    const where = btn.id !== 'mic' ? 'in the message' : window.Notes && window.Notes.isOpen() ? 'in Notes' : 'in the terminal';
    btn.title = s === 'rec' ? `Listening… release to type it ${where}`
      : s === 'busy' ? 'Transcribing…'
        : `Hold to dictate, release to type it ${where}`;
    btn.setAttribute('aria-pressed', s === 'rec' ? 'true' : 'false');
  }

  function release(r) {
    clearTimeout(r.timer);
    for (const t of r.stream ? r.stream.getTracks() : []) t.stop();
  }

  // `button` is the one held; `deliver`, when given, gets the text instead of the terminal or Notes.
  async function start(button = btn, deliver = null) {
    if (busy || rec) return;
    const toNotes = !deliver && !!(window.Notes && window.Notes.isOpen());
    if (!deliver && !state.active && !toNotes) { toast('Open a terminal first.'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      toast(window.isSecureContext
        ? 'This browser cannot record audio.'
        : 'The browser only allows the microphone on HTTPS or localhost. Open this page through https:// (for example tailscale serve) or http://localhost.', 9000);
      return;
    }
    const r = { button, deliver, chunks: [], started: 0, tab: state.active, toNotes, aborted: false, stream: null, recorder: null, timer: 0 };
    rec = r;
    setState('rec', button);
    try {
      r.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      rec = null; setState('idle', button);
      toast(e && e.name === 'NotAllowedError' ? 'Microphone blocked. Allow it for this site in the browser.' : `Microphone: ${(e && e.message) || e}`, 7000);
      return;
    }
    if (r.aborted) { release(r); rec = null; setState('idle', button); return; } // let go before the microphone was ready
    const type = pickType();
    r.recorder = new MediaRecorder(r.stream, type ? { mimeType: type } : undefined);
    r.recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size) r.chunks.push(ev.data); };
    r.recorder.onstop = () => finish(r, r.recorder.mimeType || type || 'audio/webm');
    r.started = performance.now();
    r.recorder.start();
    r.timer = setTimeout(stop, MAX_MS);
  }

  function stop() {
    const r = rec;
    if (!r) return;
    if (!r.recorder) { r.aborted = true; return; }
    rec = null;
    release(r);
    if (r.recorder.state !== 'inactive') r.recorder.stop(); else finish(r, r.recorder.mimeType);
    r.short = performance.now() - r.started < MIN_MS;
  }

  async function finish(r, mime) {
    if (r.short || performance.now() - r.started < MIN_MS) { setState('idle', r.button); toast('Hold the button while you speak.', 2500); return; }
    const blob = new Blob(r.chunks, { type: mime });
    busy = true;
    setState('busy', r.button);
    try {
      const res = await fetch('/api/stt/transcribe', { method: 'POST', headers: { 'Content-Type': mime }, body: blob });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) { location.href = '/login'; return; }
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      // One line, no control characters: it is typed, never run by itself.
      const text = String(data.text || '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
      if (!text) { toast('Did not catch anything.', 2500); return; }
      if (r.deliver) { r.deliver(text); return; }
      if (r.toNotes && window.Notes) { window.Notes.insert(text); return; }
      const id = state.tabs.some((t) => t.id === r.tab) ? r.tab : state.active;
      if (!id) return;
      sendInput(id, text);
      const v = state.views.get(id);
      if (v && v.term && id === state.active) v.term.focus();
    } catch (e) {
      toast(`Dictation: ${e.message || e}`, 7000);
    } finally {
      busy = false;
      setState('idle', r.button);
    }
  }

  const ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/></svg>';

  // Hold the button (or Space or Enter on it) to speak.
  function bind(button, deliver = null) {
    button.innerHTML = ICON;
    const begin = () => start(button, deliver);
    button.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      e.preventDefault();
      try { button.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
      begin();
    });
    for (const ev of ['pointerup', 'pointercancel']) button.addEventListener(ev, stop);
    button.addEventListener('contextmenu', (e) => e.preventDefault());
    button.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); begin(); } });
    button.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') stop(); });
    button.addEventListener('blur', stop);
    if (deliver) button.title = 'Hold to dictate';
  }

  function build() {
    btn = document.createElement('button');
    btn.id = 'mic';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Hold to dictate');
    bind(btn);
    // The tooltip says where the text will go, which depends on whether Notes is open.
    btn.addEventListener('pointerenter', () => { if (!rec && !busy) setState('idle', btn); });
    $('#main').appendChild(btn);
    setState('idle', btn);
  }

  const ready = fetch('/api/stt/status').then((r) => (r.ok ? r.json() : null)).then((s) => !!(s && s.available)).catch(() => false);
  ready.then((ok) => { if (ok) build(); });
  window.Dictation = { ready, bind };
})();
