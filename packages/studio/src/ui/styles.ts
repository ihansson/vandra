/**
 * The Studio's screen styles, shipped as a string so that using the package
 * needs no CSS loader. The tokens, base rules and primitives come from
 * `@vandra/ui` (its `ThemeProvider` renders them); these rules lay out the
 * M2 screens on those tokens, in the `vandra.screens` layer, so a project's
 * own unlayered CSS wins without `!important`. Stream D replaces the screens
 * and most of these rules with `@vandra/ui` primitives.
 */
export const STYLES = /* css */ `
@layer vandra.screens {
.vs-root { min-height: 100vh; }
.vs-root h1 { margin: 0 0 var(--vs-space-1); }
.vs-root p { margin: 0 0 var(--vs-space-2); }

.vs-header { display: flex; justify-content: space-between; align-items: center; gap: 1rem;
  padding: .6rem 1rem; background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); }
.vs-brand { font-weight: 700; text-decoration: none; color: var(--vs-text); }
.vs-header-right { display: flex; gap: 1rem; align-items: center; }
.vs-body { display: grid; grid-template-columns: 13rem minmax(0, 1fr); min-height: calc(100vh - 3rem); }
.vs-nav { padding: 1rem .5rem; border-right: 1px solid var(--vs-border); }
.vs-nav ul { list-style: none; margin: 0 0 1rem; padding: 0; }
.vs-nav ul + ul { border-top: 1px solid var(--vs-border); padding-top: 1rem; }
.vs-nav a { display: block; padding: .35rem .6rem; border-radius: 6px; text-decoration: none; color: var(--vs-text); }
.vs-nav a:hover { background: var(--vs-hover); }
.vs-nav a[aria-current="page"] { background: var(--vs-hover); font-weight: 600; }
.vs-main { padding: 1.5rem; max-width: 60rem; width: 100%; }
.vs-login { display: flex; flex-direction: column; gap: 1rem; align-items: flex-start; }
@media (max-width: 720px) {
  .vs-body { grid-template-columns: 1fr; }
  .vs-nav { border-right: 0; border-bottom: 1px solid var(--vs-border); padding: .5rem; }
  .vs-nav ul { display: flex; flex-wrap: wrap; margin: 0; }
  .vs-nav ul + ul { border-top: 0; padding-top: 0; }
  .vs-main { padding: 1rem; }
}

.vs-muted { color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vs-root .vs-text-danger { color: var(--vs-danger-text); }
.vs-empty { color: var(--vs-text-muted); padding: 1rem 0; }
.vs-row { display: inline-flex; gap: .4rem; align-items: center; }

.vs-button { display: inline-flex; align-items: center; gap: .3rem; padding: .35rem .75rem; border-radius: 6px;
  border: 1px solid var(--vs-border-strong); background: var(--vs-surface-raised); cursor: pointer; text-decoration: none;
  color: var(--vs-text); white-space: nowrap; min-height: var(--vs-control-h); font-weight: 500; }
.vs-button:hover:not(:disabled) { background: var(--vs-hover); }
.vs-button:disabled { color: var(--vs-text-faint); background: var(--vs-surface); border-color: var(--vs-border); cursor: default; }
.vs-button-primary:not(:disabled) { background: var(--vs-accent); border-color: var(--vs-accent); color: var(--vs-text-on-accent); }
.vs-button-primary:hover:not(:disabled) { background: var(--vs-accent-hover); border-color: var(--vs-accent-hover); }
.vs-button-quiet { border-color: transparent; background: transparent; }
.vs-icon { border: 0; background: transparent; cursor: pointer; padding: .2rem .45rem; border-radius: 4px; }
.vs-icon:hover:not(:disabled) { background: var(--vs-hover); }
.vs-icon:disabled { opacity: .35; cursor: default; }
.vs-link { border: 0; background: none; padding: 0; color: var(--vs-text); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; text-align: start; }

/* A badge with no tone is a draft; .vs-badge-warn has meant "problems" since M1, so it takes the danger tokens. */
.vs-badge:not([class*="vs-badge-"]) { background: var(--vs-warn-bg); border-color: var(--vs-warn-border); color: var(--vs-warn-text); }
.vs-badge.vs-badge-warn { background: var(--vs-danger-bg); border-color: var(--vs-danger-border); color: var(--vs-danger-text); }

.vs-editor-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
.vs-status-line { display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; margin: .25rem 0 0; }
.vs-actions { display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; }
.vs-menu { position: relative; min-width: 0; max-width: none; max-height: none; padding: 0; overflow: visible; }
.vs-menu summary { list-style: none; }
.vs-menu summary::-webkit-details-marker { display: none; }
.vs-menu-items { position: absolute; right: 0; top: calc(100% + 4px); z-index: 5; min-width: 12rem; padding: .25rem;
  background: var(--vs-surface-raised); border: 1px solid var(--vs-border); border-radius: var(--vs-radius-lg); box-shadow: var(--vs-shadow-2);
  display: flex; flex-direction: column; }
.vs-menu-items button { border: 0; background: none; text-align: start; padding: .4rem .6rem; border-radius: 4px; cursor: pointer; }
.vs-menu-items button:hover:not(:disabled) { background: var(--vs-hover); }

.vs-banner { display: block; border: 1px solid var(--vs-warn-border); background: var(--vs-warn-bg); color: var(--vs-text);
  border-radius: var(--vs-radius-md); padding: var(--vs-space-3) var(--vs-space-4); margin-bottom: var(--vs-space-4); }
.vs-banner ul { margin: 0 0 .5rem; padding-left: 1.2rem; }
.vs-banner.vs-banner-danger { background: var(--vs-danger-bg); border-color: var(--vs-danger-border); color: var(--vs-text); }
.vs-banner .vs-button { margin-right: .5rem; }

.vs-compare { width: 100%; border-collapse: collapse; margin: .5rem 0 1rem; background: var(--vs-surface); table-layout: fixed; }
.vs-compare th, .vs-compare td { border: 1px solid var(--vs-border); padding: .45rem .6rem; vertical-align: top; text-align: start; }
.vs-compare thead th { background: var(--vs-surface-sunken); font-size: .85rem; }
.vs-compare tbody th { width: 22%; font-weight: 600; font-size: .9rem; }
.vs-compare-value { white-space: pre-wrap; overflow-wrap: anywhere; margin-bottom: .25rem; }
.vs-compare-chosen { background: var(--vs-selected); box-shadow: inset 3px 0 0 var(--vs-text); }
.vs-conflict .vs-compare { color: var(--vs-text); }
.vs-history-body { display: grid; grid-template-columns: minmax(14rem, 18rem) 1fr; gap: 1rem; align-items: start; }
@media (max-width: 720px) { .vs-history-body { grid-template-columns: 1fr; } }
.vs-timeline { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: .3rem; max-height: 70vh; overflow: auto; }
.vs-timeline-entry { display: flex; flex-direction: column; width: 100%; text-align: start; padding: .45rem .6rem; border: 1px solid var(--vs-border);
  border-radius: 8px; background: var(--vs-surface); cursor: pointer; }
.vs-timeline-entry:hover:not(:disabled) { background: var(--vs-hover); }
.vs-timeline-entry[aria-current="true"] { background: var(--vs-selected); border-color: var(--vs-border-strong); box-shadow: inset 3px 0 0 var(--vs-text); }
.vs-timeline-entry:disabled { cursor: default; opacity: .7; }
.vs-timeline-what { font-weight: 600; }
.vs-history-detail { min-width: 0; }

.vs-form { background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 10px; padding: 1.25rem; }
.vs-field { display: block; margin-bottom: var(--vs-field-gap); min-width: 0; }
.vs-field:last-child { margin-bottom: 0; }
.vs-label { display: block; font-weight: 500; margin-bottom: var(--vs-space-1); }
.vs-required { color: var(--vs-danger-text); }
.vs-help { color: var(--vs-text-muted); font-size: var(--vs-text-sm); margin: 0 0 .35rem; }
.vs-input { display: block; width: 100%; padding: var(--vs-space-1) var(--vs-space-2); }
.vs-input-short { max-width: 18rem; }
.vs-input-auto { width: auto; }
.vs-code { font-family: var(--vs-font-mono); font-size: var(--vs-text-sm); }
.vs-checkbox { display: inline-block; width: 16px; height: 16px; accent-color: var(--vs-accent); }
.vs-field-invalid > .vs-input, .vs-field-invalid > .vs-rich { border-color: var(--vs-danger); }
.vs-issues { color: var(--vs-danger-text); font-size: var(--vs-text-sm); margin: .3rem 0 0; padding: 0; list-style: none; }
.vs-nested { border-left: 3px solid var(--vs-border); padding-left: 1rem; margin-top: .4rem; }
.vs-locales .vs-label { font-weight: 500; font-size: var(--vs-text-xs); text-transform: uppercase; letter-spacing: .04em; color: var(--vs-text-muted); }

.vs-list { list-style: none; margin: 0 0 .5rem; padding: 0; display: flex; flex-direction: column; gap: .4rem; }
.vs-item { border: 1px solid var(--vs-border); border-radius: 8px; background: var(--vs-bg); }
.vs-item-head { display: flex; align-items: center; justify-content: space-between; gap: .5rem; padding: .3rem .4rem .3rem .6rem; }
.vs-item-title { display: flex; align-items: center; gap: .5rem; min-width: 0; flex: 1; }
.vs-item-toggle { border: 0; background: none; cursor: pointer; text-align: start; padding: .2rem 0; }
.vs-item-summary { color: var(--vs-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.vs-item-actions { display: inline-flex; gap: .15rem; align-items: center; flex-shrink: 0; }
.vs-item-body { padding: .9rem; border-top: 1px solid var(--vs-border); background: var(--vs-surface); border-radius: 0 0 8px 8px; }
.vs-add { display: flex; flex-wrap: wrap; gap: .4rem; }
.vs-scalar-item { display: flex; gap: .5rem; align-items: flex-end; }
.vs-scalar-item .vs-field { flex: 1; margin: 0; }
.vs-scalar-item .vs-label { font-weight: 400; font-size: var(--vs-text-sm); color: var(--vs-text-muted); }
.vs-ref { display: flex; align-items: center; gap: .75rem; flex-wrap: wrap; }
.vs-thumb { display: inline-flex; width: 3rem; height: 3rem; align-items: center; justify-content: center; flex-shrink: 0;
  border: 1px solid var(--vs-border); border-radius: 6px; overflow: hidden; background: var(--vs-bg); }
.vs-thumb img { width: 100%; height: 100%; object-fit: cover; }

.vs-rich { border: 1px solid var(--vs-border-strong); border-radius: var(--vs-radius-md); background: var(--vs-surface-sunken); }
.vs-rich > .vs-toolbar { display: flex; flex-wrap: wrap; gap: .2rem; padding: .3rem; border-bottom: 1px solid var(--vs-border); }
.vs-tool, .vs-tool-select { border: 1px solid transparent; background: transparent; border-radius: 4px; padding: .2rem .5rem; cursor: pointer; min-width: 2rem; }
.vs-tool-select { border-color: var(--vs-border-strong); }
.vs-tool:hover { background: var(--vs-hover); }
.vs-tool[aria-pressed="true"] { background: var(--vs-selected); color: var(--vs-text); font-weight: 600; }
.vs-rich-editable { padding: .6rem .8rem; min-height: 8rem; outline: none; }
.vs-rich-editable:focus-visible { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: -2px; border-radius: 0 0 6px 6px; }
.vs-rich-editable p, .vs-rich-editable h1, .vs-rich-editable h2, .vs-rich-editable h3, .vs-rich-editable h4,
.vs-rich-editable h5, .vs-rich-editable h6, .vs-rich-editable blockquote { margin: 0 0 .6rem; }
.vs-rich-editable h1 { font-size: 1.6rem; } .vs-rich-editable h2 { font-size: 1.35rem; }
.vs-rich-editable h3 { font-size: 1.15rem; font-weight: 700; } .vs-rich-editable h4 { font-size: 1rem; font-weight: 700; }
.vs-rich-editable blockquote { border-left: 3px solid var(--vs-border); padding-left: .8rem; color: var(--vs-text-muted); }
.vs-rich-editable code { font-family: var(--vs-font-mono); background: var(--vs-hover); padding: 0 .2rem; border-radius: 3px; }
.vs-rich-li { display: list-item; margin-bottom: .2rem; }
.vs-rich-li-bullet { list-style: disc; } .vs-rich-li-number { list-style: decimal; }
.vs-rich-annotation { color: var(--vs-text); text-decoration: underline; text-underline-offset: 2px; }
.vs-rich-block { margin: 0 0 .6rem; border: 1px solid var(--vs-border); border-radius: 6px; background: var(--vs-surface); }
.vs-rich-block-selected { outline: var(--vs-focus-width) solid var(--vs-focus); }
.vs-rich-block-inner { display: flex; align-items: center; gap: .6rem; padding: .4rem .6rem; }
.vs-rich-block-inner .vs-item-summary { flex: 1; }

.vs-dialog { border: 1px solid var(--vs-border); border-radius: var(--vs-radius-lg); padding: 0; width: min(36rem, 92vw); max-height: 85vh;
  background: var(--vs-surface-raised); color: var(--vs-text); box-shadow: var(--vs-shadow-2); }
.vs-dialog:not([open]) { display: none; }
.vs-dialog::backdrop { background: var(--vs-backdrop); }
.vs-dialog-head { display: flex; justify-content: space-between; align-items: center; padding: .75rem 1rem; border-bottom: 1px solid var(--vs-border); }
.vs-dialog-body { padding: 1rem; overflow: auto; }
.vs-dialog-actions { display: flex; justify-content: flex-start; gap: .5rem; margin-top: 1rem; padding: 0; border: 0; }
.vs-pick-list { list-style: none; padding: 0; margin: .75rem 0 0; }
.vs-pick { display: flex; align-items: center; gap: .75rem; width: 100%; padding: .5rem; border: 0; border-bottom: 1px solid var(--vs-border);
  background: none; cursor: pointer; text-align: start; }
.vs-pick:hover { background: var(--vs-hover); }
.vs-pick-title { flex: 1; }

.vs-filters { display: flex; flex-wrap: wrap; gap: 1rem; align-items: flex-end; margin-bottom: 1rem; }
.vs-filters .vs-label { font-weight: 500; font-size: var(--vs-text-sm); color: var(--vs-text-muted); }
.vs-table { width: 100%; border-collapse: collapse; background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 10px; overflow: hidden; }
.vs-table { table-layout: auto; }
.vs-table th { text-align: start; font-size: var(--vs-text-sm); color: var(--vs-text-muted); font-weight: 500; }
.vs-table th, .vs-table td { padding: .55rem .8rem; border-bottom: 1px solid var(--vs-border); }
.vs-table tr:last-child td { border-bottom: 0; }
.vs-pager { display: flex; justify-content: space-between; align-items: center; margin-top: .75rem; }
.vs-media { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr)); gap: .75rem; }
.vs-media-card { display: flex; flex-direction: column; gap: .25rem; padding: .6rem; border: 1px solid var(--vs-border); border-radius: 8px;
  background: var(--vs-surface); text-decoration: none; color: var(--vs-text); }
.vs-media-card .vs-thumb { width: 100%; height: 6rem; }
.vs-media-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vs-asset-summary { display: flex; gap: 1rem; align-items: center; margin-bottom: 1rem; }
.vs-asset-summary .vs-thumb { width: 6rem; height: 6rem; }
.vs-signin-again { margin: 0; border-radius: 0; border-width: 0 0 1px; }
.vs-signin-again p { margin: 0 0 .5rem; }
.vs-main:has(.vs-with-preview) { max-width: none; }
.vs-with-preview { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 1.25rem; align-items: start; }
.vs-preview { position: sticky; top: 1rem; display: flex; flex-direction: column; gap: .5rem; height: calc(100vh - 6rem); }
.vs-preview-head { display: flex; justify-content: space-between; align-items: center; gap: .5rem; }
/* A site preview paints its own background; an empty frame takes the raised surface, not a white rectangle in dark mode. */
.vs-preview-frame { flex: 1; width: 100%; border: 1px solid var(--vs-border); border-radius: var(--vs-radius-lg); background: var(--vs-surface-raised); }
@media (max-width: 1100px) {
  .vs-with-preview { grid-template-columns: 1fr; }
  .vs-preview { position: static; height: 70vh; }
}
.vs-used-by { margin-top: 1.5rem; border-top: 1px solid var(--vs-border); padding-top: .75rem; }
.vs-used-by summary { cursor: pointer; font-weight: 500; }
.vs-used-by ul { margin: .5rem 0; padding-left: 1.2rem; }
/* Plugin views and tools (stream E). Stream D's DocumentViews and Rail replace the view links. */
.vs-view-links { display: flex; gap: .25rem; border-bottom: 1px solid var(--vs-border); margin: -.25rem 0 1rem; }
.vs-view-links a { padding: .35rem .6rem; text-decoration: none; color: var(--vs-text-muted, var(--vs-text)); border-bottom: 2px solid transparent; margin-bottom: -1px; }
.vs-view-links a:hover { color: var(--vs-text); }
.vs-view-links a[aria-current="page"] { color: var(--vs-text); border-bottom-color: currentColor; font-weight: 600; }
}
`
