/**
 * The Studio's styles, shipped as a string and rendered in a `<style>` tag so
 * that using the package needs no CSS loader. Every rule is under `.vs-root`.
 */
export const STYLES = /* css */ `
.vs-root {
  --vs-bg: #f6f6f4; --vs-surface: #ffffff; --vs-text: #1c1c1a; --vs-muted: #63635e;
  --vs-border: #d9d9d4; --vs-accent: #1f5fd0; --vs-accent-text: #ffffff;
  --vs-danger: #b3261e; --vs-danger-bg: #fdecea; --vs-ok: #1b6e3c; --vs-ok-bg: #e4f4ea;
  --vs-warn-bg: #fff4d6; --vs-hover: #ececea;
  color: var(--vs-text); background: var(--vs-bg); min-height: 100vh;
  font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
@media (prefers-color-scheme: dark) {
  .vs-root {
    --vs-bg: #161615; --vs-surface: #1f1f1e; --vs-text: #ececea; --vs-muted: #a3a39d;
    --vs-border: #3a3a37; --vs-accent: #7aa7ff; --vs-accent-text: #0d1b33;
    --vs-danger: #ff8a80; --vs-danger-bg: #3a1c1a; --vs-ok: #7fd6a0; --vs-ok-bg: #173323;
    --vs-warn-bg: #3a3116; --vs-hover: #2a2a28;
    color-scheme: dark;
  }
}
.vs-root *, .vs-root *::before, .vs-root *::after { box-sizing: border-box; }
.vs-root h1 { font-size: 1.5rem; line-height: 1.25; margin: 0 0 .25rem; }
.vs-root h2 { font-size: 1.1rem; margin: 0; }
.vs-root p { margin: 0 0 .5rem; }
.vs-root a { color: var(--vs-accent); }
.vs-root :focus-visible { outline: 2px solid var(--vs-accent); outline-offset: 2px; }
.vs-root button, .vs-root input, .vs-root select, .vs-root textarea { font: inherit; color: inherit; }

.vs-header { display: flex; justify-content: space-between; align-items: center; gap: 1rem;
  padding: .6rem 1rem; background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); }
.vs-brand { font-weight: 700; text-decoration: none; color: var(--vs-text) !important; }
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

.vs-muted { color: var(--vs-muted); font-size: .9rem; }
.vs-text-danger { color: var(--vs-danger) !important; }
.vs-empty { color: var(--vs-muted); padding: 1rem 0; }
.vs-visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.vs-row { display: inline-flex; gap: .4rem; align-items: center; }

.vs-button { display: inline-flex; align-items: center; gap: .3rem; padding: .35rem .75rem; border-radius: 6px;
  border: 1px solid var(--vs-border); background: var(--vs-surface); cursor: pointer; text-decoration: none;
  color: var(--vs-text); white-space: nowrap; }
.vs-button:hover:not(:disabled) { background: var(--vs-hover); }
.vs-button:disabled { opacity: .5; cursor: default; }
.vs-button-primary { background: var(--vs-accent); border-color: var(--vs-accent); color: var(--vs-accent-text) !important; font-weight: 600; }
.vs-button-primary:hover:not(:disabled) { background: var(--vs-accent); filter: brightness(1.1); }
.vs-button-quiet { border-color: transparent; background: transparent; }
.vs-icon { border: 0; background: transparent; cursor: pointer; padding: .2rem .45rem; border-radius: 4px; }
.vs-icon:hover:not(:disabled) { background: var(--vs-hover); }
.vs-icon:disabled { opacity: .35; cursor: default; }
.vs-link { border: 0; background: none; padding: 0; color: var(--vs-accent); text-decoration: underline; cursor: pointer; text-align: start; }

.vs-badge { display: inline-block; padding: .05rem .5rem; border-radius: 999px; font-size: .8rem;
  background: var(--vs-warn-bg); border: 1px solid var(--vs-border); }
.vs-badge-ok { background: var(--vs-ok-bg); color: var(--vs-ok); }
.vs-badge-warn { background: var(--vs-danger-bg); color: var(--vs-danger); }

.vs-editor-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
.vs-status-line { display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; margin: .25rem 0 0; }
.vs-actions { display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; }
.vs-menu { position: relative; }
.vs-menu summary { list-style: none; }
.vs-menu summary::-webkit-details-marker { display: none; }
.vs-menu-items { position: absolute; right: 0; top: calc(100% + 4px); z-index: 5; min-width: 12rem; padding: .25rem;
  background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 8px; box-shadow: 0 6px 20px rgb(0 0 0 / .15);
  display: flex; flex-direction: column; }
.vs-menu-items button { border: 0; background: none; text-align: start; padding: .4rem .6rem; border-radius: 4px; cursor: pointer; }
.vs-menu-items button:hover:not(:disabled) { background: var(--vs-hover); }

.vs-banner { border: 1px solid var(--vs-border); background: var(--vs-warn-bg); border-radius: 8px; padding: .75rem 1rem; margin-bottom: 1rem; }
.vs-banner ul { margin: 0 0 .5rem; padding-left: 1.2rem; }
.vs-banner-danger { background: var(--vs-danger-bg); border-color: var(--vs-danger); }
.vs-banner .vs-button { margin-right: .5rem; }

.vs-compare { width: 100%; border-collapse: collapse; margin: .5rem 0 1rem; background: var(--vs-surface); table-layout: fixed; }
.vs-compare th, .vs-compare td { border: 1px solid var(--vs-border); padding: .45rem .6rem; vertical-align: top; text-align: start; }
.vs-compare thead th { background: var(--vs-hover); font-size: .85rem; }
.vs-compare tbody th { width: 22%; font-weight: 600; font-size: .9rem; }
.vs-compare-value { white-space: pre-wrap; overflow-wrap: anywhere; margin-bottom: .25rem; }
.vs-compare-chosen { background: var(--vs-ok-bg); }
.vs-conflict .vs-compare { color: var(--vs-text); }
.vs-history-body { display: grid; grid-template-columns: minmax(14rem, 18rem) 1fr; gap: 1rem; align-items: start; }
@media (max-width: 720px) { .vs-history-body { grid-template-columns: 1fr; } }
.vs-timeline { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: .3rem; max-height: 70vh; overflow: auto; }
.vs-timeline-entry { display: flex; flex-direction: column; width: 100%; text-align: start; padding: .45rem .6rem; border: 1px solid var(--vs-border);
  border-radius: 8px; background: var(--vs-surface); cursor: pointer; }
.vs-timeline-entry:hover:not(:disabled) { background: var(--vs-hover); }
.vs-timeline-entry[aria-current="true"] { border-color: var(--vs-accent); box-shadow: inset 3px 0 0 var(--vs-accent); }
.vs-timeline-entry:disabled { cursor: default; opacity: .7; }
.vs-timeline-what { font-weight: 600; }
.vs-history-detail { min-width: 0; }

.vs-form { background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 10px; padding: 1.25rem; }
.vs-field { margin-bottom: 1.25rem; min-width: 0; }
.vs-field:last-child { margin-bottom: 0; }
.vs-label { display: block; font-weight: 600; margin-bottom: .2rem; }
.vs-required { color: var(--vs-danger); }
.vs-help { color: var(--vs-muted); font-size: .9rem; margin: 0 0 .35rem; }
.vs-input { display: block; width: 100%; padding: .4rem .55rem; border: 1px solid var(--vs-border); border-radius: 6px; background: var(--vs-bg); }
.vs-input-short { max-width: 18rem; }
.vs-input-auto { width: auto; }
.vs-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .85rem; }
.vs-checkbox { width: 1.1rem; height: 1.1rem; }
.vs-field-invalid > .vs-input, .vs-field-invalid > .vs-rich { border-color: var(--vs-danger); }
.vs-issues { color: var(--vs-danger); font-size: .9rem; margin: .3rem 0 0; padding: 0; list-style: none; }
.vs-nested { border-left: 3px solid var(--vs-border); padding-left: 1rem; margin-top: .4rem; }
.vs-locales .vs-label { font-weight: 500; font-size: .85rem; text-transform: uppercase; letter-spacing: .04em; color: var(--vs-muted); }

.vs-list { list-style: none; margin: 0 0 .5rem; padding: 0; display: flex; flex-direction: column; gap: .4rem; }
.vs-item { border: 1px solid var(--vs-border); border-radius: 8px; background: var(--vs-bg); }
.vs-item-head { display: flex; align-items: center; justify-content: space-between; gap: .5rem; padding: .3rem .4rem .3rem .6rem; }
.vs-item-title { display: flex; align-items: center; gap: .5rem; min-width: 0; flex: 1; }
.vs-item-toggle { border: 0; background: none; cursor: pointer; text-align: start; padding: .2rem 0; }
.vs-item-summary { color: var(--vs-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.vs-item-actions { display: inline-flex; gap: .15rem; align-items: center; flex-shrink: 0; }
.vs-item-body { padding: .9rem; border-top: 1px solid var(--vs-border); background: var(--vs-surface); border-radius: 0 0 8px 8px; }
.vs-add { display: flex; flex-wrap: wrap; gap: .4rem; }
.vs-scalar-item { display: flex; gap: .5rem; align-items: flex-end; }
.vs-scalar-item .vs-field { flex: 1; margin: 0; }
.vs-scalar-item .vs-label { font-weight: 400; font-size: .85rem; color: var(--vs-muted); }
.vs-ref { display: flex; align-items: center; gap: .75rem; flex-wrap: wrap; }
.vs-thumb { display: inline-flex; width: 3rem; height: 3rem; align-items: center; justify-content: center; flex-shrink: 0;
  border: 1px solid var(--vs-border); border-radius: 6px; overflow: hidden; background: var(--vs-bg); }
.vs-thumb img { width: 100%; height: 100%; object-fit: cover; }

.vs-rich { border: 1px solid var(--vs-border); border-radius: 6px; background: var(--vs-bg); }
.vs-toolbar { display: flex; flex-wrap: wrap; gap: .2rem; padding: .3rem; border-bottom: 1px solid var(--vs-border); }
.vs-tool, .vs-tool-select { border: 1px solid transparent; background: transparent; border-radius: 4px; padding: .2rem .5rem; cursor: pointer; min-width: 2rem; }
.vs-tool-select { border-color: var(--vs-border); }
.vs-tool:hover { background: var(--vs-hover); }
.vs-tool[aria-pressed="true"] { background: var(--vs-accent); color: var(--vs-accent-text); }
.vs-rich-editable { padding: .6rem .8rem; min-height: 8rem; outline: none; }
.vs-rich-editable:focus-visible { outline: 2px solid var(--vs-accent); outline-offset: -2px; border-radius: 0 0 6px 6px; }
.vs-rich-editable p, .vs-rich-editable h1, .vs-rich-editable h2, .vs-rich-editable h3, .vs-rich-editable h4,
.vs-rich-editable h5, .vs-rich-editable h6, .vs-rich-editable blockquote { margin: 0 0 .6rem; }
.vs-rich-editable h1 { font-size: 1.6rem; } .vs-rich-editable h2 { font-size: 1.35rem; }
.vs-rich-editable h3 { font-size: 1.15rem; font-weight: 700; } .vs-rich-editable h4 { font-size: 1rem; font-weight: 700; }
.vs-rich-editable blockquote { border-left: 3px solid var(--vs-border); padding-left: .8rem; color: var(--vs-muted); }
.vs-rich-editable code { font-family: ui-monospace, Menlo, monospace; background: var(--vs-hover); padding: 0 .2rem; border-radius: 3px; }
.vs-rich-li { display: list-item; margin-bottom: .2rem; }
.vs-rich-li-bullet { list-style: disc; } .vs-rich-li-number { list-style: decimal; }
.vs-rich-annotation { color: var(--vs-accent); text-decoration: underline; }
.vs-rich-block { margin: 0 0 .6rem; border: 1px solid var(--vs-border); border-radius: 6px; background: var(--vs-surface); }
.vs-rich-block-selected { outline: 2px solid var(--vs-accent); }
.vs-rich-block-inner { display: flex; align-items: center; gap: .6rem; padding: .4rem .6rem; }
.vs-rich-block-inner .vs-item-summary { flex: 1; }

.vs-dialog { border: 1px solid var(--vs-border); border-radius: 10px; padding: 0; width: min(36rem, 92vw); max-height: 85vh;
  background: var(--vs-surface); color: var(--vs-text); }
.vs-dialog::backdrop { background: rgb(0 0 0 / .4); }
.vs-dialog-head { display: flex; justify-content: space-between; align-items: center; padding: .75rem 1rem; border-bottom: 1px solid var(--vs-border); }
.vs-dialog-body { padding: 1rem; overflow: auto; }
.vs-dialog-actions { display: flex; gap: .5rem; margin-top: 1rem; }
.vs-pick-list { list-style: none; padding: 0; margin: .75rem 0 0; }
.vs-pick { display: flex; align-items: center; gap: .75rem; width: 100%; padding: .5rem; border: 0; border-bottom: 1px solid var(--vs-border);
  background: none; cursor: pointer; text-align: start; }
.vs-pick:hover { background: var(--vs-hover); }
.vs-pick-title { flex: 1; }

.vs-filters { display: flex; flex-wrap: wrap; gap: 1rem; align-items: flex-end; margin-bottom: 1rem; }
.vs-filters .vs-label { font-weight: 500; font-size: .85rem; color: var(--vs-muted); }
.vs-table { width: 100%; border-collapse: collapse; background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 10px; overflow: hidden; }
.vs-table th { text-align: start; font-size: .85rem; color: var(--vs-muted); font-weight: 500; }
.vs-table th, .vs-table td { padding: .55rem .8rem; border-bottom: 1px solid var(--vs-border); }
.vs-table tr:last-child td { border-bottom: 0; }
.vs-pager { display: flex; justify-content: space-between; align-items: center; margin-top: .75rem; }
.vs-media { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr)); gap: .75rem; }
.vs-media-card { display: flex; flex-direction: column; gap: .25rem; padding: .6rem; border: 1px solid var(--vs-border); border-radius: 8px;
  background: var(--vs-surface); text-decoration: none; color: var(--vs-text) !important; }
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
.vs-preview-frame { flex: 1; width: 100%; border: 1px solid var(--vs-border); border-radius: 8px; background: #fff; }
@media (max-width: 1100px) {
  .vs-with-preview { grid-template-columns: 1fr; }
  .vs-preview { position: static; height: 70vh; }
}
.vs-used-by { margin-top: 1.5rem; border-top: 1px solid var(--vs-border); padding-top: .75rem; }
.vs-used-by summary { cursor: pointer; font-weight: 500; }
.vs-used-by ul { margin: .5rem 0; padding-left: 1.2rem; }
`
