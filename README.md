# Agent Warehouse

A web app that keeps all your terminals, remote connections and desktop in one browser tab. Run several real shells (and the coding agents or tools you start in them) on one machine, name them, split the screen, browse files, open saved SSH connections, and drive the machine's graphical desktop at up to 60 fps, from a laptop or a phone. Login is by email and password, and it is meant to sit behind Tailscale.

[![Demo: signing in, switching sessions, split screen, files, SSH connections and the desktop](docs/demo.gif)](docs/demo.mp4)

<sub>The demo above (click it for the full-quality video) walks through sessions, split screen, files, SSH connections, the git changes view (diff, edit, commit and push) and the desktop. It is a clean throwaway setup, not a real machine.</sub>

## Install it with an AI agent

The simplest and recommended way to install Agent Warehouse is to ask a coding agent (Claude Code, Codex, opencode or similar) to do it for you, on the machine where it should run. Send this request:

> Install AgentWarehouse for me, instructions in INSTALL.md

If you have not cloned the repository yet, give the agent the address as well:

> Install AgentWarehouse for me from https://github.com/cnmoro/AgentWarehouse, instructions in INSTALL.md

[**INSTALL.md**](INSTALL.md) is written for the agent. It checks the machine, installs the packages (Node.js, the build tools, and the optional SSH, ffmpeg and VNC parts), clones and builds the app, creates your login with a generated password, runs it as a systemd service, can set up the desktop and HTTPS through Tailscale, checks that everything works, and ends with a short report that has the address and the password. It never exposes the app to the public internet and asks you before it changes anything it should not.

