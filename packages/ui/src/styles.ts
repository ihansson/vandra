/**
 * The base and component styles, as a string for a `<style>` tag. Every
 * rule is under `.vs-root` and in a cascade layer (`vandra.base`,
 * `vandra.components`), so a project's own unlayered CSS wins without
 * `!important`. Colours are semantic tokens only; `test/styles.test.ts`
 * fails on a raw colour here.
 */
export const BASE_CSS = /* css */ `
@layer vandra.base {
.vs-root {
  color: var(--vs-text); background: var(--vs-bg);
  font-family: var(--vs-font); font-size: var(--vs-text-md); line-height: var(--vs-line-height);
  -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
  accent-color: var(--vs-accent);
}
.vs-root *, .vs-root *::before, .vs-root *::after { box-sizing: border-box; }
.vs-root :where(h1, h2, h3, h4, p, ul, ol, figure, blockquote) { margin: 0; }
.vs-root :where(h1) { font-size: var(--vs-text-xl); font-weight: 600; line-height: 1.25; }
.vs-root :where(h2) { font-size: var(--vs-text-lg); font-weight: 600; line-height: 1.3; }
.vs-root :where(h3) { font-size: var(--vs-text-md); font-weight: 600; }
.vs-root :where(a) { color: var(--vs-text); text-decoration: underline; text-underline-offset: 2px; text-decoration-color: var(--vs-border-strong); }
.vs-root :where(a:hover) { text-decoration-color: currentColor; }
.vs-root :where(button, input, select, textarea) { font: inherit; color: inherit; }
.vs-root :where(code, kbd, pre, samp) { font-family: var(--vs-font-mono); font-size: 0.92em; }
.vs-root :where(::selection) { background: var(--vs-selected); color: var(--vs-text); }
.vs-root :focus-visible {
  outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: 1px;
}
.vs-root ::placeholder { color: var(--vs-text-faint); opacity: 1; }
.vs-portal { position: relative; z-index: var(--vs-z-overlay); }
.vs-visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.vs-icon-svg { flex: none; display: block; }
.vs-mono { font-family: var(--vs-font-mono); }
@media (prefers-reduced-motion: reduce) { .vs-root *, .vs-root *::before, .vs-root *::after { transition-duration: 0s !important; animation-duration: 0s !important; } }
}
`

