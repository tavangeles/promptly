# Promptly: a mod for Claude Code

**Promptly is a [Claude Code](https://claude.com/claude-code) mod.** It adds a toolbar above Claude Code's prompt box that rewrites a rough prompt into a clear one before you send it. You review every rewrite; nothing is sent for you.

A mod is a small add-on that changes Claude Code's own interface: here, a toolbar, two commands and a check on messages as you send them. Promptly works in the terminal and the desktop app, and through commands on mobile.

![Promptly in the Claude Code terminal: the toolbar above the prompt box, then the rewrite with added words underlined and Accept, Refine and Discard buttons](docs/promptly.svg)

*An illustration of the terminal toolbar, drawn from the mod's own text.*

## An example

You type:

> its totally broken on mobile, fix everything

Earlier in the chat you were looking at the product page's colour swatches overlapping the price on small screens. Promptly offers:

> On mobile (below 750px), the colour swatches on the product page overlap the price. Fix the overlap.

It filled the gap from the conversation, not from a guess. When the conversation doesn't say what you mean, it asks you instead.

## Install

You need Claude Code 2.1.275 or later (`claude --version` shows yours). In Claude Code, type:

```
/plugin install prompt-tools --marketplace tavangeles/promptly
```

Then restart Claude Code. The mod is listed as `prompt-tools`, its internal id. To get a newer version later, run `claude plugin update prompt-tools@promptly`.

### From a clone

To change the code, load the mod from a folder instead. Use one way or the other, not both.

1. Clone the repo:

   ```bash
   git clone https://github.com/tavangeles/promptly.git ~/promptly
   ```

2. Add the folder to `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json`. Separate several folders with `:`.

   ```json
   {
     "env": {
       "CLAUDE_CODE_PLUGIN_DIRS": "~/promptly"
     }
   }
   ```

3. Restart Claude Code.

To try it: type a rough prompt and press **Improve my prompt**.

## Using it

- **Improve my prompt** rewrites what is in the prompt box. The rewrite appears above the box; your draft stays in it.
- **Accept** puts the rewrite in the box to edit or send. **Refine** takes your feedback and rewrites again. **Discard** drops it. After Accept, **Undo** brings your draft back.
- Or type `/improve <rough prompt>`.
- **Auto mode** (`/improve on`, or **Auto** in the toolbar) checks each message as you send it and offers a rewrite only for vague ones.

Click the buttons, or use the keyboard: see [Keyboard](#keyboard).

## What the rewrite does

- **Keeps your ask.** A question stays a question, "suggest" stays read-only, and limits you give ("only the footer") are stated plainly.
- **Never invents.** It adds no goals, files, constraints or "done when" you did not give.
- **Asks when it must.** Up to three quick questions, only when the draft leaves out something that changes the work.
- **Knows your project.** It reads the session's conversation, so "fix it like before" becomes specific.
- **Protects what you included.** Images, pasted text, code, links and @-mentions come back exactly as you typed them.
- **Treats the draft as text.** Nothing inside it, pasted prompts included, is followed as an instruction.
- **Shows what it added.** Added words are underlined, with a one-line summary of what changed.

## Auto mode

After `/improve on`, just send messages. A small fast model checks each one first (about a second). Most go on as typed, with nothing said: you only see "Checking your prompt" in the toolbar for a moment. A vague request comes back as a dialog:

| Choice | What happens |
| --- | --- |
| **Send improved** | The rewrite is sent |
| **Send original** | Your message is sent as typed |
| **Refine** | You say what to change, and it rewrites again |
| **Edit mine** | Nothing is sent; your message goes back in the box |

Closing the dialog, or closing a question it asks first, does the same as Edit mine. While it checks, **Skip check** sends the message as typed. If the quick check itself fails, the message goes as typed. If you keep sending your own wording (4 of the last 5 offers), auto mode turns stricter on its own and says so. `/improve off` stops it.

Auto mode leaves these alone: messages over about 4,000 characters or 60 lines, slash commands, replies of one or two words, and runs with no one to ask (`claude -p`, the SDK).

## Commands

| Command | What it does |
| --- | --- |
| `/improve <rough prompt>` | Rewrites that prompt and shows it for review |
| `/improve` | Shows auto mode, the settings and what is remembered |
| `/improve on` / `off` | Auto mode on or off |
| `/improve forget [n]` | Forgets one remembered item, or all for this project |
| `/promptly` | Shows the toolbar again after its ✕ closed it |
| `/promptly pane` | Opens Promptly in a pane beside the chat |

## Settings

Press **⚙** in the toolbar and click a setting to change it. Changes are kept for later sessions.

| Setting | Values (first is the default) |
| --- | --- |
| Auto at start | off, on: auto mode starts on in each new session |
| Questions | up to 3, up to 1, off: how many it may ask before rewriting |
| Length | match the ask, always short, always structured |
| Memory | on, off: see [Privacy](#privacy) |

The rewrite always follows the session's conversation, says what it changed, and underlines what it added: those are not settings.

## Privacy

Each rewrite is a call on your own Claude Code access. Nothing goes anywhere else.

**What is sent with a rewrite:**

- Your draft.
- The session's conversation, which Claude already has.
- With Memory on: what you typed in this project's last 3 sessions (a few short prompts each), with email addresses, phone numbers and token-like strings masked.
- With Memory on: the Refine choices and answers it remembered for this project, masked the same way.
- Only when there is no conversation yet (a fresh session, after `/clear`): the project's instruction files (`CLAUDE.md` and the like), your skills' names and your tools' names.

**What is stored on your machine:** your settings, what you did with auto mode's last offers, and, with Memory on, your Refine choices ("shorter", "more detail") and the questions it asked with your answers, per project. `/improve` lists them; `/improve forget` removes them.

The masking is a safety net, not a guarantee: it does not catch names, addresses or every kind of secret. The session's conversation is sent as it is. Turn **Memory** off in a project with sensitive history.

## Questions

**Does it cost extra?** It uses your own Claude usage: one or two model calls per rewrite, and one very small call per message in auto mode.

**Does it ever send something I haven't seen?** No. Every rewrite is shown first, in the toolbar or a dialog.

**Why did it leave my prompt alone?** It was already clear, or a short reply such as "yes" or "do the second one". It says so.

**Does it work on mobile?** Yes, through commands. The mobile app draws no toolbar, so use `/improve <rough prompt>`, which shows the rewrite as a card (**Send it**, **Edit first**, **Refine**, **Discard**), or `/improve on` for auto mode.

**A rewrite failed. Why?** A brief note (a toast) says: a timeout or an API error. Your draft stays as it was.

## Details

### Keyboard

In the terminal:

- **Toolbar:** focus it with ctrl+x tab, move to a button and press Enter.
- **A suggestion showing:** from the prompt box, **← →** choose Accept, Refine or Discard, **Enter** presses it, **Esc** discards. These keys are Promptly's only while your draft is untouched; once you edit it, they do what they always do. While Claude is working, Esc stops Claude as always. With the toolbar focused, Enter presses the focused button.
- **Settings open:** **↑ ↓** choose a setting, **← →** change its value, **Enter** on Done or **Esc** closes. From the prompt box these work only while the box is empty; Esc closes the settings either way.

### Images and pastes

Putting text into the prompt box would drop an image or a paste you added. So when your draft has one, **Accept** leaves the draft in the box and arms the rewrite: the toolbar says so, and **Enter** sends the rewrite in your draft's place, with the images and pasted text attached. **Back** (or Esc) returns to the suggestion.

If you edit the draft first, or it has two pastes side by side, your message is sent as you typed it and a note says so.

In auto mode, a message with images has no Edit mine, and closing its dialog sends it as typed, so the images are not lost.

### Other cases

- If you typed in the box while Improve ran, Accept asks whether to replace what is there, add the rewrite below it, or keep what you typed.
- With `/improve <rough prompt>`, a rewrite that names files or attachments goes through **Edit first** rather than **Send it**.
- After "add the rewrite below it" on a draft with an image or paste, Undo leaves the box alone, since putting text back would drop them.
- In a dialog, the rewrite shows its one-line summary but not the underlines.
- With Memory on, a Refine choice such as "Shorter" is applied to later rewrites in that project until you forget it.
- When something stays unclear and it did not ask, a rewrite may end with one line naming what the assistant should find out first.

## How it is built

For people changing the code. The plugin's internal id is `prompt-tools`; renaming it breaks sessions that are already running and the settings they saved. Open sessions reload the mod when its files change.

| File | What it holds |
| --- | --- |
| `hooks/register.tsx` | The wiring: commands, auto mode on the way in, where it is drawn |
| `hooks/flow.ts` | Improve, Refine, Accept (and its armed send for images), Undo, the review dialog |
| `hooks/auto.ts` | Auto mode: the look at each message, its dialog, turning stricter |
| `hooks/model.ts` | The model calls: the fast first look, the full call, reply shapes, why a call failed |
| `hooks/rules.ts` | What the model is told, and the JSON schema its reply is held to |
| `hooks/improve.ts` | Improve: its name, model, instructions and worked examples |
| `hooks/settings.ts` | The settings and their values |
| `hooks/memory.ts` | Per-project memory and earlier chats |
| `hooks/project.ts` | The instruction files, skills and tools, for a rewrite without the conversation |
| `hooks/protect.ts` | Markers for images, pastes, code, links and @-mentions, and putting them back |
| `hooks/diff.ts` | Which words a rewrite added |
| `hooks/ui.tsx` | The toolbar, review card, progress, settings, and the keys they take |
| `hooks/state.ts` | What every part shares: the run in progress, image and paste patterns |

`tsconfig.json` extends the engine's types in `.claude-plugin/types/`, which Claude Code generates and the repo does not hold, so `tsc` only runs once Claude Code has loaded the folder as a mod.

To add a setting, add its field to `PromptSettings` in `types/index.d.ts` and an entry to `hooks/settings.ts`. Check changes with `claude plugin validate .`.

## License

MIT. See [LICENSE](LICENSE).
