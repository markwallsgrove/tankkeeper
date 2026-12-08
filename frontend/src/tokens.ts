import { css } from "lit";

/** TankKeeper's design tokens (docs/design/philosophy.md), set on the panel so every view inherits them. */
export const tokens = css`
  :host {
    --tk-space-1: 4px;
    --tk-space-2: 8px;
    --tk-space-3: 12px;
    --tk-space-4: 16px;
    --tk-space-5: 24px;
    --tk-space-6: 32px;
    --tk-space-7: 48px;
    --tk-type-display: 600 36px / 1.1 var(--ha-font-family-body, Roboto, system-ui, sans-serif);
    --tk-type-title: 600 28px / 1.2 var(--ha-font-family-body, Roboto, system-ui, sans-serif);
    --tk-type-section: 600 20px / 1.3 var(--ha-font-family-body, Roboto, system-ui, sans-serif);
    --tk-type-body: 400 16px / 1.5 var(--ha-font-family-body, Roboto, system-ui, sans-serif);
    --tk-type-label: 500 14px / 1.4 var(--ha-font-family-body, Roboto, system-ui, sans-serif);
    --tk-type-meta: 400 13px / 1.4 var(--ha-font-family-body, Roboto, system-ui, sans-serif);
    --tk-radius-card: 12px;
    --tk-radius-control: 8px;
    --tk-accent: #0f9fa8;
    --tk-accent-text: #0a747c;
    --tk-on-accent: #ffffff;
    --tk-accent-tint: #e3f5f6;
    --tk-ok: #18783a;
    --tk-ok-tint: #e6f4ea;
    --tk-watch: #9a5800;
    --tk-watch-tint: #fff3e0;
    --tk-act: #c5221f;
    --tk-act-tint: #fdecea;
    --tk-away-a: #f3f3f3;
    --tk-away-b: #ececec;
  }
  :host([dark]) {
    --tk-accent: #3cc4cc;
    --tk-accent-text: #5fd3da;
    --tk-on-accent: #06282a;
    --tk-accent-tint: #12393c;
    --tk-ok: #5cc27a;
    --tk-ok-tint: #173322;
    --tk-watch: #f0a43a;
    --tk-watch-tint: #3a2a12;
    --tk-act: #f28b82;
    --tk-act-tint: #3d1a19;
    --tk-away-a: #262626;
    --tk-away-b: #2f2f2f;
  }
`;
