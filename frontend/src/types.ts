/** The shapes the panel reads from Home Assistant and from TankKeeper's commands. */

export interface Message {
  type: string;
  [key: string]: unknown;
}

export interface HassConnection {
  sendMessagePromise<T>(message: Message): Promise<T>;
}

/** The panel Home Assistant registered. TankKeeper puts its config entry id in config. */
export interface PanelInfo {
  config?: { entry_id?: string };
}

/** Where Home Assistant's router has the panel. */
export interface Route {
  prefix: string;
  path: string;
}

export interface HomeAssistant {
  connection: HassConnection;
  config?: { time_zone: string };
  themes?: { darkMode?: boolean };
}

export type Values = Record<string, unknown>;

export interface Field {
  name: string;
  label: string;
  type:
    "text" | "textarea" | "number" | "date" | "time" | "select" | "list" | "checkbox" | "weekdays";
  options?: string[];
  /** What a select shows for each option, when that is not the option itself. */
  labels?: Record<string, string>;
  required?: boolean;
  /** Once the record holds a value, the field cannot be emptied. */
  keep?: boolean;
  step?: string;
}

export interface Change {
  collection: string;
  record_id: string;
  before: Values | null;
  after: Values | null;
}

export interface HistoryEntry {
  id: string;
  time: string;
  source: string;
  conversation_id: string | null;
  summary: string;
  proposal_id: string | null;
  user_id: string | null;
  changes: Change[];
  /** The conversation's name, or "deleted conversation" once it is gone. get_history alone gives it. */
  conversation_name?: string | null;
}

export interface Changed {
  applied?: boolean;
  history?: HistoryEntry;
}

export interface Proposal {
  proposal_id: string;
  state: string;
  created: string;
  source: string;
  summary: string;
  reason: string;
  evidence?: string | null;
  conversation_id?: string | null;
  changes: Change[];
  batch: boolean;
  /** The change it made, once applied: what Undo takes back. */
  history_id?: string;
}

/** The tank's Assist agent, and whether a conversation agent is chosen for it to pass chat to. */
export interface ChatAgent {
  agent_id: string | null;
  ready: boolean;
  /** The agent the chat goes through, or null when there is none to use. */
  chat_agent: string | null;
  chat_agent_name: string | null;
}

/** What Home Assistant's conversation/process answers. */
export interface ConverseResult {
  conversation_id: string | null;
  response: {
    response_type: string;
    speech?: { plain?: { speech?: string } };
  };
}

export type Level = "on_course" | "watch" | "act";

export type Stage = "cycling" | "cycled";

/** The tested value a rule judged and its limits: under a max, or at or above a min. */
export interface RuleReading {
  value: number;
  unit: string;
  watch: number;
  act: number;
  bound: "max" | "min";
  /** The day of the test, such as "5 Dec". */
  day: string;
}

export interface RuleResult {
  rule: string;
  level: Level;
  reason: string;
  action: string | null;
  /** Only the rules that judge one tested value have a reading. */
  reading: RuleReading | null;
}

/** One value of the newest water test, and the tank's value before it. null: never tested before. */
export interface ValueChange {
  name: string;
  before: number | null;
  after: number;
}

/** A rule whose level the newest water test changed. null: the rule had no result. */
export interface RuleChange {
  rule: string;
  before: Level | null;
  after: Level | null;
  reason: string;
}

/** What the newest water test changed in the status. */
export interface CheckIn {
  time: string;
  before: Level;
  after: Level;
  values: ValueChange[];
  rules: RuleChange[];
}

export interface Status {
  status: Level | null;
  checked: string | null;
  rules: RuleResult[];
  check_in: CheckIn | null;
  stage: Stage | null;
  settings: Record<string, number>;
}

export interface Task {
  id: string;
  date: string;
  slot: string;
  time: string | null;
  text: string;
  state: "open" | "complete" | "skip" | "missed";
  note: string | null;
  /** The day it was first due, when it rolled forward from an earlier day. */
  due: string | null;
  series_id: string | null;
  /** The owner fixed it in place: TankKeeper leaves it as it is. */
  pinned: boolean;
  /** The product and amount a dose task gives, or null for a to-do. Completing the task logs this dose. */
  dose: TaskDose | null;
}

/** A dose task's product and amount. Its text is the product name and amount. */
export interface TaskDose {
  product_id: string;
  /** The product's name, or null once the product is removed: the task can't be completed until it changes. */
  product: string | null;
  amount_ml: number;
}

/** What add_task and update_task take for a dose. */
export interface DoseArgs {
  product_id: string;
  amount_ml: number;
}

/**
 * A request to open the form that records a task: the Log's test or dose form, or the Overview's filter care form.
 * Saving the form completes the task. A new object for each request, so the same task can open the form again.
 */
export interface RecordRequest {
  readonly form: "test" | "dose" | "care";
  readonly taskId: string;
}

