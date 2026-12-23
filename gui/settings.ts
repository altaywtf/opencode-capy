import type plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import type { Org, Settings } from "./sync"

type Context = Parameters<Parameters<typeof plugin.defineWindow>[0]>[0]

type Input = {
  read: () => Settings
  change: (settings: Settings) => void
  orgs: () => Array<Org>
}

const TITLES = {
  group: "Group threads by",
  limit: "Recent threads",
  tabs: "Open tabs automatically",
  crew: "Crew threads",
}

const ABOUT = {
  group: "Each group is a folder in the sidebar.",
  limit: "How many threads to sync from each organization.",
  tabs: "Which threads open a tab in the background.",
  crew: "Show threads your captains started, even if you haven't joined them.",
}

const GROUPS = [
  { value: "project", label: "Project" },
  { value: "captain", label: "Captain" },
]

const TABS = [
  { value: "activity", label: "Any activity" },
  { value: "needs-me", label: "Only when I'm needed" },
  { value: "never", label: "Never" },
]

const LIMITS = [10, 20, 50].map((limit) => ({ value: String(limit), label: String(limit) }))
const NOTE = { size: 12, lineHeight: 16, color: "text-faint", wrap: true } as const

const row = (name: keyof typeof TITLES, control: UiNode) =>
  ui.settingsRow({ id: `capy-${name}`, title: TITLES[name], description: ABOUT[name] }, control)

function general({ read, change }: Input) {
  const settings = read()

  const picker = (
    name: keyof typeof TITLES,
    options: Array<UiSelectOption>,
    value: string,
    onPick: (value: string) => Partial<Settings>,
  ) =>
    row(
      name,
      ui.select({
        key: `capy-${name}-select`,
        label: TITLES[name],
        options,
        value,
        onChange: (event) => {
          if (event.value !== undefined) {
            change({ ...read(), ...onPick(event.value) })
          }
        },
      }),
    )

  return ui.settingsList({ key: "capy-general", title: "Threads" }, [
    picker("group", GROUPS, settings.groupBy, (value) => ({ groupBy: value as Settings["groupBy"] })),
    picker("limit", LIMITS, String(settings.limit), (value) => ({ limit: Number(value) })),
    picker("tabs", TABS, settings.openTabs, (value) => ({ openTabs: value as Settings["openTabs"] })),
    row(
      "crew",
      ui.switch({
        key: "capy-crew-switch",
        label: TITLES.crew,
        checked: settings.crew,
        onChange: (event) => change({ ...read(), crew: event.checked === true }),
      }),
    ),
  ])
}

function organization({ read, change }: Input, org: Org) {
  const { hidden } = read()

  return ui.settingsList(
    { key: `capy-org-${org.id}`, title: org.name },
    org.projects.map(({ id, name }) =>
      ui.settingsRow(
        { id: `capy-project-${id}`, title: name },
        ui.switch({
          key: `capy-project-${id}-switch`,
          label: name,
          checked: !hidden.includes(id),
          onChange: (event) => {
            const others = read().hidden.filter((other) => other !== id)
            change({ ...read(), hidden: event.checked === true ? others : [...others, id] })
          },
        }),
      ),
    ),
  )
}

export function addSettings(ctx: Context, input: Input) {
  ctx.AddSettingsPage({
    id: "capy",
    title: "Capy",
    icon: "capy",
    description: "Choose which Capy threads appear in OpenCode.",
    entries: (["group", "limit", "tabs", "crew"] as const).map((name) => ({
      id: `capy-${name}`,
      title: TITLES[name],
      description: ABOUT[name],
      keywords: "capy threads projects captain organization",
    })),
    render: () =>
      ui.col({ key: "capy-settings", w: "full", gap: 24 }, [
        general(input),
        ...input.orgs().map((org) => organization(input, org)),
        ui.text(
          "Turning a project off archives its threads in OpenCode. Nothing changes in Capy. To add an organization, run /connect, choose Capy and paste its API key.",
          { key: "capy-note", ...NOTE },
        ),
      ]),
  })
}