export const COMPONENT_CSS_ONLY = /* css */ `
@layer vandra.components {
/* Buttons */
.vs-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: var(--vs-space-2);
  height: var(--vs-control-h); min-width: 24px; padding: 0 var(--vs-space-3);
  border: 1px solid var(--vs-border-strong); border-radius: var(--vs-radius-md);
  background: var(--vs-surface-raised); color: var(--vs-text); font-weight: 500;
  white-space: nowrap; cursor: pointer; text-decoration: none; user-select: none;
  transition: background-color var(--vs-duration), border-color var(--vs-duration);
}
.vs-btn:hover:not(:disabled) { background: var(--vs-hover); }
.vs-btn:active:not(:disabled), .vs-btn[data-popup-open] { background: var(--vs-active); }
.vs-btn:disabled { cursor: default; color: var(--vs-text-faint); border-color: var(--vs-border); background: var(--vs-surface); }
.vs-btn[data-busy] { cursor: progress; }
.vs-btn-primary { background: var(--vs-accent); border-color: var(--vs-accent); color: var(--vs-text-on-accent); }
.vs-btn-primary:hover:not(:disabled) { background: var(--vs-accent-hover); border-color: var(--vs-accent-hover); }
.vs-btn-primary:active:not(:disabled) { background: var(--vs-accent-hover); }
.vs-btn-quiet { border-color: transparent; background: transparent; }
.vs-btn-quiet:disabled { background: transparent; border-color: transparent; }
.vs-btn-danger { background: var(--vs-danger); border-color: var(--vs-danger); color: var(--vs-text-on-accent); }
.vs-btn-danger:hover:not(:disabled) { background: var(--vs-danger-text); border-color: var(--vs-danger-text); }
.vs-btn-sm { height: var(--vs-control-h-sm); padding: 0 var(--vs-space-2); font-size: var(--vs-text-sm); }
.vs-icon-btn { width: var(--vs-control-h); padding: 0; }
.vs-icon-btn.vs-btn-sm { width: var(--vs-control-h-sm); }

/* Text and small things */
.vs-kbd {
  display: inline-flex; align-items: center; height: 18px; padding: 0 5px; border-radius: var(--vs-radius-sm);
  border: 1px solid var(--vs-border); background: var(--vs-surface-sunken); color: var(--vs-text-muted);
  font-family: var(--vs-font); font-size: var(--vs-text-xs); font-weight: 500; white-space: nowrap;
}
.vs-kbd-inverse { background: transparent; color: inherit; border-color: currentColor; opacity: .8; }
.vs-badge {
  display: inline-flex; align-items: center; gap: var(--vs-space-1); height: 20px; padding: 0 var(--vs-space-2);
  border-radius: var(--vs-radius-sm); border: 1px solid var(--vs-border); white-space: nowrap;
  font-size: var(--vs-text-xs); font-weight: 500; background: var(--vs-surface-sunken); color: var(--vs-text-muted);
}
.vs-badge-danger { background: var(--vs-danger-bg); border-color: var(--vs-danger-border); color: var(--vs-danger-text); }
.vs-badge-warn { background: var(--vs-warn-bg); border-color: var(--vs-warn-border); color: var(--vs-warn-text); }
.vs-badge-ok { background: var(--vs-ok-bg); border-color: var(--vs-ok-border); color: var(--vs-ok-text); }
.vs-badge-info { background: var(--vs-info-bg); border-color: var(--vs-info-border); color: var(--vs-info-text); }
.vs-count {
  display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 5px; box-sizing: border-box;
  border-radius: 9px; border: 1px solid transparent; background: var(--vs-hover); color: var(--vs-text-muted);
  font-size: var(--vs-text-xs); font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1;
}
.vs-count-danger { background: var(--vs-danger-bg); border-color: var(--vs-danger-border); color: var(--vs-danger-text); }
.vs-status { display: inline-flex; align-items: center; gap: var(--vs-space-2); white-space: nowrap; }
.vs-status-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.vs-status-draft { border: 2px solid var(--vs-state-draft); background: transparent; }
.vs-status-changed { background: var(--vs-state-changed); }
.vs-status-published { background: var(--vs-state-published); }
.vs-avatar {
  display: inline-flex; align-items: center; justify-content: center; flex: none; overflow: hidden; border-radius: 50%;
  background: var(--vs-hover); border: 1px solid var(--vs-border-strong); color: var(--vs-text);
  font-size: var(--vs-text-xs); font-weight: 600;
}
.vs-avatar img { width: 100%; height: 100%; object-fit: cover; }
.vs-skeleton { display: inline-block; border-radius: var(--vs-radius-sm); background: var(--vs-hover); animation: vs-pulse 1.4s ease-in-out infinite; }
@keyframes vs-pulse { 50% { opacity: .5; } }

/* Banner and empty state */
.vs-banner {
  display: flex; gap: var(--vs-space-3); align-items: flex-start; padding: var(--vs-space-3) var(--vs-pane-pad);
  border: 1px solid var(--vs-info-border); border-radius: var(--vs-radius-md); background: var(--vs-info-bg); color: var(--vs-info-text);
}
.vs-banner > .vs-icon-svg { margin-top: 2px; }
.vs-banner-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: var(--vs-space-1); }
.vs-banner-title { font-weight: 600; }
.vs-banner-actions { display: flex; flex-wrap: wrap; gap: var(--vs-space-2); margin-top: var(--vs-space-2); }
.vs-banner-danger { background: var(--vs-danger-bg); border-color: var(--vs-danger-border); color: var(--vs-danger-text); }
.vs-banner-warn { background: var(--vs-warn-bg); border-color: var(--vs-warn-border); color: var(--vs-warn-text); }
.vs-banner-ok { background: var(--vs-ok-bg); border-color: var(--vs-ok-border); color: var(--vs-ok-text); }
.vs-banner :where(.vs-banner-body) > :where(:not(.vs-banner-title)) { color: var(--vs-text); }
.vs-empty-state {
  display: flex; flex-direction: column; align-items: center; gap: var(--vs-space-2); padding: var(--vs-space-8) var(--vs-space-4);
  text-align: center; color: var(--vs-text-muted);
}
.vs-empty-title { color: var(--vs-text); font-weight: 600; }
.vs-empty-text { max-width: 32rem; }

/* Lists, panes, toolbars */
.vs-toolbar { display: flex; align-items: center; gap: var(--vs-space-1); flex-wrap: wrap; }
.vs-list-row {
  display: flex; align-items: center; gap: var(--vs-space-2); width: 100%; min-height: var(--vs-row-h);
  padding: 0 var(--vs-pane-pad); border: 0; background: transparent; color: var(--vs-text);
  text-align: start; text-decoration: none; cursor: default; font: inherit;
}
:where(a, button).vs-list-row, .vs-tree-item { cursor: pointer; }
:where(a, button).vs-list-row:hover, .vs-tree-item:hover { background: var(--vs-hover); }
.vs-list-row:focus-visible { outline-offset: -2px; }
.vs-list-row-2 { min-height: var(--vs-row-h-2); }
.vs-selected, .vs-list-row.vs-selected:hover { background: var(--vs-selected); }
.vs-list-row.vs-selected .vs-row-title { font-weight: 500; }
.vs-row-leading, .vs-row-trailing { display: inline-flex; align-items: center; gap: var(--vs-space-2); flex: none; }
.vs-row-trailing { color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vs-row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.vs-row-title, .vs-row-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vs-row-meta { color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vs-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; height: 100%; background: var(--vs-surface); }
.vs-pane-head {
  display: flex; align-items: center; gap: var(--vs-space-2); flex: none;
  height: calc(var(--vs-control-h) + var(--vs-space-2)); padding: 0 var(--vs-space-2) 0 var(--vs-pane-pad);
  border-bottom: 1px solid var(--vs-border);
}
.vs-pane-title { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vs-pane-actions { display: flex; align-items: center; gap: var(--vs-space-1); }
.vs-pane-body { flex: 1; min-height: 0; overflow: auto; }
.vs-pane-group { display: flex; height: 100%; min-height: 0; }
.vs-pane-slot { position: relative; flex: none; display: flex; min-width: 0; border-right: 1px solid var(--vs-border); }
.vs-pane-slot[data-collapsed] { width: auto; }
.vs-pane-slot-inner[hidden] { display: none; }
.vs-pane-strip { display: flex; flex-direction: column; align-items: center; gap: var(--vs-space-2); width: calc(var(--vs-control-h) + var(--vs-space-1));
  padding: var(--vs-space-2) 0; border: 0; background: var(--vs-surface); color: var(--vs-text-muted); cursor: pointer; font: inherit; }
.vs-pane-strip:hover { background: var(--vs-hover); color: var(--vs-text); }
.vs-pane-strip:focus-visible { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: calc(-1 * var(--vs-focus-width)); }
.vs-pane-strip > svg { flex: none; transform: scaleX(-1); }
.vs-pane-strip-title { writing-mode: vertical-rl; font-size: var(--vs-text-sm); white-space: nowrap; overflow: hidden; }
.vs-pane-slot-inner { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
.vs-pane-main { flex: 1; min-width: 0; display: flex; position: relative; }
.vs-pane-main-part { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; overflow: auto; }
.vs-pane-split { border-left: 1px solid var(--vs-border); }
.vs-splitter { position: absolute; top: 0; bottom: 0; right: -4px; width: 8px; cursor: col-resize; z-index: 2; touch-action: none; }
.vs-pane-main > .vs-splitter { position: relative; right: auto; margin: 0 -4px; flex: none; }
.vs-splitter:hover { background: linear-gradient(to right, transparent 3px, var(--vs-border-strong) 3px, var(--vs-border-strong) 5px, transparent 5px); }
.vs-splitter:focus-visible { background: linear-gradient(to right, transparent 2px, var(--vs-focus) 2px, var(--vs-focus) 6px, transparent 6px); outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: -1px; }
.vs-scroll { position: relative; overflow: hidden; }
.vs-scroll-viewport { height: 100%; overscroll-behavior: contain; }
.vs-scrollbar { display: flex; width: 8px; padding: 2px; }
.vs-scroll-thumb { flex: 1; border-radius: 4px; background: var(--vs-border-strong); }
.vs-tree-twisty { display: inline-flex; width: 16px; flex: none; color: var(--vs-text-muted); }

/* Tabs */
.vs-tab-list { position: relative; display: flex; gap: var(--vs-space-4); border-bottom: 1px solid var(--vs-border); padding: 0 var(--vs-pane-pad); overflow-x: auto; }
.vs-tab {
  position: relative; display: inline-flex; align-items: center; gap: var(--vs-space-1); height: var(--vs-control-h);
  padding: 0; border: 0; background: none; color: var(--vs-text-muted); cursor: pointer; white-space: nowrap;
}
.vs-tab:hover { color: var(--vs-text); }
.vs-tab[data-active], .vs-tab[aria-selected="true"] { color: var(--vs-text); font-weight: 500; }
.vs-tab[data-active]::after, .vs-tab[aria-selected="true"]::after { content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; background: var(--vs-text); }
.vs-tab:focus-visible { outline-offset: 2px; }


/* Form */
.vs-field { display: flex; flex-direction: column; gap: var(--vs-space-1); min-width: 0; }
.vs-field-label-row { display: flex; align-items: baseline; gap: var(--vs-space-2); min-height: 18px; }
.vs-field-label { font-weight: 500; }
.vs-field-required { color: var(--vs-danger-text); margin-inline-start: 2px; }
.vs-field-hint { color: var(--vs-text-muted); font-size: var(--vs-text-sm); flex: 1; min-width: 0; }
.vs-field-actions { margin-inline-start: auto; display: inline-flex; gap: var(--vs-space-1); }
.vs-field-help { color: var(--vs-text-muted); font-size: var(--vs-text-sm); margin: 0; }
/* A checkbox or switch before its label, on a line as tall as a control. */
.vs-field-inline-row { display: flex; align-items: center; gap: var(--vs-space-2); min-height: var(--vs-control-h); }
.vs-field-inline .vs-field-label { cursor: pointer; }
.vs-field-inline .vs-field-help { padding-inline-start: calc(16px + var(--vs-space-2)); }
.vs-field-inline:has(.vs-switch) .vs-field-help { padding-inline-start: calc(28px + var(--vs-space-2)); }
.vs-field-spacer { display: none; }
.vs-field-group > .vs-field-half.vs-field-inline > .vs-field-spacer { display: flex; }
@container (max-width: 480px) { .vs-field-group > .vs-field-half.vs-field-inline > .vs-field-spacer { display: none; } }
.vs-field-errors { list-style: none; margin: 0; padding: 0; color: var(--vs-danger-text); font-size: var(--vs-text-sm); }
.vs-field-errors li { display: flex; gap: var(--vs-space-1); align-items: flex-start; }
.vs-field-errors .vs-icon-svg { margin-top: 1px; width: 14px; height: 14px; }
.vs-field-group { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--vs-field-gap); container-type: inline-size; }
.vs-field-group > * { grid-column: 1 / -1; }
.vs-field-group > .vs-field-half { grid-column: auto; }
@container (max-width: 480px) { .vs-field-group > .vs-field-half { grid-column: 1 / -1; } }
.vs-fieldset { border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); padding: var(--vs-space-3) var(--vs-pane-pad); margin: 0; min-width: 0; display: flex; flex-direction: column; gap: var(--vs-field-gap); }
.vs-fieldset-legend { font-weight: 600; padding: 0 var(--vs-space-1); }
.vs-input {
  display: flex; align-items: center; width: 100%; min-height: var(--vs-control-h); padding: 0 var(--vs-space-2);
  border: 1px solid var(--vs-border-strong); border-radius: var(--vs-radius-md);
  background: var(--vs-field); color: var(--vs-text);
  transition: border-color var(--vs-duration);
}
.vs-input:hover:not(:disabled, [readonly], [data-readonly]) { border-color: var(--vs-text-faint); }
/* The browser's own clear button on a search input is drawn in its key colour; this one is a cross in the muted text colour. */
.vs-input[type="search"]::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; width: 10px; height: 10px; margin-inline-start: var(--vs-space-1); cursor: pointer;
  color: var(--vs-text-muted);
  background: linear-gradient(45deg, transparent calc(50% - .75px), currentColor calc(50% - .75px) calc(50% + .75px), transparent calc(50% + .75px)),
    linear-gradient(-45deg, transparent calc(50% - .75px), currentColor calc(50% - .75px) calc(50% + .75px), transparent calc(50% + .75px)); }
.vs-input[type="search"]::-webkit-search-cancel-button:hover { color: var(--vs-text); }
.vs-input:focus-visible, .vs-input:focus-within:has(:focus-visible) { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: -1px; }
.vs-input:disabled, .vs-input[data-disabled] { color: var(--vs-text-faint); background: var(--vs-surface); border-color: var(--vs-border); }
/* Read-only keeps the text at full contrast, so it can be read and copied, but drops the field colour that says "type here". */
.vs-input[readonly], .vs-input[data-readonly] { background: var(--vs-surface); border-color: var(--vs-border); border-style: dashed; cursor: default; }
.vs-input[aria-invalid="true"], .vs-field-invalid .vs-input { border-color: var(--vs-danger); }
.vs-textarea { padding: var(--vs-space-1) var(--vs-space-2); min-height: calc(var(--vs-control-h) * 2); resize: vertical; field-sizing: content; max-height: 24rem; }
.vs-date { display: flex; flex-direction: column; gap: var(--vs-space-1); min-width: 0; }
.vs-date-box { padding: 0; gap: 0; }
.vs-date-box[data-invalid] { border-color: var(--vs-danger); }
.vs-date-box[data-disabled] { color: var(--vs-text-faint); background: var(--vs-surface); border-color: var(--vs-border); }
.vs-date-text { flex: 1 1 8rem; min-width: 0; height: calc(var(--vs-control-h) - 2px); padding: 0 var(--vs-space-2); border: 0; background: transparent; outline: none; }
.vs-date-clock { flex: 0 1 6.5rem; }
.vs-date-gap { flex: none; width: 1px; align-self: stretch; margin: var(--vs-space-1) 0; background: var(--vs-border); }
.vs-date-button {
  display: inline-flex; align-items: center; justify-content: center; flex: none; width: calc(var(--vs-control-h) - 2px); height: calc(var(--vs-control-h) - 2px);
  border: 0; border-radius: 0 var(--vs-radius-md) var(--vs-radius-md) 0; background: transparent; color: var(--vs-text-muted); cursor: pointer;
}
.vs-date-button:hover:not(:disabled), .vs-date-button[data-popup-open] { color: var(--vs-text); background: var(--vs-hover); }
.vs-date-button:disabled { cursor: default; color: var(--vs-text-faint); }
.vs-date-button:focus-visible { outline-offset: -2px; }
.vs-date-note { margin: 0; color: var(--vs-danger-text); font-size: var(--vs-text-sm); }
.vs-calendar-popover { padding: var(--vs-space-2); min-width: 0; }
.vs-calendar { display: flex; flex-direction: column; gap: var(--vs-space-1); }
.vs-calendar-head { display: flex; align-items: center; justify-content: space-between; gap: var(--vs-space-2); }
.vs-root .vs-calendar-title { font-size: var(--vs-text-md); font-weight: 600; margin: 0; }
.vs-calendar-grid { border-collapse: collapse; }
.vs-calendar-grid th { width: 32px; height: 24px; padding: 0; color: var(--vs-text-muted); font-size: var(--vs-text-xs); font-weight: 500; text-align: center; }
.vs-calendar-grid td { padding: 1px; text-align: center; }
.vs-calendar-day {
  width: 30px; height: 28px; padding: 0; border: 1px solid transparent; border-radius: var(--vs-radius-sm);
  background: transparent; color: var(--vs-text); font-variant-numeric: tabular-nums; cursor: pointer;
}
.vs-calendar-day:hover { background: var(--vs-hover); }
.vs-calendar-day[aria-current="date"] { border-color: var(--vs-border-strong); font-weight: 600; }
.vs-calendar-day[aria-pressed="true"] { background: var(--vs-accent); border-color: var(--vs-accent); color: var(--vs-text-on-accent); }
.vs-calendar-foot { display: flex; justify-content: flex-end; }
.vs-select { justify-content: space-between; gap: var(--vs-space-2); cursor: pointer; text-align: start; }
.vs-select-value { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vs-select-value[data-placeholder] { color: var(--vs-text-faint); }
.vs-select-icon { display: inline-flex; color: var(--vs-text-muted); }
.vs-number-group, .vs-combobox { padding: 0; gap: 0; }
.vs-number-input, .vs-combobox-input {
  flex: 1; min-width: 0; height: calc(var(--vs-control-h) - 2px); padding: 0 var(--vs-space-2);
  border: 0; background: transparent; outline: none;
}
.vs-number-step, .vs-combobox-trigger {
  display: inline-flex; align-items: center; justify-content: center; width: 24px; height: calc(var(--vs-control-h) - 2px);
  border: 0; border-inline-start: 1px solid var(--vs-border); background: transparent; color: var(--vs-text-muted); cursor: pointer;
}
.vs-combobox-trigger { border: 0; }
.vs-number-step:hover, .vs-combobox-trigger:hover { color: var(--vs-text); background: var(--vs-hover); }
.vs-check-label { display: inline-flex; align-items: center; gap: var(--vs-space-2); cursor: pointer; min-height: 24px; }
.vs-checkbox, .vs-radio {
  display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; padding: 0;
  border: 1px solid var(--vs-border-strong); background: var(--vs-field); color: var(--vs-text-on-accent); cursor: pointer;
}
.vs-checkbox { border-radius: var(--vs-radius-sm); }
.vs-radio { border-radius: 50%; }
.vs-checkbox[data-checked], .vs-checkbox[data-indeterminate] { background: var(--vs-accent); border-color: var(--vs-accent); }
.vs-checkbox-mark .vs-icon-svg { width: 12px; height: 12px; stroke-width: 2; }
.vs-radio[data-checked] { border-color: var(--vs-accent); }
.vs-radio-mark { width: 8px; height: 8px; border-radius: 50%; background: var(--vs-accent); }
.vs-radio-mark:not([data-checked]) { display: none; }
.vs-radio-group { display: flex; flex-wrap: wrap; gap: var(--vs-space-2) var(--vs-space-4); }
.vs-switch {
  position: relative; display: inline-flex; flex: none; width: 28px; height: 16px; padding: 1px; border-radius: 8px;
  border: 1px solid var(--vs-border-strong); background: var(--vs-field); cursor: pointer;
}
.vs-switch[data-checked] { background: var(--vs-accent); border-color: var(--vs-accent); }
.vs-switch-thumb { width: 12px; height: 12px; border-radius: 50%; background: var(--vs-text-muted); transition: transform var(--vs-duration); }
.vs-switch[data-checked] .vs-switch-thumb { transform: translateX(12px); background: var(--vs-text-on-accent); }

/* Overlays */
.vs-positioner { z-index: var(--vs-z-overlay); outline: 0; }
.vs-popup {
  background: var(--vs-surface-raised); color: var(--vs-text); border: 1px solid var(--vs-border);
  border-radius: var(--vs-radius-lg); box-shadow: var(--vs-shadow-2); outline: 0;
  transition: opacity var(--vs-duration), transform var(--vs-duration);
}
.vs-popup[data-starting-style], .vs-popup[data-ending-style] { opacity: 0; transform: scale(.98); }
.vs-menu { min-width: 12rem; max-width: min(24rem, var(--available-width, 24rem)); padding: var(--vs-space-1); max-height: var(--available-height, 24rem); overflow: auto; }
.vs-listbox { min-width: var(--anchor-width); }
.vs-menu-item, .vs-palette-item {
  display: flex; align-items: center; gap: var(--vs-space-2); min-height: var(--vs-row-h); padding: 0 var(--vs-space-2);
  border-radius: var(--vs-radius-sm); cursor: default; user-select: none; outline: 0;
}
.vs-menu-item[data-highlighted], .vs-palette-item[aria-selected="true"] { background: var(--vs-selected); }
.vs-menu-item[data-disabled] { color: var(--vs-text-faint); }
.vs-menu-item-danger { color: var(--vs-danger-text); }
.vs-menu-icon { display: inline-flex; width: 16px; flex: none; color: var(--vs-text-muted); }
.vs-menu-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vs-menu-label, .vs-palette-group { padding: var(--vs-space-2) var(--vs-space-2) var(--vs-space-1); color: var(--vs-text-muted); font-size: var(--vs-text-xs); font-weight: 600; }
.vs-menu-header { display: flex; flex-direction: column; gap: 2px; padding: var(--vs-space-2) var(--vs-space-2) var(--vs-space-1); min-width: 0; }
.vs-menu-header-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vs-menu-header-note { color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vs-menu-separator { height: 1px; margin: var(--vs-space-1) 0; background: var(--vs-border); }
.vs-tooltip {
  display: inline-flex; align-items: center; gap: var(--vs-space-2); padding: 3px var(--vs-space-2);
  border-radius: var(--vs-radius-sm); background: var(--vs-text); color: var(--vs-bg);
  font-size: var(--vs-text-sm); line-height: 1.3; max-width: 20rem;
  transition: opacity var(--vs-duration);
}
.vs-tooltip[data-starting-style], .vs-tooltip[data-ending-style] { opacity: 0; }
.vs-popover { padding: var(--vs-space-3); min-width: 14rem; max-width: min(28rem, var(--available-width, 28rem)); }
.vs-popover-title { font-weight: 600; margin-bottom: var(--vs-space-2); }
.vs-backdrop { position: fixed; inset: 0; background: var(--vs-backdrop); z-index: var(--vs-z-overlay); transition: opacity var(--vs-duration); }
.vs-backdrop[data-starting-style], .vs-backdrop[data-ending-style] { opacity: 0; }
.vs-dialog {
  position: fixed; top: 12vh; left: 50%; translate: -50% 0; z-index: var(--vs-z-overlay);
  width: min(32rem, calc(100vw - 2rem)); max-height: 76vh; display: flex; flex-direction: column;
}
.vs-dialog-sm { width: min(24rem, calc(100vw - 2rem)); }
.vs-dialog-lg { width: min(48rem, calc(100vw - 2rem)); }
.vs-dialog-head { display: flex; align-items: center; gap: var(--vs-space-2); padding: var(--vs-space-2) var(--vs-space-2) var(--vs-space-2) var(--vs-space-4); border-bottom: 1px solid var(--vs-border); }
.vs-dialog-title { flex: 1; font-size: var(--vs-text-md); font-weight: 600; margin: 0; }
.vs-dialog-description { padding: var(--vs-space-3) var(--vs-space-4) 0; color: var(--vs-text-muted); margin: 0; }
.vs-dialog-body { padding: var(--vs-space-3) var(--vs-space-4); overflow: auto; }
.vs-dialog-actions { display: flex; justify-content: flex-end; gap: var(--vs-space-2); padding: var(--vs-space-3) var(--vs-space-4); border-top: 1px solid var(--vs-border); }
.vs-palette {
  position: fixed; top: 14vh; left: 50%; translate: -50% 0; z-index: var(--vs-z-overlay);
  width: min(36rem, calc(100vw - 2rem)); display: flex; flex-direction: column; overflow: hidden;
}
.vs-palette-search { display: flex; align-items: center; gap: var(--vs-space-2); padding: 0 var(--vs-space-3); border-bottom: 1px solid var(--vs-border); color: var(--vs-text-muted); }
.vs-palette-input { flex: 1; height: 44px; border: 0; background: transparent; outline: none; color: var(--vs-text); font-size: var(--vs-text-lg); }
.vs-palette-list { max-height: min(24rem, 60vh); overflow: auto; padding: var(--vs-space-1); }
.vs-palette-hint { color: var(--vs-text-muted); font-size: var(--vs-text-sm); white-space: nowrap; }
.vs-palette-empty { padding: var(--vs-space-4); color: var(--vs-text-muted); text-align: center; }
.vs-toasts { position: fixed; right: var(--vs-space-4); bottom: var(--vs-space-4); z-index: var(--vs-z-overlay); width: min(22rem, calc(100vw - 2rem)); display: flex; flex-direction: column; gap: var(--vs-space-2); outline: 0; }
.vs-toast {
  display: flex; gap: var(--vs-space-2); align-items: flex-start; padding: var(--vs-space-2) var(--vs-space-2) var(--vs-space-2) var(--vs-space-3);
  background: var(--vs-surface-raised); border: 1px solid var(--vs-border); border-radius: var(--vs-radius-lg); box-shadow: var(--vs-shadow-2);
  transition: opacity var(--vs-duration), transform var(--vs-duration);
}
.vs-toast[data-starting-style], .vs-toast[data-ending-style] { opacity: 0; transform: translateY(8px); }
.vs-toast > .vs-icon-svg { margin-top: 4px; }
.vs-toast-ok > .vs-icon-svg { color: var(--vs-ok); }
.vs-toast-warn > .vs-icon-svg { color: var(--vs-warn); }
.vs-toast-danger { border-color: var(--vs-danger-border); }
.vs-toast-danger > .vs-icon-svg { color: var(--vs-danger); }
.vs-toast-body { flex: 1; min-width: 0; padding: 3px 0; }
.vs-toast-title { font-weight: 600; }
.vs-toast-text { color: var(--vs-text-muted); }

/* Table */
.vs-table { width: 100%; border-collapse: collapse; table-layout: fixed; background: var(--vs-surface); }
.vs-table caption { text-align: start; padding: 0 0 var(--vs-space-2); color: var(--vs-text-muted); }
.vs-table th, .vs-table td { padding: var(--vs-space-2) var(--vs-space-3); border-bottom: 1px solid var(--vs-border); text-align: start; vertical-align: top; overflow-wrap: anywhere; }
.vs-table thead th { color: var(--vs-text-muted); font-size: var(--vs-text-sm); font-weight: 500; border-bottom-color: var(--vs-border-strong); }
.vs-table tbody th { font-weight: 500; }
.vs-table .vs-selected { background: var(--vs-selected); }
.vs-table-mark { display: inline-block; vertical-align: -3px; margin-inline-start: var(--vs-space-2); }
}
`

/** Everything `ThemeProvider` puts after the tokens. */
export const COMPONENT_CSS = `${BASE_CSS}\n${COMPONENT_CSS_ONLY}`