/** A repeating task. Its occurrences are the tasks with its id as series_id. */
export interface Series {
  id: string;
  start: string;
  slot: string;
  text: string;
  note: string;
  every_days: number | null;
  weekdays: string[];
  until: string | null;
  skipped: string[];
  /** The id of the repeating task this one follows, or null. */
  after: string | null;
  repeat: string;
  /** The dose each occurrence gives, or null for a to-do. */
  dose: TaskDose | null;
}

export interface Reminders {
  notify: string[];
  status_notify: string[];
  task_time: string;
  dose_time: string;
  resend_time: string;
}

export interface ClaudeSettings {
  agent: string | null;
  ai_task: string | null;
  review_on: string[];
  comments: boolean;
  daily_time: string | null;
  daily_cap: number;
  /** The agent the chat uses: the chosen one, or the only other agent when none is chosen. */
  chat_agent: string | null;
  model_note: string;
}

/** Auto top-up on TankKeeper Cloud: buy a pack of credits when they drop below a threshold. */
export interface CloudTopUp {
  on: boolean;
  below: number;
  /** The pack's price in dollars. */
  pack: number;
}

/** The TankKeeper Cloud account, as the tank's key reads it, with the choices the cloud offers. */
export interface CloudSettings {
  credits: number;
  spent_today: number;
  daily_cap: number;
  has_card: boolean;
  top_up: CloudTopUp & { declined_at: string | null };
  choices: {
    daily_cap: number[];
    top_up_below: number[];
    packs: { dollars: number; credits: number }[];
  };
}

/** A change to the daily credit limit or auto top-up. */
export interface CloudChange {
  daily_cap?: number;
  top_up?: CloudTopUp;
}

export interface Plan {
  start: string;
  end: string;
  tasks: Task[];
  series: Series[];
  reminders: Reminders;
}

/** A task an away period changed: the day it was on and the day it is on now. null is no task. */
export interface AwayChange {
  task_id: string;
  text: string;
  /** The day the task was on; null for a task the period added. */
  from: string | null;
  to: string | null;
  skipped: boolean;
}

/** Days nobody is home, from start to end, both away. */
export interface Away {
  id: string;
  start: string;
  end: string;
  note: string;
  last_home: string;
  first_back: string;
  tasks_changed: string[];
  changes: AwayChange[];
}

export interface AwayList {
  away: Away[];
  /** The id of the period today falls in. */
  away_today: string | null;
}

/** The period set_away would store, with its changes, from a preview. Nothing is saved. */
export interface AwayPreview {
  preview: true;
  summary: string;
  away: Away | null;
}

export interface LogEntry {
  id: string;
  kind: string;
  time: string;
  source?: string;
  values?: Record<string, number>;
  product?: string;
  amount_ml?: number;
  why?: string | null;
  notes?: string | null;
  /** A test: Claude's write-up of what the results mean and why they may have changed. */
  review?: string | null;
  tasks?: string[];
  water_litres?: number | null;
  water_change_percent?: number | null;
  /** A filter check: the filter's name, what was done and the flow seen. */
  filter?: string;
  summary?: string;
  flow?: string | null;
}

export interface Tank {
  name: string;
  volume_litres: number;
  dosing_volume_litres: number | null;
  temperature_c: number | null;
  notes: string;
  stage?: string | null;
}

export interface Water {
  source?: string | null;
  ph?: number | null;
  gh?: number | null;
  kh?: number | null;
  nitrate?: number | null;
  phosphate?: number | null;
  notes?: string;
}

export interface TankInfo {
  tank: Tank;
  water: Water | null;
  proposals_waiting: number;
}

export interface Light {
  id: string;
  entity_id: string;
  model: string;
  control: string;
  on: string;
  off: string;
  brightness_pct: number | null;
  ramp_minutes: number;
  today: { day: string; on: string; off: string };
  state: string | null;
  /** True until the light has an automation and helpers. Nothing is set then. */
  needs_helpers: boolean;
  /** What the helpers hold now. A value is null when its helper is missing or holds none. */
  schedule: LightSchedule | null;
  automation: { entity_id: string; state: string | null; id: string | null } | null;
  problem: boolean;
  /** Each problem in words. */
  problems: string[];
  on_periods: [string, string][];
}

export interface LightSchedule {
  on: string | null;
  off: string | null;
  brightness_pct: number | null;
  ramp_minutes: number | null;
}

export interface LightInfo {
  today: string;
  lights: Light[];
  next_change: { time: string } | null;
}

/** How often a care item is due: watch_days after it was last done it is due, act_days after it is late. */
export interface CareInterval {
  watch_days: number;
  act_days: number;
  note: string | null;
}

export type CareKind = "inspect" | "service" | "clean" | "replace";
export type FilterFlow = "normal" | "weaker" | "weak";
export type CareDue = "ok" | "due" | "late" | "held";

export interface FilterMedia {
  id: string;
  name: string;
  kind: "mechanical" | "chemical" | "biological" | "other";
  clean: CareInterval | null;
  replace: CareInterval | null;
  cleaned: string | null;
  replaced: string | null;
}

