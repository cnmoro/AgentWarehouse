# Agent Warehouse MCP server

Gives one agent (a supervisor) everything Agent Warehouse does, over the [Model Context Protocol](https://modelcontextprotocol.io):
see every session and what its agent is doing, read what each was told and answered, send prompts and wait for the
answers, approve or refuse what they ask, open and close terminals, run commands, use saved SSH connections, files,
git and Teams.

It is a separate service. It logs in to a running instance the way a browser does, reads the agents' own conversation
records from disk and talks to Teams on its local port. The web terminal needs no restart and no change.

## Setup

On the computer that runs Agent Warehouse, as the same user, with the instance running:

```sh
cd mcp && npm ci --omit=dev
node bin/aw-mcp.js setup --data-dir ../data-17652      # --owner you@example.com if there are several logins
node bin/aw-mcp.js check --data-dir ../data-17652
node bin/aw-mcp.js serve --data-dir ../data-17652
```

`setup` adds a login of its own to the instance (`mcp@agent-warehouse.local`, with a random password kept in
`<data>/mcp/config.json`), writes the settings and makes a first token. The MCP port is the web port plus 2000
(`--port` changes it). To keep it running, use [`deploy/agent-warehouse-mcp@.service`](../deploy/agent-warehouse-mcp@.service).

## Connecting an agent

The endpoint is `/mcp` (Streamable HTTP), with `Authorization: Bearer <token>`.

| from | address |
| --- | --- |
| the same computer | `http://127.0.0.1:19652/mcp` |
| the local network or Tailscale | `https://<address>:19652/mcp` |

Claude Code, on the same computer:

```sh
claude mcp add --scope user --transport http agent-warehouse http://127.0.0.1:19652/mcp \
  --header "Authorization: Bearer $(cat data-17652/mcp/supervisor.token)"
```

Codex (`~/.codex/config.toml`), with the token in the environment variable `AW_MCP_TOKEN`:

```toml
[mcp_servers.agent-warehouse]
url = "http://127.0.0.1:19652/mcp"
bearer_token_env_var = "AW_MCP_TOKEN"
```

From another computer the connection is HTTPS with a self-signed certificate: copy `<data>/mcp/tls/cert.pem` there and
start a Node-based client with `NODE_EXTRA_CA_CERTS=/path/to/cert.pem`.

Run the supervisor outside the sessions it manages, or tell it which session is its own.

## The built-in supervisor

The web terminal's Supervisor button (see the main [README](../README.md#supervisor)) is this server running the agent
itself: it starts the server if none is running, on the loopback only unless `setup` said otherwise, and talks to it
through `/supervisor/` on the loopback with a key in `<data>/mcp/supervisor.key`.

- `src/supervisor/engine.js`: the queue of turns, waking, context restarts, consolidation.
- `src/supervisor/drivers.js`: one turn in Claude Code (`claude -p`), Codex (`codex exec`), OpenCode (`opencode run`
  against a server of its own, so your background service is left alone) or Antigravity (`agy` with `stream-json`),
  each without its own shell and file tools.
- `src/supervisor/memory.js`, `prompt.js`: the memory tiers and what the agent is told.

The agent gets this server's tools plus `memory_search`, `memory_context`, `memory_save`, `memory_read`,
`memory_forget`, `schedule_followup`, `list_followups` and `cancel_followup`. Its token exists only in the server's
memory. In turns you did not start, the tools that change anything refuse (unless you allow it in the chat's settings).

Codex runs without your `config.toml`, except the model and effort; with a `model_provider` of your own, the file is used
and its other MCP servers are switched off. OpenCode's private server keeps your providers and has your MCP servers
disabled. Antigravity has no switch to leave its own tools out, so it runs with a home folder of the supervisor's own
(your sign-in linked into it, none of your rules, skills or MCP servers) and a hook, `agy-gate.js`, that refuses every
tool but these and reading the files you attached in the chat.

## Tools

| | |
| --- | --- |
| Sessions | `overview`, `create_session`, `add_tab`, `start_agent`, `rename`, `close`, `organize` (folders, colours, order, separators) |
| Agents | `read_conversation`, `send_prompt`, `wait_for_agents`, `get_updates`, `search_conversations` |
| Terminals | `read_screen`, `search_terminal_history`, `send_keys`, `interrupt`, `run_command` |
| SSH | `ssh_list`, `ssh_save`, `ssh_delete`, `ssh_connect` |
| Files and git | `list_directory`, `read_file`, `write_file`, `manage_files`, `git` |
| Teams | `teams_overview`, `teams_read`, `teams_send`, `teams_rooms`, `teams_register_agent`, `teams_session`, `teams_tasks`, `teams_subagents` |
| Machine | `system_status` (load and plan limits), `read_notes` |

The window mode, the remote desktop and the apps are for a screen and are not exposed.

## How the conversations are read

The text comes from each agent's own records, not from the terminal, so it is complete and has no screen artefacts.

| agent | records | which conversation is in which terminal | state |
| --- | --- | --- | --- |
| Claude Code | `~/.claude/projects/*/<id>.jsonl` | `~/.claude/sessions/<pid>.json` (exact) | the same file: busy, waiting, idle |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl` | id in the command, else the text on screen, else folder and start time | task events |
| OpenCode | `~/.local/share/opencode/opencode.db` | id in the command, else the text on screen, else folder and start time | last message |
| Antigravity | `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/` | the conversation database the program holds open (exact), else the folder in `history.jsonl` | last step, and the screen |

When a conversation could only be matched by folder and time, the tools say so. That happens with two Codex or OpenCode
terminals in one folder that show none of their text.

`send_prompt` types the prompt and reports `received` or `queued` only once it shows up in the records, `unconfirmed`
otherwise. It refuses when the agent is asking something, when there is unsent text in its input (probably yours), and
when the program is not ready to read keys, so that a prompt is never run by a shell as a command.

These formats belong to the four programs and may change with their versions. `npm test` covers the readers; tested
with Claude Code 2.1.358, Codex 0.180, OpenCode 2.1.4 and Antigravity 1.6.7.

## Security

Whoever holds a full token can run anything on this computer as you. Treat it like your password.

- Every request needs a token. Tokens are stored hashed; an address is shut out
  after 20 wrong ones in 10 minutes.
- Plain HTTP only on the loopback. LAN and Tailscale use HTTPS. VPN and container interfaces are not used.
- Requests from web pages (with an `Origin`) and under unknown host names are refused.
- Calls are logged to `<data>/mcp/audit.log` (who, which tool, which target; never prompts, file contents or passwords).
- What the supervisor reads (screens, conversations, files, Teams messages) can carry instructions planted by others.
  Give it a read-only token if it only has to report. Such a token changes nothing and has no file or git tools, but
  it still sees every terminal and conversation, with whatever secrets they show.

```sh
node bin/aw-mcp.js token create phone --read-only --data-dir ../data-17652
node bin/aw-mcp.js token list --data-dir ../data-17652
node bin/aw-mcp.js token revoke phone --data-dir ../data-17652
```

## Settings

`<data>/mcp/config.json`, read at start:

| key | |
| --- | --- |
| `port` | MCP port |
| `listen` | `"loopback"`, `"lan"`, `"tailscale"` or IP addresses (default: the three names) |
| `allowedHosts` | other host names clients use |
| `commands` | what to type to start each agent, e.g. `{"claude": "command claude"}` to skip a shell alias |

## Limits

- `start_agent` types what you would type, so shell aliases apply (an alias that skips permission prompts applies too).
- The Notes pad is read only.
- The events of `get_updates` are kept in memory: restarting the MCP server forgets them.