The manual steps in [Setup](#setup) below are the same work, for reading or for doing by hand.

- **Rendering:** [xterm.js](https://xtermjs.org/), the same terminal emulator VS Code uses. `clear`, colors, progress bars, and full-screen TUIs (`htop`, `vim`, `less`) all work.
- **Shells:** [node-pty](https://github.com/microsoft/node-pty) runs a real login shell for each tab.
- **Reconnects:** the server keeps a headless xterm.js copy of each screen. If you reload the page, lose the connection, or open a second device, you get the current screen and scrollback back, including terminal modes such as mouse reporting and the scroll region. Programs keep running while no browser is connected.
- **Flow control:** the browser acknowledges output as it renders it, and the server pauses the program when the browser falls behind. Ctrl+C during a flood of ordinary output (`yes`, a big `cat`) takes effect in well under a second; floods of deliberately expensive escape sequences can take a few seconds on a very large screen. A browser that stops reading for 5 seconds (a sleeping laptop, say) no longer holds the program back; it gets a fresh copy of the screen when it wakes up.

## Tour

<table>
<tr>
<td width="50%"><a href="docs/images/sessions.png"><img src="docs/images/sessions.png" alt="Sessions in the sidebar"></a><br><b>Sessions.</b> Every terminal is a named session in the sidebar, with a yellow dot when its screen changed since you last looked. They keep running when you close the page.</td>
<td width="50%"><a href="docs/images/split-screen.png"><img src="docs/images/split-screen.png" alt="Four terminals in a 2x2 grid"></a><br><b>Split screen.</b> Drag sessions onto the edges of the main area to show several at once, and drag the lines between them to resize.</td>
</tr>
<tr>
<td><a href="docs/images/files-thumbnails.png"><img src="docs/images/files-thumbnails.png" alt="File explorer with thumbnails"></a><br><b>Files.</b> An explorer for the machine's own disk with details, list and thumbnail views, previews, uploads, drag and drop, cut/copy/paste.</td>
<td><a href="docs/images/ssh.png"><img src="docs/images/ssh.png" alt="Saved SSH connections"></a><br><b>SSH connections.</b> Save hosts with a password or key (PuTTY <code>.ppk</code> works), and open each one as a new session with one click.</td>
</tr>
<tr>
<td><a href="docs/images/desktop.png"><img src="docs/images/desktop.png" alt="The Desktop panel in Fluid mode"></a><br><b>Desktop.</b> The machine's virtual desktop in the page. <b>Fluid</b> mode streams video (H.264 or VP9) for up to 60 fps with a low delay; <b>VNC</b> mode works anywhere. Mouse, keyboard, shortcuts and clipboard in both.</td>
<td><a href="docs/images/files-details.png"><img src="docs/images/files-details.png" alt="File explorer in the details view"></a><br><b>Details view.</b> Sortable columns, a filter box, keyboard navigation like a desktop file manager, and pinned places.</td>
</tr>
<tr>
<td><a href="docs/images/git-diff.png"><img src="docs/images/git-diff.png" alt="Git changes list with a commit box and a side-by-side diff"></a><br><b>Git changes.</b> In a git repository, Files lists the changed files (staged, modified, added, deleted, renamed, untracked) under <i>Pinned</i>, with a commit box and pull, push and sync buttons. A click opens the diff, side by side or inline, with syntax highlighting, like VS Code.</td>
<td><a href="docs/images/git-edit.png"><img src="docs/images/git-edit.png" alt="Editing the file on the right-hand side of the diff"></a><br><b>Edit in place.</b> <i>Edit</i> turns the right-hand side of the diff (or the preview of any text file) into an editor. Changed lines are marked as you type, Ctrl+S saves, and a file that changed on disk meanwhile is never overwritten without asking.</td>
</tr>
</table>

On a phone the sidebar becomes a drawer and a key bar adds Esc, Tab, Ctrl and the arrows:

<p>
<img src="docs/images/phone-sessions.png" alt="Sessions on a phone" width="220">
<img src="docs/images/phone-terminal.png" alt="A terminal on a phone, with the key bar" width="220">
</p>

## Setup

This is the manual version of what [INSTALL.md](INSTALL.md) has an agent do.

### What you need on the machine

| Needed for | What | Debian/Ubuntu package |
| --- | --- | --- |
| Everything | Node.js 22.9 or later, npm | `nodejs` (from NodeSource or nvm if the distro's is older) |
| Installing (node-pty is compiled) | `make`, `g++`, `python3` | `build-essential python3` |
| Login shells | `bash` (history handling is bash-specific) | `bash` |
| Default network binding | [Tailscale](https://tailscale.com/), up and logged in (or set `HOST`) | `tailscale` |
| Service mode | systemd user services, `loginctl enable-linger` | |
| **SSH connections** | OpenSSH client (`ssh`, `ssh-keygen`) | `openssh-client` |
| SSH with `.ppk` keys | `puttygen` | `putty-tools` |
| **Desktop (VNC)** | a VNC server running as the same user, such as TigerVNC's `Xvnc`, with a desktop session | `tigervnc-standalone-server tigervnc-common tigervnc-tools` plus a desktop (`xfce4`, `dbus-x11`) |
| Explorer thumbnails of videos and images, and the Desktop's **Fluid** mode | `ffmpeg` (with `x11grab` and `libx264`; `libvpx-vp9` adds the VP9 choice; `STREAM_NVENC=1` uses an NVIDIA GPU's `h264_nvenc` for H.264, but its streams make some browsers' GPU decoders add lag) | `ffmpeg` |
| **Teams** (the agents' tools: `at`, its hook and MCP server) | Python 3.8+ (standard library only) | `python3` |
| **Dictation** (microphone button) | [faster-tinyasr](https://github.com/cnmoro/faster-tinyasr) in a Python 3.9+ virtual environment named `.venv-stt` in the project folder, and `ffmpeg` | `python3-venv` |
| **Pasted images**, OCR | [faster-paddle](https://github.com/cnmoro/faster-paddle) and, for Markdown, [faster-indra](https://github.com/cnmoro/faster-indra) in a Python virtual environment named `.venv-ocr` in the project folder | `python3-venv` |
| **Pasted images**, prompt to a model | an [OpenRouter](https://openrouter.ai) API key in `.env` (`OPENROUTER_API_KEY`) | — |
| Explorer "Trash" | `gio` | `libglib2.0-bin` (usually already there) |

Only Node and the build tools are required to start; each other row switches on one feature, and the page hides or explains a feature whose tool is missing. noVNC, xterm.js, marked and DOMPurify come from npm, so they need nothing more.

```sh
sudo apt install build-essential python3 openssh-client putty-tools ffmpeg \
  tigervnc-standalone-server tigervnc-common tigervnc-tools xfce4 dbus-x11
```

**macOS** works too, without the Desktop's Fluid mode (it captures an X display): install the Xcode command line tools
and, with Homebrew, `node` and `bash` (the bash that comes with macOS is too old for the per-tab history), and start the
server with `SHELL=/opt/homebrew/bin/bash`. A launchd agent in `~/Library/LaunchAgents` takes the place of the systemd
service. There the folder and the command of each tab come from `ps` and `lsof` instead of `/proc`.

### Install

```sh
npm install
npm run set-user        # prompts for email and password (min. 12 characters); a script can pipe them in, see INSTALL.md
npm start
```

### Setting up the Desktop (VNC)

The Desktop button needs a VNC server of your own user to connect to; this app only relays to it (it does not start one). One-time setup:

```sh
vncpasswd                     # creates ~/.vnc/passwd; the app reads it and logs you in
cat > ~/.vnc/xstartup <<'EOT'
#!/bin/sh
unset SESSION_MANAGER
unset DBUS_SESSION_BUS_ADDRESS
[ -x /usr/bin/dbus-launch ] && eval `dbus-launch --sh-syntax --exit-with-session`
vncconfig -nowin &            # lets copy and paste work between the page and the desktop
exec startxfce4
EOT
chmod +x ~/.vnc/xstartup
vncserver :1 -localhost yes -geometry 1920x1080     # display :1 listens on port 5901
```

The app finds the running `Xvnc` by itself (or set `VNC_PORT`, `VNC_HOST`, `VNC_PASSWORD_FILE`). `-localhost yes` keeps the VNC port closed to the network, so the only way in is through this page and its login. Without `vncconfig` running, pasting into the desktop and copying out of it will not work. Do not probe the VNC port with scripts: TigerVNC blocks an address for a while after several connections that end before login.

With no `HOST` set, the server binds only to this machine's Tailscale IPv4 address on port 7681, e.g. `http://100.x.y.z:7681`. Other networks can't reach it. If Tailscale is not up yet, the server exits and systemd retries.

To open the page from other devices on the home network as well, add this machine's address on that network (not `0.0.0.0`) to `LISTEN_ALSO`, e.g. `LISTEN_ALSO=192.168.1.20`; the server then listens on both and accepts that address as a host name. That traffic is plain HTTP, so the password and the session cookie cross the network unencrypted: do it only on a network you trust, and give the machine a fixed address (a DHCP reservation). The address is retried every 10 s if the network is not up yet when the service starts.

Requests must use one of this machine's own names: its Tailscale IPs, its MagicDNS name, its hostname or localhost. Other host names get a 421 error, which blocks DNS-rebinding attacks from web pages. Add extra names to `ALLOWED_HOSTS` (comma-separated) if you need them.

To run it as a service, see `deploy/web-terminal.service`.

### HTTPS with `tailscale serve` (recommended)

Tailscale already encrypts the traffic. HTTPS still helps in two ways: the browser treats the page as a secure context, so copying uses the async clipboard API, and the session cookie gets the `Secure` flag.

```sh
echo -e "TRUST_PROXY=1\nPORT=7681" > .env        # binds to 127.0.0.1
tailscale serve --bg --https=443 http://127.0.0.1:7681
```

Open `https://<machine>.<tailnet>.ts.net`. HTTPS certificates must be enabled for your tailnet (admin console → DNS → HTTPS Certificates).

### HTTPS without a domain (self-signed)

If you cannot use `tailscale serve`, set `HTTPS=1` in `.env` and restart. The server then speaks HTTPS on every address it listens on, with a certificate it makes itself (`openssl` is needed once; the pair is kept in `data/tls/`, key mode 0600, and made again when the list of addresses changes or 30 days are left). Nothing else changes: same port, same login, and the session cookie becomes `Secure`.

Browsers show a warning the first time, once per device and address. Accept it ("Advanced", then "Proceed") and the page is a secure context, so dictation, the Desktop's WebCodecs and the async clipboard work. Open `https://` instead of `http://` from then on. The traffic is encrypted, but the certificate does not prove who you are talking to, so check the address when you accept it. To use your own certificate, set `HTTPS_CERT` and `HTTPS_KEY` to the two file paths instead. Do not combine it with `TRUST_PROXY=1` (`tailscale serve` already does the HTTPS).

## Using it

The sidebar lists sessions. Each session has one or more tabs, shown along the top of the terminal; each tab is its own shell.

| Action | How |
| --- | --- |
| New session | `+` in the sidebar. It opens in the current tab's folder. |
| New tab | `+` at the end of the tabs. It opens in the folder of the session's first tab. |
| Rename | Double-click a session or tab name, the ✎ button, or F2. Enter saves, Esc cancels. |
| Reorder | Drag sessions in the sidebar, or tabs along the top. |
| Folders | Drop a session on the middle of another to put both in a new folder, then type its name. Drop more sessions on the folder to add them; drop a session above or below a session outside the folder (or on the empty space at the end) to take it out. Click a folder to open or close it, double-click (or F2) to rename it, and ⇱ (or Delete) to ungroup it (its sessions stay). Folders are kept on the server, like the sessions, so every device shows the same ones; which are open is remembered per browser. |
| Separators | The button with three lines next to `+` adds a line across the list, after the session on screen (after its folder, if it is in one). It only divides the list: drag it to move it, ✕ on hover removes it. Separators show in the arranged order (not when sorted or searching) and are kept on the server. |
| Colours | Select sessions, folders and separators with Ctrl+click (⌘ on a Mac), Shift+click for a run of rows, or the **Colour** button (then a tap selects, handy on a phone). Pick a background in the palette under the list, or the crossed circle to clear it; Done or Esc ends. Sessions in a coloured folder take its colour unless they have their own, and rows of one colour one under the other make a block. Kept on the server. |
| Close | ✕ or Delete; middle-click also closes a tab. Closing a session closes all its tabs. This kills the shells and anything running in them. |
| Move between tabs | Click. From the keyboard: **Ctrl+Shift+E** jumps to the tab list, then arrow keys and Enter; Esc goes back to the terminal. |
| Copy | Select with the mouse; it is copied as you let go, and **Ctrl+C** copies it again. Both leave out the borders, markers (⏺, ⎿) and margins the agents draw. **Ctrl+Shift+C** copies exactly what the terminal shows. With nothing selected, Ctrl+C sends an interrupt as usual. While text is selected the terminal holds new output (a pill says so), so an agent redrawing does not move the selection; it is drawn when the selection ends, when you type, or after 10 seconds. |
| Select mode | **Ctrl+Shift+S**: dragging selects text even in programs that take the mouse (claude, codex, vim, tmux), as holding Shift does. A badge shows while it is on; Ctrl+Shift+S again, or a click on the badge, leaves it. |
| Reader | **Ctrl+Shift+X**, or the button left of the notes button: see below. |
| Paste | **Ctrl+V** or **Ctrl+Shift+V**. Bracketed paste is used when the program supports it. |
| Font size | **Ctrl +**, **Ctrl −**, **Ctrl 0**, or A−/A+ in the sidebar footer |
| Fast scroll | Hold **Caps Lock** while turning the mouse wheel: it moves 5 times as far, in the scrollback, in programs that take the wheel (claude, less, vim) and in the full history. Pressing Caps Lock still toggles it, as always. Another key can be set per browser with `localStorage.setItem('wt.fastScrollKey', 'AltRight')` (a [key code](https://developer.mozilla.org/en-US/docs/Web/API/UI_Events/Keyboard_event_code_values)). |
| Full history | **Ctrl+Shift+H**, the ⏱ button on a tab, or the button that appears at the top of the scrollback |
| Theme | The half-circle button in the sidebar footer (or in the collapsed strip): see below. |
| Hide sidebar | « in the sidebar header. It collapses to a narrow strip; ☰ brings it back. |

On a Mac, use Cmd instead of Ctrl for copy, paste, font size and Ctrl+Shift+E. Ctrl then always goes to the terminal.

Shortcuts match on the physical key, so they work with any keyboard layout. Because Ctrl+V pastes, programs never receive a literal Ctrl+V. In vim, use Ctrl+Q for visual-block mode.

The browser keeps some keys for itself, and they never reach the shell: Ctrl+T, Ctrl+N, Ctrl+Tab, Ctrl+PgUp/PgDn and Ctrl+Shift+T/N/W. Ctrl+W would close the page; you get a confirmation first, but it still does not delete a word. Use Alt+Backspace instead.

On a phone, press and hold on the terminal to select the word under your finger (it works inside `claude`, `opencode`, vim too); keep dragging to extend, or lift and pull the two handles at the ends of the selection; a small bar offers **Copy**, **Lines**, **→ Notes** (puts it in the Notes pad) or ✕. Holding the finger (or a handle) near the top or bottom edge scrolls, so a selection can run past one screen. **Lines** makes the selection whole lines; then a tap on another line, even after scrolling, takes the selection to it. For anything longer, the reader is easier. The Ctrl key on the key bar applies to the next key you type and then releases by itself (also after 8 seconds, or when you switch tabs). On a phone, a row of keys under the terminal gives Esc, Tab, Ctrl (tap it, then a letter), arrows, and a few symbols that are awkward on phone keyboards. Swipe up and down to scroll: through the history, or, in full-screen programs (claude, opencode, vim, less), as the mouse wheel; a quick flick keeps going for a moment. The sidebar opens at 320 px wide here and its edge can be dragged.

The browser asks before you leave the page, so a stray Ctrl+W (delete word in bash) doesn't close it. The shells keep running either way.

A yellow dot on a tab means the text on its screen changed since you last looked; on a session, that one of its tabs did. Output that leaves the screen as it was (a program redrawing itself, a status message that disappears again) does not count. A grey dot means the shell exited. Press Enter in that tab to start a new one.

When two browsers show the same terminal, the one you used last sets its size, and the other follows it.

The magnifier in the sidebar (or Ctrl+Shift+K) finds a session by name: type some of its letters in order ("wf" finds "web-frontend"); Enter opens the best match, Esc closes the search. Hidden sessions are searched too.

The button next to the search box sorts the sidebar: as arranged (the default, the only order where dragging moves sessions), most or least recently changed, or by name (A to Z or Z to A, numbers in numeric order). The order is remembered per browser and stays while the search box is closed (a dot on the Find button says the list is sorted). "Changed" means the session's screen changed, whether from output or from typing; the server keeps the time in `tabs.json`, so the order is the same on every device and survives a restart (the prompts the shells print while they start count only after someone types). Hover over a session to see when it last changed.

### Themes

The half-circle button at the bottom of the sidebar opens the theme picker: 50 themes, dark and light (Warehouse, Dracula, Darcula, Solarized, Nord, Gruvbox, One, Monokai, Tokyo Night, Catppuccin, Rosé Pine, GitHub and more), and a custom one. ‹ and › step through them, the arrow keys preview, Enter keeps the choice and Esc puts the previous one back. A theme colours everything: the app, Teams, the file explorer and its editor, window mode and the terminals.

**Custom** starts from the theme in use and lets you change every colour of the interface and of the terminal; Copy and Paste move a custom theme between instances. With **Keep text readable** on, a colour that would disappear against its background (pale yellow on white, for example) is made lighter or darker just enough, and marked "adjusted". In the terminals, text always keeps a contrast of at least 4.5:1 (half that for dim text).

Programs differ in how they choose colours, so three things work together:

- Programs that use the 16 terminal colours follow the theme's palette.
- The server tells programs that ask (Claude Code, Codex, opencode, vim) whether the background is dark or light, and `COLORFGBG` is set in new shells, so they pick a matching look.
- With **Adapt the colours programs paint** on, the colours a program paints for the other kind of background are turned over: dark boxes and diff backgrounds become pale on a light theme. A program that already draws for a light background is left alone. Turn it off to see exactly what programs send.

The choice is kept in the browser and in `~/.agent-warehouse/theme-<port>.json` on the server, so other browsers of the same instance follow it.

### SSH connections

The SSH button in the sidebar opens a list of saved connections (name, host,
port, user, and a password and/or a key file): create, edit, delete, and
**Connect** opens a new session that is already logged in, with ssh started from
this machine. Drop a `.pem`, `.ppk` (PuTTY keys are converted to OpenSSH format
with `puttygen`, from the `putty-tools` package: `sudo apt install putty-tools openssh-client`) or OpenSSH key on the form;
Windows line endings and a missing final newline are fixed, public keys are
refused, and a passphrase can be saved too. Everything is stored on the server
in `DATA_DIR`: `ssh.json` (passwords and passphrases encrypted with the random
key in `ssh.key`, so the file alone reveals nothing), `ssh-keys/` (mode 0600).
Secrets are never sent back to the page; ssh gets them through `SSH_ASKPASS`
(`bin/wt-askpass`), once, and anything else it asks (a second try, a
verification code) is asked in the terminal. New hosts are trusted on first use
(`accept-new`); a changed host key is refused. Every terminal also has the
`wt-ssh <id>` command on its PATH, which is what the session runs: after a server
restart, Enter runs it again. Whoever signs in to this page can use the saved
connections, and whoever can read the data folder as this user can read the
secrets.

### Split screen

The area under the tab strip can be split into as many panes as you like. Drag a
tab, a session from the sidebar, a pane's title bar, or the Files / Desktop
button over it: the half of the pane under the pointer, nearest the edge you
approach, takes it; the middle of a pane swaps the two. Dropped at the very edge
of the whole area, it takes that entire side: a column of the full height, or a
row of the full width, beside all the other panes. So you can have two
sessions side by side, a terminal and the explorer, or a grid of terminals. A
terminal is never narrower than 20 columns, so a very small pane cuts it off.
Clicking or typing in a pane gives it the keyboard (and the tab strip shows its
session); choosing a session or tab replaces what that pane shows. Drag the lines
between panes to resize (double-click: halves); the ✕ on a pane's title bar closes
the pane (the terminal keeps running). Not offered on phones.

**Several windows.** Each browser window or tab keeps its own panes and the
terminal in use, and gets them back on reload: one window can show three sessions
side by side and another window three other sessions. A new window starts with the
panes of the window used last. If two windows show the same terminal, it takes the
size of the window you last used; going back to the other window fits it to that window
again.

**Saved layouts.** Once the screen is split, a **Layouts** section appears in the
sidebar above the sessions. **+ Save** keeps the panes on screen under a name:
which terminals, Files (with its folder) or the Desktop, and how the area is split
and sized. A click on a saved layout puts those panes back, opening Files or the
Desktop if it is part of it; the one on screen is highlighted. On hover: ⤓ replaces
it with the panes on screen, ✎ renames it (or double-click), ✕ deletes it (the
terminals stay open). The list is kept on the server (`DATA_DIR/layouts.json`), so
every browser signed in sees the same layouts. If a terminal of a layout was closed
since, another tab of the same session takes its place; a session that is gone is
left out.

### Window mode

The **Windows** button in the sidebar (or **Alt+Shift+D**) turns the main area
into a desktop: each session, and Files, the Desktop, Teams and SSH, opens in a
floating window. The sidebar works as before. Closing a window only takes it off
the screen; the terminal keeps running and a click on its session brings it back.
Not offered on phones.

- **Windows** overlap, move by their title bar and resize from any edge or corner.
- **Snapping** works as in Windows 11: drag to the left or right edge for a half,
  to a corner for a quarter, to the top to maximise. Near the top a row of layouts
  appears (halves, thirds, 2/3 + 1/3, 2×2, 3×2 and others); drop on one of its
  zones. The same layouts show when the pointer rests on the maximise button.
  After snapping, the free area offers the other windows, and dragging the line
  between two snapped windows resizes both.
- **Several Files windows:** the + in a Files window's title bar opens another
  (also dragging the Files button onto the desktop, Shift, Ctrl or middle click
  on it, "Open in a new window"
  on a folder, or a right click on the background). Drag files from one to
  another to move them (Ctrl, or Option on a Mac, copies); copy and paste work
  across them. Each keeps its own folder, also after a reload.
- **The desktop has no edges.** Drag with the **middle button** from anywhere
  (over a terminal too), drag the background, or hold **Caps Lock** and drag, to
  move the view; Ctrl+wheel or
  pinching zooms out to 10% (also Alt+Shift+- and =, Alt+Shift+0 for 100%,
  Alt+Shift+9 to show everything). What is out of view is not rendered.
  Below 60% zoom, and past twelve terminals at once, windows show a picture of
  their screen, refreshed as they print, so dragging stays smooth. A window
  chosen in the sidebar or the taskbar is brought into view.
- **Snapping and the view:** at 100% windows snap to the view as in Windows 11 and
  stay in that place on the desktop, so each place you arrange is a screen you can
  go back to. Zoomed out there is no edge snapping; a window being moved or resized
  aligns with its neighbours instead, and double-clicking one goes to it at 100%.
- **Texts:** double-click the background (or the T button, or Alt+Shift+T) to
  write a name over a block of windows. A text keeps a readable size when seen
  from far, has four sizes and six colours, and the zoom menu in the taskbar
  lists them to jump to a block.
- **Drawing:** the pencil button in the taskbar, **Alt+Shift+P** or a right
  click on the background opens a toolbar to draw on the desktop with a
  hand-drawn look: pencil (P), line (L), arrow (A), rectangle (R), rounded
  rectangle (Shift+R), ellipse (O), diamond (D), text (T) and eraser (E), with
  six theme colours or any other, three widths, and hatched or solid fill.
  Shift keeps squares, circles and 15° angles; Alt draws from the middle. The
  select tool (V) moves, resizes and recolours; Ctrl+Z, Ctrl+Shift+Z, Ctrl+A,
  Ctrl+D, Delete and the arrow keys work as usual, [ and ] send behind or over
  the windows, Space or the middle button move the view, and Esc finishes.
  Drawings lie under the windows, except those drawn across one. Outside
  drawing they cannot be moved by accident; double-click one to edit it.
- **Moving a block:** Shift+drag on the background draws a box; drag one of the
  picked windows or texts and they all move, snapped ones staying snapped, along
  with the drawings wholly inside the box.
  Caps Lock still toggles capitals in the system, as the page cannot stop it; a
  CAPS mark in the taskbar shows when it is on.
- **Keys:** Alt+Shift+arrows snaps, maximises, restores and minimises the window
  in front, like Win+arrows. Double-click on a title bar maximises; Esc cancels a
  drag.
- **Roll up** (the button next to minimise, or the wheel on the title bar) leaves
  only the title bar.
- **Taskbar:** one entry per window, with a preview on hover; click to minimise or
  bring back, middle click to close, right click for more. Its left button tiles
  or cascades the windows, and the thin strip at the right end shows the desktop.
  Dictation, Notes and the reader sit at its right.
- **Icons** say what runs in each terminal (Claude Code, Codex, OpenCode, Vim,
  SSH, Python, Node and others).
- A session with several tabs has them in the window's title bar; drag one down to
  give it a window of its own.
- The **usage panel** becomes a widget on the desktop, under the windows; the
  gauge button in the taskbar keeps it above them.
- A **saved layout** opens as snapped windows, with the other windows minimised.

Each browser window keeps its own desktop (windows, texts, drawings, view) and
gets it back on reload. The one last changed is also saved on the server, in
`~/.agent-warehouse/desktop-<port>.json` of the account running it, so another
browser or address opens with it. Earlier arrangements are kept beside it:
**Earlier layouts…** (the arrange button, or a right click on the background)
brings one back. Leaving window mode returns to the split panes as they were.

### Files

The folder button at the top of the sidebar (**Ctrl+Shift+F**, Cmd+Shift+F on a Mac) opens a file browser over the terminal, starting in your home folder.

- **Navigate:** double-click folders, click the path bar to type a path (`~` works), Backspace or Alt+↑ for the parent folder, Alt+←/→ for back and forward. Type a few letters to jump to a name; the filter box narrows the list. Drag the bars between Places, the list and the preview to resize them (double-click a bar to reset; the widths are remembered).
- **Views:** the four buttons at the right of the toolbar (or Ctrl+Shift+1 to 4, or the right-click menu) switch between **Details**, **List** (names flowing down in columns), **Small icons** and **Large icons**. The icon views show real thumbnails of images and videos (made by ffmpeg, cached in `data/thumbs/`). The view is remembered.
- **Columns (Details):** Name, Size, Modified, Created, Type, Extension, Permissions and Owner. Click a heading to sort by it (again to reverse; folders always stay first); right-click the heading row to choose the columns; drag a divider to resize a column, double-click it to fit the widest entry. When the list is narrow (a wide preview next to it, a phone) the columns that do not fit are left out; otherwise the table scrolls sideways. Created shows a dash where the file system keeps no creation date.
- **Select like in Windows Explorer:** click; Shift+click for a range; Ctrl+click to add or remove one (Cmd on a Mac); Ctrl+A for everything; press on empty space and drag a rectangle to select what it touches (hold Ctrl or Shift to add to the selection; the list scrolls when you drag past its edge).
- **Cut, copy, paste, move:** Ctrl+C / Ctrl+X / Ctrl+V work on files and folders inside the browser (cut files are shown dimmed; Ctrl+Shift+C copies their paths as text). Drag files onto a folder, a path segment or a pin to move them; hold Ctrl (Option on a Mac) to copy. If a name already exists you choose Replace, Keep both or Skip. F2 renames, Delete moves to the Trash, Alt+Enter shows properties.
- **Right-click** a file, a folder, several files or the empty space for the menu: open, play, cut, copy, paste, **Move up** (one folder up), **Move to…** and **Copy to…** (type a folder: absolute, `~/x`, or relative like `../x`), rename, download (folders as .zip), pin, open in terminal, new folder or file, select all or invert, properties, and more.
- **Places and pins:** Home, the folder of the terminal on screen, and the whole computer. Pin any folder or file with ☆ or the right-click menu; pins are saved on the server, per user.
- **Preview:** click a file. Text shows with line numbers (the first 1 MB), images are shown (click to switch between fit and actual size), **PDFs open in the browser's own viewer** (pages, zoom, search, print), **HTML pages are rendered** with their own stylesheets, images and fonts, but static: scripts, forms and links do not run, and an HTML or SVG file can be switched to its source with **View source**; SVG is shown as an image, and audio and video **play right in the preview** (seek, pause, full screen; Space pauses; moving with the arrow keys shows the next file without starting it). Formats the browser cannot play offer a download. Binary files offer a download. The list gives up its Modified and Size columns before it gets too narrow to read names.
- **Upload:** drop files or whole folders on the list (they go into the folder shown) or on a folder row, a pin or a path segment (they go there). The ⇪ buttons pick files or a folder. If something already exists you choose: replace, keep both, or skip.

Everything runs as the server's user, so the file browser can reach exactly what that user's shell can.

Markdown files (`.md`) are drawn in the preview (headings, lists, tables, code, pictures next to the file); untick *Render* to read the raw text. The HTML is sanitized (marked + DOMPurify), so scripts in a file never run.

#### Editing files

Click **✎ Edit** in the preview of a text file (`.txt`, `.md`, `.json`, code, config files...) to change it in place. The editor is a plain text box with syntax colors behind it: Tab and Shift+Tab indent, Enter keeps the indentation, Ctrl+Z undoes, **Ctrl+S** (or the Save button) writes the file. Leaving with unsaved changes asks first.

It is careful with files, so it only opens what it can save back without changing anything you did not touch:

- **Size:** files up to 1 MB. A bigger file (a CSV with millions of lines, a log) is still previewed (the first 1 MB), but Edit is disabled and says why. Above ~150 KB the colors and the change marks are switched off so typing stays quick.
- **Encoding and line endings:** the file must be valid UTF-8 with one kind of line ending. CRLF files stay CRLF and a UTF-8 byte order mark is kept. Binary, Latin-1 or mixed-ending files are shown read only.
- **Safe saving:** the file is written to a temporary file next to it and renamed over it, with its permissions kept. If the file changed on disk after you opened it, you are asked before your version replaces it.

#### Git changes

When the folder on screen is inside a git repository, a **Changes** section appears under *Pinned* in the left column, like VS Code's Source Control view. It shows the branch (with how far ahead or behind its upstream it is) and the changed files in three groups: **Conflicts**, **Staged** and **Changes** (modified, added, deleted, renamed and untracked files, each with a colored letter). A file that is staged and then edited again is in both groups. The list follows the repository as you work (it refreshes every few seconds while the panel is open).

Click a file to see its diff over the file list, with the same layout as VS Code:

- **Side by side** (old on the left, new on the right) or **Inline**; **Fold** hides the unchanged lines far from a change (click a fold to open it); **Wrap** wraps long lines.
- **Syntax highlighting** for JavaScript/TypeScript, JSON, HTML/XML, CSS/SCSS, Markdown, Python, shell, YAML, TOML/INI, SQL, Go, Rust, Java, Kotlin, C/C++/C#, PHP, Ruby, Swift, Dockerfile and many more ([highlight.js](https://highlightjs.org/), loaded the first time you open a diff).
- **↑ ↓** (F7 / Shift+F7) jump between the changes of the file, **‹ ›** (Alt+↑ / Alt+↓) go to the previous or next changed file, Esc goes back to the files. If the file changes on disk while its diff is open, the diff updates.
- **✎ Edit** (for the working-tree side) turns the right-hand side into the editor described above, next to the old version: the lines you changed are marked as you type, and Ctrl+S saves and returns to the diff.
- Binary files and files over 1.5 MB are listed but not shown.

The same section has the **git actions** of VS Code's Source Control view:

- **Stage and unstage** a file (hover it and use **＋** or **−**), or a whole group; **↶** discards a file's changes (a confirmation lists what is lost; an untracked file is deleted).
- **Commit** with a message in the box (Ctrl+Enter). With nothing staged the button reads *Commit All* and offers to stage everything. The **▾** next to it has *Commit All*, *Commit (Amend)*, *Commit & Push* and *Commit & Sync*.
- **↓ Pull**, **↑ Push** (the first push of a branch sets its upstream, `push -u`), **⟳ Sync** (pull, then push), and in **⋯**: *Pull (Rebase)*, *Push (Force, with lease)*, *Fetch*, *Stash*, *Stash (include untracked)*, *Pop stash* and *Undo last commit* (a soft reset: the changes stay staged).
- The branch name is a button: **switch branch** (local ones, and remote ones that become local), or **create a branch** and switch to it.
- Every action shows what git answered; a failure opens a dialog with git's own message.

Network actions never wait for a password: git runs without a terminal, so push, pull and fetch need credentials that work on their own (an SSH key without a passphrase, or one loaded in an agent the server can reach, or a stored HTTPS credential). When they do not, the dialog shows git's error. Hooks (`pre-commit` and the rest) run as they do on the command line.

It needs `git` on the machine; without it the section is not shown. On a narrow screen (a phone) the left column is hidden, and so is this view.

### Desktop

A monitor button in the sidebar opens the desktop of this machine's VNC server in the page. There are two ways to show it; the first box of the Desktop panel's header switches between them (the choice is remembered):

- **Fluid (video)**, the default when the server can do it: `ffmpeg` captures the VNC server's screen (`x11grab`), encodes it as video (**H.264**, the default and the one with the lowest delay, or VP9; H.264 uses `libx264`), and the page decodes it. Over **HTTPS** (or on localhost) it uses WebCodecs, which draws each frame as soon as it arrives and has the lowest delay; over plain HTTP it falls back to a `<video>` element with Media Source Extensions, which buffers a few frames more. To get HTTPS on a tailnet: `tailscale serve --https=8443 http://127.0.0.1:<port>` and open `https://<machine>.<tailnet>.ts.net:8443`. It reaches the full 60 fps (the boxes next to the mode set the codec, 30/45/60 fps and the bit rate; the status line shows the frame rate that is really being drawn). A stream needs about 4–12 Mbit/s and, with the GPU, roughly a tenth of a CPU core. The video starts only while the panel is open and the page is visible, and is captured again by itself whenever the desktop changes size. It only works for this machine's own desktop (not for another server typed into the boxes).
- **VNC**, the classic mode (noVNC): works with any VNC server. The *Quality* box trades sharpness for bandwidth (fast, balanced, high, best: JPEG quality 4/6/8/9 at the lowest compression levels, which keep the server's CPU use down). Here the frame rate is whatever the VNC server and the browser's decoder can manage: about 60 updates a second for a window-sized animation, less for a full 4K screen.

In both modes the keyboard and the mouse (buttons, wheel, every key and shortcut), the clipboard and the desktop's size go through the VNC connection, so Fluid mode has the same input as VNC mode. In full screen the browser is asked to pass keys it normally keeps (Esc, Alt+Tab, Ctrl+W...) to the desktop (Chrome and Edge, over HTTPS or localhost).

The Fluid mode changes nothing on the VNC server. Its settings are read from the environment: `VNC_DISPLAY` (the X display to capture, e.g. `:1`; by default the one of the Xvnc on the VNC port).

#### VNC server and noVNC

If this machine runs a VNC server (found automatically: the user's own `Xvnc`, or `VNC_PORT`; `VNC_HOST` and `VNC_PASSWORD_FILE` are the other settings), the monitor button appears. noVNC runs in the page. The server relays the browser's WebSocket (`/vnc`, signed-in sessions only, three at a time) to the VNC port, and does the VNC password step itself from `~/.vnc/passwd`, so there is nothing more to type; if that file cannot be read, noVNC asks for the VNC password instead.

- **Which server:** the two boxes at the top (host and port) pick the VNC server; empty means this machine's own. Type any address (`192.168.1.20` and `5900`, or a name; a port below 100 is a display number, so `1` means 5901) and press Connect. Another server asks for its VNC password in the page; this machine's own is logged in for you. Connecting to this machine by its network address works too, and arrives from a different address than `127.0.0.1`, which gets around a block at the VNC server. The choice is remembered. If the VNC server cannot be reached or refuses the login, the page says why.
- **Resize desktop with window:** while the switch is on, the desktop's resolution follows the size of the panel (resize the window, drag the sidebar). It is off by default, because it changes the real desktop for everyone looking at it.
- **Size:** the menu sets the desktop to a standard resolution (1024×768 up to 3840×2160, or a custom one) and turns the switch off; the desktop is then shown scaled to fit (**Scale to fit**) or at its own size with scrollbars. The last choice is remembered.
- **Ctrl+Alt+Del**, **Paste** (sends your clipboard's text to the desktop's clipboard; what the desktop copies arrives on yours), full screen, and Reconnect. Closing the panel disconnects.
- **On a phone or tablet**, two round buttons sit at the bottom right. The keyboard one brings up the on-screen keyboard and types into the desktop. The one above it switches between two ways of using the desktop with a finger (remembered):
  - **Touchpad** (the default): the screen works like a laptop's touchpad. Drag to move the pointer, tap to click, tap with two fingers for a right click and with three for a middle click, tap and then drag (or hold, then drag) to drag, and slide two fingers to scroll.
  - **Direct touch:** the pointer goes where the finger is. Tap to click there, drag to drag, hold for a right click, two fingers to scroll.

  In both, **pinch to zoom** into the desktop (up to 6×; only this view changes, not the desktop). Zoomed in, the view follows the pointer in touchpad mode, and moves with two fingers in direct touch. A label at the top left shows the zoom; tap it to see the whole desktop again.

Resizing needs a VNC server that supports it (TigerVNC's `Xvnc` does).

### Dictation

A round microphone button sits at the bottom right of the terminals. **Hold it, speak, let go**: the recording is transcribed on the server and the text is typed into the tab that was on screen (it is not sent with Enter, so you can read and fix it first). While the [Notes](#notes) pad is open (not rolled up), the text goes into the pad instead, at its cursor. Recognition is [faster-tinyasr](https://github.com/cnmoro/faster-tinyasr), on the CPU; nothing leaves the machine. The language is Portuguese (`pt-BR`); set `STT_LOCALE=en-US` in `.env` for English, the only other one it has. The button shows only when the server has the engine:

```sh
python3 -m venv .venv-stt && .venv-stt/bin/pip install faster-tinyasr   # the models come inside; needs ffmpeg
```

(`STT_PYTHON` points at another interpreter that has faster-tinyasr.) The engine starts on first use and stops after five idle minutes. Browsers only allow the microphone on **HTTPS** or on `localhost`, so over plain `http://` on the Tailscale or home-network address the button explains that instead of recording; see [HTTPS with `tailscale serve`](#https-with-tailscale-serve-recommended). On a phone, holding the button also works by touch.

### Pasted images

Press **Ctrl+V** (⌘V on a Mac) in a terminal with an image on the clipboard, a screenshot for instance, and a dialog shows the image with three choices:

- **Extract the text (OCR)**: the server reads the text with [faster-paddle](https://github.com/cnmoro/faster-paddle) (model `small`, on this machine's CPU; nothing leaves the machine). With **As Markdown** checked, [faster-indra](https://github.com/cnmoro/faster-indra) reads it instead and keeps headings, lists and tables. It is less accurate than the plain mode on commands and code (`~` read as `-`, a lost `_`).
- **Ask a multimodal model**: the image and a prompt go to a model on [OpenRouter](https://openrouter.ai) (`openai/gpt-6-luna` unless `IMAGE_MODEL` names another). The prompt starts as *Converter para markdown preservando a estrutura* (`IMAGE_PROMPT` changes it), and you can type another one. Ctrl+Enter runs it.
- **Save it as a file on the server**: the image is written to `/tmp/aw-images-<uid>/` (a folder only the server's user can open; files older than 7 days are removed) and you get its path, to paste to a coding agent, which reads the image from there.

The text (or the path) comes back in a second dialog, where you can edit it, turn **Word wrap** off to see long lines as they are (on by default; the choice is remembered, and what you copy keeps its own lines either way), **Copy** it, or **Paste into terminal** (the terminal you pasted in, as one bracketed paste; nothing is run). In the [Notes](#notes) pad the button is **Insert in Notes**. The dialog remembers the last choice. When the clipboard has text too (cells copied from a spreadsheet, for instance), the text is pasted as before. Other text fields of the page keep the browser's own paste.

Set up OCR with a virtual environment in the project folder (about 85 MB, the models included):

```sh
python3 -m venv .venv-ocr && .venv-ocr/bin/pip install faster-paddle faster-indra
```

(`OCR_PYTHON` points at another interpreter that has faster-paddle; `OCR_MODEL` is `tiny`, `small` or `medium`.) The engine starts on the first image and stops after five idle minutes. For the model, put the key in `.env` (git-ignored; keep it mode 600) and restart the server:

```sh
OPENROUTER_API_KEY=sk-or-...
```

The key stays on the server: the page only learns whether there is one. Images are at most 20 MB (on a machine where `/tmp` is in memory, saved images take memory until they are removed). At most two requests to the model run at once, 20 a minute per login, and an answer is at most 8,192 tokens; at most three images wait for OCR. Control characters (escape sequences, for instance) are removed from the text before it is shown, so an answer cannot run anything when it is pasted. A choice that the server cannot do is shown greyed out, with the reason.

### Session summaries

With many sessions, their names say little. Right-click one in the sidebar and choose **View summary**: a paragraph in English on what it is about, what happened last and whether it waits for something. The [MCP server](#supervisor-agent-mcp) gives the same paragraph to an agent in its `overview`.

It is off until you turn it on in that window, because it sends text out of the machine, and it needs `OPENROUTER_API_KEY` (see [Pasted images](#pasted-images)). For each session the server takes the latest messages of its agent (Claude Code, Codex, OpenCode or Antigravity), or else the last lines of its screen, censors personal data and secrets on this machine with [tinyzpii](https://github.com/cnmoro/tinyzpii) (organisations, places, dates and ages are kept), and asks a free model of OpenRouter. While the free ones refuse for their rate limit (the account's, or a busy provider), `deepseek/deepseek-v4.1-flash-1214` takes over, with reasoning off, charged to the key's credits (well under US$ 0.001 a summary); `SUMMARY_PAID_MODEL` names another, and `0` leaves it out. The censor is not perfect, and providers of free models may keep what they receive. Tick **Never send this session** to leave one out.

A session is read again only when its screen changed and summarised again only when what was read differs, at most every 15 minutes (45 while it never stops changing) unless you press **Update now**. Without a paid model, it waits at the free models' limit and tries later. The censor is installed into `<data dir>/summaries/venv` (about 100 MB, needs `python3` with `venv`) the first time. `SUMMARY_MODEL` names a free model to try first, and `SUMMARIES=0` removes the feature.

### Usage panel

When Claude Code, Codex, OpenCode or Antigravity is signed in for the user the server runs as, a small see-through panel floats
over the terminals with the limits of each plan: the 5-hour and weekly limits of Claude (and the weekly limit of a
single model, when the plan has one), the windows of the ChatGPT plan Codex uses, and the 5-hour, weekly and monthly
meters of OpenCode Go, and the 5-hour and weekly limits of Antigravity for each family of models (Gemini; Claude and
GPT). Each line shows how much is used and when it resets. The server asks every minute while a page is open (every
five for Antigravity, which is asked by running `agy usage`) and pushes the figures to every page, so it keeps itself
up to date.

Above the plans, the panel shows the machine the server runs on, sampled every 2 seconds while a page is open:

- CPU use and load, with a graph of the last two minutes, and **Disk wait**, the time the CPUs sat idle waiting on
  disks (when it is high, everything is slow, typing in the terminals included), with how many processes wait;
- memory in use (file cache not counted), swap, and the GPU's use, memory and temperature when `nvidia-smi` exists;
- each mounted disk's space, and its reads, writes and how busy it is whenever it is working;
- the traffic of each network card and VPN (not Docker's bridges), with a graph;
- the processes using the most CPU (as a share of one core, like `top`) and the one using the most memory.

Hover a line for the details. Click a section's title to fold it.

Drag it by its title to move it; – shrinks it to a pill with CPU, memory and each tool's highest use, and a click on
the pill opens it again. Where it sits, what is folded and whether it is shrunk are remembered per browser.

The figures come from the same places the tools' own usage screens read, with the sign-in each tool keeps in the
home folder (`~/.claude/.credentials.json`, `~/.codex/auth.json`, OpenCode's sign-in in
`~/.local/share/opencode/opencode.db` or a Go API key in its `auth.json`). Nothing is renewed or written: when a
sign-in has expired the panel says so, and it comes back the next time that tool runs. Antigravity is the exception:
`agy` itself answers, and renews its own sign-in when it needs to.

### Reader

The button with the lines, left of the notes button (or **Ctrl+Shift+X**), shows the terminal with the keyboard as
plain page text over the panes, so the browser's own selection works on it: handles, the magnifier and scrolling
while selecting on a phone; double and triple click and Shift+click on a desktop.

- **Screen** is a snapshot of what the terminal holds (its loaded history, or the current screen of a full-screen
  program). Lines the terminal wrapped are joined, so the text reflows to the width of the page. The agent drawing
  meanwhile does not move it; ⟳ takes a new one. **Clean** (on by default) leaves out the agents' borders, markers
  and margins. **Copy all**, A− and A+ for the text size; older lines are in the full history (Ctrl+Shift+H).
- **Agent** appears when Claude Code, Codex, OpenCode or Antigravity (`agy`) runs in the terminal: its messages, read
  from the files the agent keeps (Claude's and Antigravity's transcripts, Codex's session files, OpenCode's database),
  so each answer comes whole, without
  the terminal's wrapping or borders, however long it is. Each message has **Copy** and **→ Notes**; **Copy last
  answer** is at the top. It opens on this tab when an agent is running, with the latest 100 messages;
  **Load older messages** at the top goes further back, a page at a time, to the start of the conversation. Text can
  be selected across messages. New messages come in by themselves while it is open.

Esc or ✕ closes it.

### Notes

The button with the page icon, next to the microphone, opens a small notepad over the terminals for writing a long prompt before sending it. It is a plain text box (no Markdown): select with the mouse or Shift+arrows, copy, paste, undo, and Enter or Shift+Enter for a new line. The title bar names the terminal it sends to, which is the one that has the keyboard; in a split screen, click a pane to change it.

- **Send** (or Ctrl+Enter, ⌘ Enter on a Mac) sends all of the text to that terminal and presses Enter. When the program there has asked for bracketed paste (bash, zsh, Claude Code, Codex and most editors do), the text goes as a single paste, so its line breaks stay line breaks and the whole thing is submitted as one prompt; otherwise each line break acts as Enter. Control characters are left out. The pad is then cleared; Ctrl+Z in it brings the text back.
- **Roll up** folds the pad down to its title and buttons (Esc does the same and returns to the terminal); **Expand** opens it again. ✕ or the button closes it, and a dot on the button shows that text is waiting.
- The text is yours on every device: it is kept on the server (`DATA_DIR/notes.json`, one per login) and shows up in your other open pages as you type, so it survives a reload, a server restart, and moving from the laptop to the phone. Each browser also keeps a copy, so edits made while the connection is down are sent when it is back (the last change to reach the server wins). Text written in a browser before this existed is added to the shared text the first time that browser connects, never dropped.
- Drag the top-left corner to resize it (double-click to reset). The size and whether the pad is open or rolled up belong to each browser. The pad hides while Files, the Desktop or SSH fill the page, and comes back when they close.

### Teams

Rooms where the coding agents in your sessions talk to each other and to you: a chat with @mentions, replies, tasks and subagents. An agent mentioned by name, answered, or in a room you write to is woken up in its own session by a hook, reads the message and answers in the room, without you copying text between terminals.

**Adding a session to the team.** Hover a session and click its team button (the people icon). The dialog shows the program running in it (Claude Code, Codex, OpenCode) and its project folder, and asks for:

- the agent's name (how the others call it, `@name`), filled in from the folder;
- a description, optional;
- its rooms: tick the ones it joins (everyone is in the general room), or click **＋ New room** to make one right there;
- whether to tell the agent: the dialog types a prompt into the session saying who it is, its rooms and the commands to talk to the team.

On **Join the team** the server creates the new rooms, registers the agent with the session's folder, installs the hook in the project (`.claude/settings.local.json`, kept out of git through `.git/info/exclude`, other settings left alone) and sends the prompt. For Claude Code it first opens and closes `/hooks`, so the new hook loads without restarting the session. A session that is on the team shows `@name` after its own name; click it, or the team button, to change its rooms or take it off the team (its messages stay). Nothing is typed when no agent is running in the session.

**The Teams panel** (the **Teams** button; it can be docked beside the terminals like Files) has the rooms and the agents on the left, and three views:

- **Chat**: the room's messages in Markdown, newest at the bottom (scroll up for older ones). Enter sends, Shift+Enter adds a line, `@` offers the agents (and `@all`, which wakes the whole room). Hover a message to **Reply** or make a **Task** from it. A click on an agent's name opens its session. **＋ Member** adds an agent to the room and says how it is woken: when mentioned, answered or written to by you (the default), by every message, or only by its name.
- **Tasks**: the room's tasks or every room's, by status, with their assignee; changes are announced in the room.
- **Subagents**: a new session running Claude Code in a folder with a task, which joins the team under its own name and shows in the sidebar like any other session. Agents can ask for one (`at spawn`); you approve or reject it here. It is off until `spawn_roots` (below) lists the folders allowed. `bypassPermissions` and `dontAsk` are never accepted, and a shell alias of `claude` does not apply.

The filter box narrows the lists; Enter in it searches every message. The Teams button shows how many mentions of you are unread and, in yellow, subagent requests waiting. While the panel is closed the page gets only those counts (once things settle), not every message.

**The agents' side.** Agents use the `at` command in `teams/bin` (Python, standard library only), always with `--as <name>`: `at inbox`, `at read <room>`, `at say --room <room> "text"`, `at agents`, `at task list --mine`, `at spawn …`; `at --help` lists them all. Claude Code skills that teach it are in `teams/skills` (copy them to `~/.claude/skills`). The hook is `teams/bin/at-watch`, and `teams/bin/at-mcp` is an MCP server with the same commands. They reach the server on `http://127.0.0.1:TEAMS_PORT` with a token per agent (in `<TEAMS_HOME>/agents/`, mode 600); every shell of the warehouse has `AT_URL` and `AT_HOME` set to it. Wake-ups follow a few rules so agents do not chat forever: a message that only says "ok" or "thanks" wakes nobody, and a reply chain between the same two agents stops waking after 6 messages (an @mention still wakes).

**Settings**, in `<TEAMS_HOME>/config.json` (read at start):

| Key | Default | |
| --- | --- | --- |
| `language` | `en` | `pt` for the notices and prompts in Brazilian Portuguese |
| `human_name` | `human` | your name in the rooms (an existing database keeps its own) |
| `general_room` | `general` | the room everyone is in |
| `spawn_roots` | `[]` | folders under which subagents may start; empty turns subagents off |
| `spawn_permission_modes` | `acceptEdits, plan, auto, default` | the permission modes offered to subagents |
| `agents_can_spawn` | `false` | `true` starts agents' requests without asking you |
| `max_spawns_per_hour` | `6` | |
| `claude_bin` | `claude` | |

`TEAMS_PORT` (default `PORT` + 1000) and `TEAMS_HOME` (default `DATA_DIR/teams`) are environment variables; `TEAMS=0` turns Teams off. This is the former [AgenticTeams](https://github.com/cnmoro/AgenticTeams) service, built in: its database, tokens and installed hooks work unchanged (point `TEAMS_HOME` at its folder and `TEAMS_PORT` at its port, 8765). The agents' port accepts only tokens and only the names `127.0.0.1`/`localhost`, and refuses requests that come from a browser.

### Long history

The terminal itself keeps the last 10,000 lines (`SCROLLBACK`). Everything older is moved to disk, up to 200,000 lines per tab by default (`HISTORY_LINES`), and loaded only when you look at it:

- The page loads a tab only when it is shown, with its newest 400 lines; scrolling to the top brings the rest of the scrollback, in place. The six tabs shown most recently stay loaded, so going back to one is instant; the others are freed and load again when shown. Tabs that are not loaded cost the browser nothing: the server tells it when one of them changed (the yellow dot).
- Scroll to the top of all of that and a button offers the older lines. **Ctrl+Shift+H** (or ⏱ on the tab) opens the full history of the tab at any time.
- The history view draws only the rows on screen and fetches the rest from the server as you scroll, so a million lines cost about as much as a hundred. Colours are kept.
- Search with the box at the top: Enter finds the next older match, Shift+Enter the next newer one; it wraps around at the ends. Searching a million lines takes a fraction of a second.
- Select and copy text as on any web page. Long lines that the terminal wrapped are copied as one line.
- Ctrl+L (erase the screen) moves the screen's content into the scrollback instead of destroying it, as most terminals do. `clear` erases the history too, as it erases the scrollback in any terminal. A terminal reset (`reset`, or binary output that happens to contain the reset code) keeps it and adds a marker line. The history survives a server restart (the programs that produced it do not). Closing a tab deletes its history.

History is stored in `data/history/<tab>/` (readable only by you). Each tab keeps at most `HISTORY_LINES` lines (default 200,000) and `HISTORY_MB` megabytes (default 64); the oldest lines are dropped beyond either limit. Plain text needs about 10–20 MB for 200,000 lines; heavily coloured output reaches the megabyte limit sooner. Set `HISTORY_LINES=0` to turn history off. If the disk fills up, history stops for that tab and the terminal carries on. Archiving costs some throughput during extreme output floods (about 25% at a full-speed `cat` of a log), none at normal use.

### After a server restart

The tabs come back with the same names, in the same folders, at the same size, still showing what they showed. Programs that were running do not survive a restart, but:

- What was on screen stays. The newest 2,000 lines of each tab are written back into it (scroll up to see them; older ones are in the history view, Ctrl+Shift+H), followed by a `── server restarted ──` line. A full-screen program (`claude`, vim, htop) draws on a separate screen that is normally lost when it ends: at shutdown, what it was showing is saved too, under a heading such as `── claude was showing this when the server stopped ──`.
- If a command was running in a tab (say `claude`), the tab shows a short note, and once the shell shows its prompt the command is typed there, exactly as you entered it. Press Enter to start it again, or Ctrl+U to clear it. Nothing runs by itself, and nothing is typed while your startup files are still running or asking questions. The command is also the newest history entry, so ↑ brings it back if you cleared it. A command you hid from history with a leading space is not offered.
- Each tab keeps its own bash command history, saved after every command, so ↑ recalls what you ran in that tab. A new tab starts with a copy of your normal `~/.bash_history`. Commands typed in the web terminal are not added to `~/.bash_history`.

The state is saved every 10 seconds and on shutdown, in `data/tabs.json` and `data/shells/`; what the tabs showed is in `data/history/`.

Terminals start without the `CLAUDECODE` / `CLAUDE_CODE_*` variables of a Claude Code session the server may have been started from: inherited, they would stop `claude` in the web terminal from saving its conversations (so `claude -r` would have nothing to resume).

When the server stops, it hangs up every program started in any tab (including jobs left behind by shells that have exited), waits up to 2 seconds, then kills whatever is left. Run as the systemd service, it also stops programs that detached into their own session (`setsid`, daemons, tmux servers), so a stop or restart takes about 2 seconds and nothing keeps running. Started by hand (`npm start`), such detached programs are left alone, as they would be when closing any terminal.

## Supervisor

The **Supervisor** button in the sidebar opens one chat, like a messaging app, with an agent that manages all the others:
it sees every session, reads what the agents answered, passes them your requests, and writes to you when one finishes or
is waiting for an answer.

**Set up.** Click the button and choose Claude Code, Codex, OpenCode or Antigravity (Google's `agy`). A card says whether each is installed and signed
in; when not, its button types the install or sign-in command in a new terminal (you press Enter). "Use this one" does
the rest: installs the packages of [`mcp/`](mcp/README.md), gives its server a login of its own, starts it and asks for a
first hello. It runs on that program's account and plan. Linux only (it reads `/proc`); `SUPERVISOR=0` turns it off.

**In the chat** you have what the terminals have: hold the microphone to dictate, paste or drop images and files (an image
opens the same dialog as in a terminal, with one more choice: send the picture itself), markdown answers, search, and
**Stop**. It works as a window in window mode and as a pane in the split view.

**Memory.** One conversation, for good. The program's own context is started again when it grows large, and what it knows
is carried over in tiers: notes taken on the spot, digests of each stretch, a long-term knowledge file (consolidated in
the background by Claude Haiku when Claude Code is there, otherwise by the chosen program), and the full history, which
it searches by words, pattern or meaning (meaning needs Python with `model2vec` and one of its models). You can read and
correct the knowledge file in the chat. It is all in `<data>/supervisor/`.

**On its own.** It wakes when an agent asks something, when one finishes what it gave them, and when a follow-up it
scheduled is due. Those turns can only look, unless you allow it to act in the settings. It has no shell or file access of
its own, only the Agent Warehouse tools, but those are a full control of your sessions: what it reads on a screen is
untrusted text, which is why acting unasked is off.

## Supervisor agent (MCP)

[`mcp/`](mcp/README.md) is an MCP server that hands all of this to another agent: you talk to one supervisor, and it
reads what the agents in your sessions answered, sends them prompts, waits for them, answers their questions, runs
commands, manages sessions, SSH, files, git and Teams. It listens on the loopback, the local network and Tailscale,
requires a token on every request, and needs no restart of the web terminal. This is for an agent of your own, outside
the chat above (which starts the server by itself, on the loopback only). Setup and the list of tools are in
[mcp/README.md](mcp/README.md).

## Limits

The screen you get back after a reload or on a second device matches the live one cell for cell, with these exceptions:

- Scrollback is shortened when a snapshot would exceed 2 MB (heavily coloured history).
- Tab stops, underline styles (curly, double, coloured) and national character sets other than DEC line drawing are not restored.

Some terminal features are limited on purpose, because programs (or files you `cat`) could otherwise freeze or crash the server or the browser:

- OSC 8 hyperlinks are ignored. Plain URLs in the output are still clickable.
- Escape strings (titles, clipboard, sixel, etc.) over 64 KB and colour palette sequences over 16 KB are ignored.
- A character cell holds at most 6 UTF-16 code units (a letter with up to five accents). Emoji sequences can grow to 16 units with emoji parts (joiners, skin tones, tags), which covers family emoji and flags. Extra combining marks are dropped.
- Resizing a very wide terminal whose whole history is unusual text, or taking a snapshot of a very wide, heavily coloured screen, can pause the server for up to a second or two. This happens once per resize or attach.
- Megabytes of deliberately unusual glyphs (thousands of distinct mark stacks) can still pause the visible tab for about a second while the browser draws them. The server and other tabs are not affected.
- Huge repeat counts in scroll, insert/delete-line, tab and repeat-character sequences are cut to the screen size.
- In the browser, colour changes and cursor-blink changes are rate-limited during floods.
- Answers to terminal queries (cursor position, colours, etc.) are dropped while more than about a thousand are waiting for a program that isn't reading them.

## Security

This page gives full shell access as the user running the server. The defences:

- Binds to the Tailscale interface (or to localhost behind `tailscale serve`), never to `0.0.0.0` by default.
- Accepts only this machine's own host names (see above), so a web page can't use DNS rebinding to reach the server.
- Passwords are hashed with scrypt (N=2¹⁵, r=8) in `data/users.json` (mode 600). Unknown emails still get a full hash check, so response time does not show which accounts exist.
- Login throttling: 5 attempts per IP per 15 minutes, counted before the password is checked, so parallel requests can't get around it. At most 4 password checks run at once. There is no global lockout, so failed attempts from elsewhere can't lock you out.
- Sessions use a 256-bit random token in an `HttpOnly`, `SameSite=Strict` cookie. The server stores only its SHA-256 hash, in memory. Sessions end after 24 h idle or 7 days, on sign-out, on server restart, or within 10 seconds of the user's password being changed or the user being removed.
- Links from terminal output only open if they are `http` or `https`.
- The WebSocket handshake and the login/logout endpoints reject requests whose `Origin` does not match the host. This blocks cross-site WebSocket hijacking and CSRF.
- A strict Content-Security-Policy (no inline scripts, no third-party origins), `frame-ancestors 'none'`, and `no-store` caching.

In plain-HTTP mode, browsers send the session cookie to every service on the same address, whatever the port (cookies are not separated by port). Any other web server on this machine's Tailscale IP would receive it. If other people can run services on this machine, use the HTTPS setup with `tailscale serve`, which gives the terminal its own host name.

Manage users:

```sh
npm run set-user                                     # add a user or change a password
npm run set-user -- --remove someone@example.com     # remove a user
```

## Configuration

See `.env.example`: `PORT`, `HOST`, `ALLOWED_HOSTS`, `TRUST_PROXY`, `SESSION_TTL_HOURS`, `SESSION_IDLE_HOURS`, `SCROLLBACK`, `MAX_TERMINALS` (default 200), `HISTORY_LINES`, `HISTORY_MB`, `VNC_PORT`, `VNC_HOST`, `VNC_PASSWORD_FILE`, `VNC_DISPLAY`, `DATA_DIR`, `TEAMS`, `TEAMS_PORT`, `TEAMS_HOME`, `SUPERVISOR`, `OCR_PYTHON`, `OCR_MODEL`, `OPENROUTER_API_KEY`, `IMAGE_MODEL`, `IMAGE_PROMPT`.

## Layout

```
server.js            HTTP routes, login, WebSocket protocol
lib/auth.js          password hashing, sessions, login throttling
lib/terminals.js     pty + headless mirror per tab, persistence of tab list
lib/history.js       on-disk history beyond the scrollback
lib/files.js         file explorer API
lib/vnc.js           WebSocket relay to the VNC server
lib/stream.js        Fluid desktop: ffmpeg screen capture to video over a WebSocket
lib/ssh.js           saved SSH connections and key conversion
lib/stt.js           dictation: recordings in, text out, through scripts/stt-worker.py
lib/image.js         pasted images: OCR through scripts/ocr-worker.py, or a prompt to a model on OpenRouter
lib/pyworker.js      the Python helper process that the dictation and the OCR share
lib/supervisor.js    the Supervisor button: sets up and keeps the MCP server that runs it
lib/tls.js           self-signed certificate for HTTPS=1
lib/layouts.js       saved layouts of panes (DATA_DIR/layouts.json)
lib/notes.js         the Notes pad's text, one per login (DATA_DIR/notes.json)
lib/usage.js         plan usage of Claude Code, Codex, OpenCode and Antigravity, polled and pushed to the pages
lib/sysmon.js        CPU, memory, disks, network, GPU and busiest processes of the machine, sampled for the pages
lib/agents.js        the conversation of the agent running in a terminal, from the agent's own files
lib/teams/           Teams: rooms, messages, tasks and subagents (SQLite), the page's API and the agents' port
teams/               the agents' side of Teams: the at CLI, its hook and MCP server (Python), their tests, skills
lib/atomic.js        data files replaced so a power cut leaves the old or the new one
LICENSE             MIT license
INSTALL.md          step-by-step installation instructions for an AI agent
docs/               screenshots and the demo video used in this README
bin/, scripts/wt-ssh.js   wt-ssh and the askpass helper on every terminal's PATH
scripts/set-user.js  create, update, or remove logins
mcp/                 the MCP server for a supervisor agent, a separate service (mcp/README.md)
public/              login page and the app (plain JS, no build step); static/desk.js is the window mode,
                     static/theme.js the themes and theme-ui.js their picker
data/                users.json, tabs.json, history/ (git-ignored)
```

## License

[MIT](LICENSE). The bundled libraries (xterm.js, noVNC, marked, DOMPurify and the rest of `package.json`) have their own licenses. The terminal font is [Nordwand Mono](https://github.com/tywr/Nordwand-Mono) by Tanguy Vivier, under the SIL Open Font License 1.1 (`public/static/fonts/NordwandMono-OFL.txt`).
