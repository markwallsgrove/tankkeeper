import { css, html, nothing, type TemplateResult } from "lit";
import type { TankkeeperApi } from "../api";
import { TkView, shared } from "../base";
import {
  CHECK,
  CLOSE,
  DELETE,
  EXPAND,
  COLLAPSE,
  PENCIL,
  PLUS,
  SKIP,
  iconButton,
  textButton,
} from "../buttons";
import type { Field, FeedingInfo, Meal, MealOutcome, MealToday, Values } from "../types";

export const OUTCOMES: Record<MealOutcome, string> = {
  eaten: "Fed",
  food_left: "Fed · food left",
  skipped: "Skipped",
};

const ANCHORS = { light_on: "light on", light_off: "light off" };

const MEAL_FIELDS: Field[] = [
  { name: "food", label: "Food", type: "text", required: true },
  { name: "amount", label: "Amount", type: "text" },
  { name: "anchor", label: "Timed from", type: "select", options: ["light_on", "light_off"] },
  { name: "offset_minutes", label: "Minutes after (negative: before)", type: "number", step: "1" },
];

const SETTINGS_FIELDS: Field[] = [
  { name: "fast_days", label: "Fast days: no reminders", type: "weekdays" },
  {
    name: "rise_watch",
    label: "Watch when nitrate rises over (ppm a day)",
    type: "number",
    step: "0.1",
  },
  {
    name: "food_left_watch",
    label: 'Watch after this many "Food left" in 7 days',
    type: "number",
    step: "1",
  },
];

const NEW_MEAL: Meal = { anchor: "light_on", offset_minutes: 30, food: "", amount: "" };

/** When a meal comes, from the light: "30 min after light on". */
export function mealWhen(meal: Meal): string {
  const minutes = Math.abs(meal.offset_minutes);
  if (minutes === 0) return `At ${ANCHORS[meal.anchor]}`;
  return `${String(minutes)} min ${meal.offset_minutes > 0 ? "after" : "before"} ${ANCHORS[meal.anchor]}`;
}

/**
 * Feeding: off while the tank has no fish; on, today's meals with Fed, Food left and Skip, the signs of too much food,
 * and the meals, fast days and limits.
 */
export class TkFeeding extends TkView {
  static override properties = {
    ...TkView.properties,
    stamp: { type: Number },
    info: { state: true },
    editing: { state: true },
  };

  static override styles = [
    shared,
    css`
      .head {
        display: flex;
        flex-wrap: wrap;
        gap: var(--tk-space-3);
        align-items: center;
        justify-content: space-between;
      }
      .head h2 {
        margin: 0;
      }
      ul {
        list-style: none;
        margin: var(--tk-space-3) 0;
        padding: 0;
      }
      li {
        display: flex;
        flex-wrap: wrap;
        gap: var(--tk-space-3);
        align-items: center;
        padding: var(--tk-space-2) 0;
        border-top: 1px solid var(--divider-color);
      }
      li:first-child {
        border-top: none;
      }
      .time {
        font-variant-numeric: tabular-nums;
        min-width: 3.5em;
      }
      .what {
        flex: 1 1 12em;
      }
      .chip {
        display: inline-block;
        padding: 2px var(--tk-space-3);
        border-radius: 999px;
        font: var(--tk-type-label);
        color: var(--secondary-text-color);
        background: var(--secondary-background-color);
      }
      .chip.watch,
      .signs {
        color: var(--tk-watch);
        background: var(--tk-watch-tint);
      }
      .signs {
        padding: var(--tk-space-3);
        border-radius: 8px;
      }
      .signs p {
        margin: 0 0 var(--tk-space-2);
      }
    `,
  ];

  declare stamp: number;
  declare info: FeedingInfo | undefined;
  /** Whether the meals, fast days and limits are open. */
  declare editing: boolean;

  constructor() {
    super();
    this.stamp = 0;
    this.info = undefined;
    this.editing = false;
  }

  protected override reloadOn(): string[] {
    return ["api", "stamp"];
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const info = await api.call<FeedingInfo>("get_feeding");
    return () => {
      this.info = info;
    };
  }

  private async act(action: (api: TankkeeperApi) => Promise<unknown>): Promise<boolean> {
    const done = await this.run(action);
    if (done) this.changed();
    return done;
  }

  private setFeeding(args: Values): Promise<boolean> {
    return this.act((api) => api.call("set_feeding", args));
  }

  private saveMeals(meals: Meal[]): Promise<boolean> {
    return this.setFeeding({ meals });
  }

