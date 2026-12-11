import type { PromptSettings } from '../types'

// The settings. To add one, add its field to `PromptSettings` in types/index.d.ts
// and an entry here: it gets a button in the settings view and a
// line in `/improve`. The first choice of each is its default.
type Choice = { value: PromptSettings[keyof PromptSettings]; text: string }

type SettingDef = {
  key: keyof PromptSettings
  label: string
  choices: readonly Choice[]
}

// Four, on purpose: what has one right answer (follow the conversation, say
// what changed, mark the words added) is no setting.
const OFF_ON: readonly Choice[] = [
  { value: false, text: 'off' },
  { value: true, text: 'on' },
]

const ON_OFF: readonly Choice[] = [
  { value: true, text: 'on' },
  { value: false, text: 'off' },
]

export const SETTINGS: readonly SettingDef[] = [
  { key: 'autoAtStart', label: 'Auto at start', choices: OFF_ON },
  {
    key: 'questions',
    label: 'Questions',
    choices: [
      { value: 3, text: 'up to 3' },
      { value: 1, text: 'up to 1' },
      { value: 0, text: 'off' },
    ],
  },
  {
    key: 'length',
    label: 'Length',
    choices: [
      { value: 'match', text: 'match the ask' },
      { value: 'short', text: 'always short' },
      { value: 'structured', text: 'always structured' },
    ],
  },
  { key: 'memory', label: 'Memory', choices: ON_OFF },
]

const pick = (def: SettingDef, value: unknown) =>
  def.choices.find(choice => choice.value === value)

export const DEFAULTS = Object.fromEntries(
  SETTINGS.map(def => [def.key, def.choices[0]?.value]),
) as PromptSettings

// Settings stored before there were four: Questions and Max questions
// became Questions; Remember and Earlier chats became Memory, on when either
// was (Earlier chats was on unless turned off).
const fromOlder = (kept: Record<string, unknown>): Record<string, unknown> => {
  const out = { ...kept }

  if (typeof kept.questions === 'string') {
    out.questions = kept.questions === 'never' ? 0 : kept.maxQuestions === 1 ? 1 : 3
  }

  if (typeof kept.memory !== 'boolean' && (typeof kept.remember === 'boolean' || typeof kept.earlier === 'boolean')) {
    out.memory = kept.remember === true || kept.earlier !== false
  }

  return out
}

/** The settings as stored, with anything missing or unknown at its default. */
export const normalise = (raw: unknown): PromptSettings => {
  const kept = fromOlder(raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {})

  return Object.fromEntries(
    SETTINGS.map(def => [def.key, (pick(def, kept[def.key]) ?? def.choices[0])?.value]),
  ) as PromptSettings
}

export const textOf = (def: SettingDef, settings: PromptSettings) =>
  pick(def, settings[def.key])?.text ?? String(settings[def.key])

/** The setting moved to its next choice (`step` -1: its previous), wrapping round. */
export const cycle = (def: SettingDef, settings: PromptSettings, step: 1 | -1 = 1): PromptSettings => {
  const at = Math.max(0, def.choices.findIndex(choice => choice.value === settings[def.key]))
  const count = def.choices.length
  const next = def.choices[(at + step + count) % count]

  return next ? ({ ...settings, [def.key]: next.value } as PromptSettings) : settings
}
