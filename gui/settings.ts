import type plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import type { Org, Project, Settings } from "./sync"

type Context = Parameters<Parameters<typeof plugin.defineWindow>[0]>[0]

type Input = {
  read: () => Settings
  change: (settings: Settings) => void
  orgs: () => Array<Org>
  check: (project: Project) => void
  checking: () => Array<string>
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

const found = ({ skills, servers, checkedAt }: Project) =>
  checkedAt === undefined
    ? "Check to see its skills and MCP servers."
    : `${skills} skills. MCP servers: ${servers?.join(", ") || "none"}. Checked ${new Date(checkedAt).toLocaleDateString()}.`

function project({ read, change, check, checking }: Input, about: Project) {
  const { id, name } = about
  const busy = checking().includes(id)

  return ui.settingsRow(
    {
      id: `capy-project-${id}`,
      title: name,
      description: busy ? "Asking Capy. This takes a minute or two." : found(about),
    },
    ui.row({ key: `capy-project-${id}-controls`, gap: 12, align: "center" }, [
      ui.button({
        key: `capy-project-${id}-check`,
        text: "Check",
        label: `Check what ${name} can use`,
        size: "small",
        loading: busy,
        disabled: busy,
        onPress: () => check(about),
      }),
      ui.switch({
        key: `capy-project-${id}-switch`,
        label: name,
        checked: !read().hidden.includes(id),
        onChange: (event) => {
          const others = read().hidden.filter((other) => other !== id)
          change({ ...read(), hidden: event.checked === true ? others : [...others, id] })
        },
      }),
    ]),
  )
}

const organization = (input: Input, { id, name, dollarsLeft, projects }: Org) =>
  ui.settingsList(
    { key: `capy-org-${id}`, title: dollarsLeft === undefined ? name : `${name} · $${dollarsLeft.toFixed(2)} left` },
    projects.map((about) => project(input, about)),
  )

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
          "Turning a project off archives its threads in OpenCode. Nothing changes in Capy. Check asks a short private Capy thread what it can use, which can cost a few credits. Pick those skills with @ in a message. To add an organization, run /connect, choose Capy and paste its API key.",
          { key: "capy-note", ...NOTE },
        ),
      ]),
  })
}