  private renderMeal(meal: MealToday): TemplateResult {
    const record = (outcome: MealOutcome): Promise<boolean> =>
      this.act((api) => api.call("record_feed", { meal: meal.meal, outcome }));
    return html`<li data-meal=${String(meal.meal)}>
      <strong class="time">${meal.time}</strong>
      <span class="what">${meal.amount ? `${meal.food}, ${meal.amount}` : meal.food}</span>
      ${
        meal.outcome === null
          ? html`<span class="row">
              ${textButton({ icon: CHECK, label: "Fed", className: "eaten", disabled: this.busy, onClick: () => void record("eaten") })}
              ${textButton({ icon: CLOSE, label: "Food left", className: "food_left", disabled: this.busy, onClick: () => void record("food_left") })}
              ${textButton({ icon: SKIP, label: "Skip", className: "skipped", disabled: this.busy, onClick: () => void record("skipped") })}
            </span>`
          : html`<span class="muted outcome">${OUTCOMES[meal.outcome]}</span>`
      }
    </li>`;
  }

  private renderSigns(info: FeedingInfo): TemplateResult | typeof nothing {
    if (!info.signs.too_much) return nothing;
    return html`<div class="signs">
      ${info.signs.reasons.map((reason) => html`<p>${reason}</p>`)}
      ${info.signs.action === null ? nothing : html`<p><strong>${info.signs.action}</strong></p>`}
    </div>`;
  }

  private renderSettings(info: FeedingInfo): TemplateResult {
    const meals = info.meals;
    return html`<div class="settings">
      <h3>Meals</h3>
      <ul class="meals">
        ${meals.map(
          (meal, index) =>
            html`<li data-edit=${String(index)}>
              <span class="what">
                <strong>${meal.food}</strong>${meal.amount ? `, ${meal.amount}` : ""}
                <span class="muted">· ${mealWhen(meal)}</span>
              </span>
              ${iconButton({
                icon: PENCIL,
                label: "Change meal",
                className: "edit",
                onClick: () => {
                  this.openDialog(`meal-${String(index)}`);
                },
              })}
              ${iconButton({
                icon: DELETE,
                label: "Remove meal",
                className: "remove",
                disabled: this.busy || meals.length === 1,
                onClick: () => void this.saveMeals(meals.filter((_, other) => other !== index)),
              })}
            </li>`,
        )}
      </ul>
      <div class="row">
        ${textButton({
          icon: PLUS,
          label: "Add meal",
          className: "add",
          disabled: meals.length >= 6,
          onClick: () => {
            this.openDialog("meal-new");
          },
        })}
        ${textButton({
          icon: PENCIL,
          label: "Fast days and limits",
          className: "limits",
          onClick: () => {
            this.openDialog("limits");
          },
        })}
        ${textButton({ icon: CLOSE, label: "Turn off", className: "off", disabled: this.busy, onClick: () => void this.setFeeding({ enabled: false }) })}
      </div>
      ${meals.map((meal, index) =>
        this.formDialog({
          key: `meal-${String(index)}`,
          className: "meal",
          heading: "Change meal",
          fields: MEAL_FIELDS,
          values: meal,
          save: (values) =>
            this.saveMeals(
              meals.map((other, at) => (at === index ? { ...other, ...values } : other)),
            ),
        }),
      )}
      ${this.formDialog({
        key: "meal-new",
        className: "meal",
        heading: "Add meal",
        fields: MEAL_FIELDS,
        values: NEW_MEAL,
        submitLabel: "Add",
        submitIcon: PLUS,
        save: (values) => this.saveMeals([...meals, { ...NEW_MEAL, ...values }]),
      })}
      ${this.formDialog({
        key: "limits",
        className: "limits",
        heading: "Fast days and limits",
        fields: SETTINGS_FIELDS,
        values: info,
        save: (values) =>
          Object.keys(values).length === 0 ? Promise.resolve(true) : this.setFeeding(values),
      })}
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    const info = this.info;
    if (info === undefined) return this.renderError();
    if (!info.enabled) {
      return html`<section id="feeding">
        <div class="head">
          <h2>Feeding <span class="chip">Off</span></h2>
          ${textButton({ icon: CHECK, label: "Turn on", className: "on", primary: true, disabled: this.busy, onClick: () => void this.setFeeding({ enabled: true }) })}
        </div>
        <p class="muted">No fish in the tank. No reminders are sent.</p>
        ${this.renderError()}
      </section>`;
    }
    return html`<section id="feeding">
      <div class="head">
        <h2>
          Feeding ${info.signs.too_much ? html`<span class="chip watch">Feed less</span>` : nothing}
        </h2>
        ${textButton({
          icon: this.editing ? COLLAPSE : EXPAND,
          label: "Meals and limits",
          className: "toggle",
          expanded: this.editing,
          onClick: () => {
            this.editing = !this.editing;
          },
        })}
      </div>
      ${
        info.meals_today.length === 0
          ? html`<p class="muted">
              No meals today: a fast day, or no light schedule to time them from.
            </p>`
          : html`<ul class="today">
              ${info.meals_today.map((meal) => this.renderMeal(meal))}
            </ul>`
      }
      ${this.renderSigns(info)} ${this.renderError()}
      ${this.editing ? this.renderSettings(info) : nothing}
    </section>`;
  }
}

customElements.define("tk-feeding", TkFeeding);
