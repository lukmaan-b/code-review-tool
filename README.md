# Code review tool

A fast, minimal app for reading and reviewing code with your AI agent. It opens a folder on your computer in the browser. You comment on lines, your agent answers beside them, and the agent can leave comments for you too.

Your code stays on your computer.

**[Open it in your browser](https://lukmaan-b.github.io/code-review-tool/)** and choose a folder. This needs Chrome or Edge on a computer. To use it with your agent, install the skill below.

- **Changes** side by side or in one column, for uncommitted work, a branch, or any commits you pick
- **TypeScript and JavaScript navigation**: types, definitions and where things are used
- **A graph** of what a file connects to
- **Markdown** as a page
- **Colours** for most common languages

## Install

It's a skill for [Claude Code](https://claude.com/claude-code). It needs Node 20 or later.

1. Copy the `skills/code-review-tool` folder from this repo into `~/.claude/skills`.
2. Run `node ~/.claude/skills/code-review-tool/review.mjs install`, or ask your agent to. This gets TypeScript from npm, about 14 MB, once.

Then ask your agent things like "open this in the code review tool", "explain this change in it" or "check my review comments".

You can also use it by hand:

```
node ~/.claude/skills/code-review-tool/review.mjs open path/to/project
```

This starts a small server that answers only your computer, writes only the comments in `.review/comments.json`, and stops after 12 hours without use.

## Shortcuts

| Key | What it does |
|---|---|
| J / K | Next or previous change, carrying on into the next or previous file |
| ↓ / ↑ | While hovering over a name: open the types it mentions, and go back |
| Esc | Close the side panel |
| Alt+← / Alt+→ | Back and forward |

## Limits

- Navigation works for TypeScript and JavaScript only, and library types need `node_modules`.
- Git worktrees and SHA-256 repositories show their files but no history.
- Submodules show their files but not their changes.
- It has been tested on Windows with Node 24. Other systems should work but haven't been tried.

## Develop

Needs Node 24 or later.

```
npm install
npm run dev
```

Open http://localhost:5260 in Chrome or Edge, which can open a local folder without the server.

The tests compare results with Git's own on a clone of Vue, which you download once:

```
git clone https://github.com/vuejs/core fixtures/vue-core
```

| Command | What it does |
|---|---|
| `npm run verify` | Lint, types, the production build and tests |
| `npm run open -- <path>` | Opens a folder, a file or `file:line` in the built app |
| `npm run build:skill` | Builds the app and puts it into `skills/code-review-tool/review.mjs`. Run it before committing a change to the app |
| `npm run preview` | Serves `dist` at http://localhost:5261 |
| `npm run test:git` | Tests the Git reader. Needs Rust |
| `npm run build:git` | Rebuilds `src/git/git.wasm`, after changing `crates/git`. Needs Rust with the `wasm32-unknown-unknown` target |

## Host

Put the contents of `dist` on any static host over HTTPS. There is no server part. Each push to `main` that passes the checks is published to GitHub Pages, which can't send the security headers below.

Two things help:

- **Compression.** TypeScript is 54 MB, or 14 MB compressed. Files in `assets` have a hash in their name, so they can be cached for ever. `index.html` shouldn't be cached.
- **Security headers.** The page carries its own Content-Security-Policy, but background tasks and framing are only covered by headers:

```
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; worker-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
```

## Code

| Folder | What it holds |
|---|---|
| `src/core` | The contracts between the parts, and calls to background tasks |
| `src/folder`, `src/git` | Reading a folder and its Git history |
| `src/language`, `src/highlight` | TypeScript navigation and colours |
| `src/markdown` | Turning Markdown into a page, and where its links may lead |
| `src/comments` | Comments in `.review/comments.json` |
| `src/view`, `src/ui` | The code view and the interface |
| `cli` | The skill's script and the local server |
| `skills/code-review-tool` | The skill people install. `review.mjs` and `LICENSES.txt` are built, not edited |
| `crates/git` | The Git reader, in Rust |

## Licence

[MIT](LICENSE). The libraries inside the app keep their own licences, listed in [LICENSES.txt](skills/code-review-tool/LICENSES.txt).