/** A part outside the canister, such as a spray bar, intake strainer or hose, cleaned now and then. */
export interface FilterFitting {
  id: string;
  name: string;
  clean: CareInterval | null;
  cleaned: string | null;
}

/** One care trigger of a filter, one of its media or one of its fittings, and when it is next due. */
export interface CareItem {
  filter_id: string;
  media_id: string | null;
  fitting_id: string | null;
  name: string;
  care: CareKind;
  text: string;
  last: string;
  due_on: string;
  late_on: string;
  /** Days since it was last done. */
  days: number;
  watch_days: number;
  act_days: number;
  note: string | null;
  due: CareDue;
}

export interface TankFilter {
  id: string;
  name: string;
  type: string;
  set_up: string;
  flow_lph: number | null;
  inspect: CareInterval | null;
  service: CareInterval | null;
  inspected: string | null;
  serviced: string | null;
  flow: FilterFlow | null;
  media: FilterMedia[];
  fittings: FilterFitting[];
  notes: string;
  removed: string | null;
  /** Soonest due first. */
  care: CareItem[];
}

export interface FilterInfo {
  today: string;
  cycling: boolean;
  filters: TankFilter[];
}

/** Where a search found its words: snippet[start:end] is the match. index is the message's, for a message. */
export interface SearchMatch {
  field: "message" | "title" | "summary";
  index: number | null;
  role: string | null;
  snippet: string;
  start: number;
  end: number;
}

export interface Conversation {
  id: string;
  source: string;
  started: string;
  updated: string;
  title: string;
  /** The title, or the first thing the owner said when there is none. */
  name: string;
  summary: string;
  /** Only in search results. */
  match?: SearchMatch;
}

/** What the first delete_conversation call answers: what goes, and the code that confirms it. */
export interface DeleteAsked {
  conversation_id: string;
  name: string;
  messages: number;
  changes: number;
  code: string;
}

export interface ConversationDetail extends Conversation {
  messages: { role: string; text: string }[];
  changes: HistoryEntry[];
}

export interface Note {
  id: string;
  kind: "question" | "assumption";
  topic: string;
  text: string;
  how_to_resolve: string;
}

export interface Decision {
  number: number;
  title: string;
  date: string;
  status: string;
  replaced_by: number | null;
}

export interface DecisionDetail extends Decision {
  decision: string;
  why: string;
  open: string[];
  replaces: number[];
}

export interface Review {
  id: string;
  time: string;
  triggers: string[];
  level: string;
  result: string;
  asked: boolean;
  comment: string | null;
  note: string | null;
  proposal_ids: string[];
  applied_ids: string[];
  /** The test Claude wrote up, when a test started the review. */
  test_id?: string | null;
}

export interface PhotoCheck {
  id: string;
  time: string;
  reason: "daily" | "test" | "manual" | "chat" | "area" | "thorough";
  content_type: string | null;
  asked: boolean;
  summary: string | null;
  issue: boolean;
  suggestion: string | null;
  seen: Record<string, string>;
  note: string | null;
  state: "open" | "dismissed" | "accepted" | "rejected" | null;
  proposal_ids: string[];
  photo_url: string | null;
  embed: string | null;
  area: { x: number; y: number; width: number; height: number } | null;
  question: string | null;
  tiles: number;
  trend: string | null;
  trends: Record<string, Trend>;
  trend_days: number;
  statuses: Record<string, AreaStatus>;
}

/** How an area changed since the recent photo checks. */
export type Trend = "better" | "same" | "worse";

/** How an area looks in a photo: good, with a problem, or out of view. */
export type AreaStatus = "good" | "problem" | "unseen";

export interface CameraInfo {
  camera: string | null;
  check_time: string | null;
  after_test: boolean;
  alerts: boolean;
  keep_days: number;
  check_plants: boolean;
  check_fish: boolean;
  thorough_days: string[];
  latest: PhotoCheck | null;
  open: PhotoCheck[];
}

export type MealAnchor = "light_on" | "light_off";
export type MealOutcome = "eaten" | "food_left" | "skipped";

export interface Meal {
  anchor: MealAnchor;
  offset_minutes: number;
  food: string;
  amount: string;
}

export interface MealToday {
  meal: number;
  time: string;
  food: string;
  amount: string;
  outcome: MealOutcome | null;
}

export interface FeedingSigns {
  too_much: boolean;
  nitrate_per_day: number | null;
  nitrate_since: string | null;
  food_left: number;
  reasons: string[];
  action: string | null;
}

export interface FeedingInfo {
  enabled: boolean;
  meals: Meal[];
  fast_days: string[];
  rise_watch: number;
  food_left_watch: number;
  today: string;
  meals_today: MealToday[];
  signs: FeedingSigns;
}

/** What record_test answers: the new test's log id, the status, and what the test changed (null for a tap or older test). */
export interface RecordedTest {
  record_id: string;
  history_id: string;
  status: Status;
  check_in: CheckIn | null;
}
