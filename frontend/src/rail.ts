import { css } from "lit";

/** A rail of days: each day a heading, each item a time, an icon in a circle on the line, and its text. */
export const railStyles = css`
  ol.rail {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li.day {
    position: relative;
    border: none;
    padding: 0;
  }
  .day::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(48px + var(--tk-space-3, 12px) + 17px);
    width: 2px;
    background: var(--divider-color);
  }
  .day h3 {
    position: relative;
    margin: 0;
    padding: var(--tk-space-3, 12px) 0 var(--tk-space-2, 8px)
      calc(48px + 36px + 2 * var(--tk-space-3, 12px));
    font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
    font-weight: 600;
  }
  .day.today h3 {
    color: var(--tk-accent-text, var(--primary-color));
  }
  .day li {
    border: none;
    padding: 0;
  }
  .item {
    position: relative;
    display: grid;
    grid-template-columns: 48px 36px minmax(0, 1fr) auto;
    column-gap: var(--tk-space-3, 12px);
    align-items: start;
    padding-bottom: var(--tk-space-3, 12px);
  }
  .item .time {
    padding-top: 9px;
    text-align: right;
    color: var(--secondary-text-color);
    font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
    font-variant-numeric: tabular-nums;
  }
  .dot {
    box-sizing: border-box;
    width: 36px;
    height: 36px;
    border-radius: 999px;
    border: 2px solid var(--divider-color);
    background: var(--ha-card-background, var(--card-background-color, #fff));
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .dot.dose {
    color: var(--tk-accent-text, var(--primary-color));
  }
  .dot.test {
    color: var(--tk-watch, var(--warning-color));
  }
  .dot.task {
    color: var(--secondary-text-color);
  }
  .dot svg.icon {
    width: 20px;
    height: 20px;
  }
  .body {
    min-width: 0;
    padding-top: 6px;
  }
  .name {
    font: var(--tk-type-body, 400 16px / 1.5 sans-serif);
    overflow-wrap: anywhere;
  }
  .dot img {
    width: 100%;
    height: 100%;
    border-radius: 999px;
    object-fit: cover;
  }
  .detail {
    color: var(--secondary-text-color);
    font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
    overflow-wrap: anywhere;
  }
  .state {
    display: inline-block;
    margin-top: 2px;
    padding: 0 var(--tk-space-2, 8px);
    border-radius: 999px;
    font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
    color: var(--tk-ok, var(--success-color));
    background: var(--tk-ok-tint, transparent);
  }
`;
