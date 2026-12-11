export type Status =
  | { phase: 'idle' }
  | { phase: 'working'; note: string }
  /** A proposal up for review; `inDialog` while a question dialog holds it (auto mode, /improve), so the band shows no buttons of its own. */
  | { phase: 'review'; draft: string; proposal: string; changes?: string; inDialog?: boolean }
  /** Accepted over a draft with an image or paste: the draft stays in the box, and the proposal is sent in its place on Enter. */
  | { phase: 'armed'; draft: string; proposal: string }
  | { phase: 'done' }
  | { phase: 'failed'; why: string }

/** The person's choices, kept across sessions (hooks/settings.ts lists them). */
export type PromptSettings = {
  /** Auto mode starts on in each new session. */
  autoAtStart: boolean
  /** How many questions a rewrite may ask first, when the draft needs them; 0: none. */
  questions: 0 | 1 | 3
  /** How long a rewrite is. */
  length: 'match' | 'short' | 'structured'
  /**
   * Past work feeds the rewrite: Refine wishes and answers are kept per
   * project, and the person's prompts from this project's earlier chats are read.
   */
  memory: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'prompt-tools': {
      status: Shaped<Status>
      before: string | null
      auto: boolean
      settings: Shaped<PromptSettings>
      /** What the band shows: the toolbar, or the settings. */
      view: 'tools' | 'settings'
      /** Which setting the arrow keys have highlighted in the settings view. */
      selected: number
      /** The ✕ closed the band for this session; /promptly shows it again. */
      hidden: boolean
      /** Set once the session's start has applied the settings, so a reload does not again. */
      started: boolean
      /** Which of Accept, Refine and Discard the arrow keys have highlighted while a suggestion shows. */
      pick: number
      /** Auto mode has said it turned stricter, once a session. */
      toldStrict: boolean
    }
  }
}
