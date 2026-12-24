/**
 * The Studio's screen styles, shipped as a string so that using the package
 * needs no CSS loader. The tokens, base rules and primitives come from
 * `@vandracms/ui` (its `ThemeProvider` renders them); these rules lay out the
 * shell and the screens on those tokens, in the `vandra.screens` layer, so a
 * project's own unlayered CSS wins without `!important`.
 *
 * The rules under "Older class names" keep the M2 names working for the
 * drafts and login screens until they are reworked, and
 * for the inputs of `@vandracms/fields`, which draw their own frame with them.
 */
export const STYLES = /* css */ `
@layer vandra.screens {
.vs-root { height: 100vh; overflow: hidden; }
.vs-field-warnings { list-style: none; margin: var(--vs-space-1) 0 0; padding: 0; color: var(--vs-warn-text); font-size: var(--vs-text-sm); }
.vs-field-warnings li { display: flex; gap: var(--vs-space-1); align-items: flex-start; }
.vs-field-warnings .vs-icon-svg { margin-top: 1px; width: 14px; height: 14px; flex: none; }
.vs-form-cell-hidden { border-left: 2px dashed var(--vs-warn-border); padding-left: var(--vs-space-2); }
.vs-form-section-toggle { all: unset; display: inline-flex; align-items: center; gap: var(--vs-space-1); cursor: pointer; border-radius: var(--vs-radius-md); }
.vs-form-section-toggle:focus-visible { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: 2px; }
.vs-form-section-toggle .vs-icon-svg { width: 14px; height: 14px; }
.vs-problems-warnings .vs-icon-svg { color: var(--vs-warn); }
.vs-type-group-head { margin: var(--vs-space-2) 0 var(--vs-space-1); padding: 0 var(--vs-space-2); font-size: var(--vs-text-sm); font-weight: 600; color: var(--vs-text-muted); }
.vs-field-hidden-note { margin: 0 0 var(--vs-space-1); color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vs-root h1 { margin: 0 0 var(--vs-space-1); }
.vs-root p { margin: 0 0 var(--vs-space-2); }

/* The shell: rail, then the region (content panes, or a tool's screen). */
.vs-shell { display: flex; height: 100vh; min-height: 0; background: var(--vs-bg); }
/* Skip link: off screen until it has focus, then over the top of the rail. */
.vs-skip-link { position: fixed; top: var(--vs-space-2); left: var(--vs-space-2); z-index: 1000; padding: var(--vs-space-2) var(--vs-space-3);
  border: 0; border-radius: var(--vs-radius-md); background: var(--vs-text); color: var(--vs-bg); font: inherit; font-weight: 600; cursor: pointer;
  translate: 0 calc(-100% - var(--vs-space-4)); }
.vs-skip-link:focus { translate: none; }
/* A heading or region that takes focus only when the Studio moves focus there. It is a place to read
   from, not a control, so it draws no ring: a ring round a whole region reads as a selection. */
.vs-root [tabindex="-1"]:focus:not(:focus-visible),
.vs-root :is(h1, h2, section, main, nav, [data-focus-target])[tabindex="-1"]:focus { outline: none; }
.vs-region { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.vs-region > .vs-pane-group, .vs-region > .vs-narrow, .vs-region > .vs-screen { flex: 1; min-height: 0; }
.vs-rail { flex: none; width: var(--vs-rail-w); display: flex; flex-direction: column; align-items: center; gap: var(--vs-space-1);
  padding: var(--vs-space-2) 0; background: var(--vs-surface); border-right: 1px solid var(--vs-border); }
.vs-rail-brand { display: inline-flex; align-items: center; justify-content: center; width: var(--vs-control-h); height: var(--vs-control-h);
  margin-bottom: var(--vs-space-2); border-radius: var(--vs-radius-md); background: var(--vs-text); color: var(--vs-bg);
  font-weight: 700; text-decoration: none; }
.vs-rail-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--vs-space-1); }
.vs-rail-item { position: relative; color: var(--vs-text-muted); }
.vs-rail-item[aria-current="page"] { background: var(--vs-selected); color: var(--vs-text); }
/* The count sits on the glyph's empty top corner, cut out from it by a ring of the rail's colour. */
.vs-rail-count { position: absolute; top: -5px; right: -6px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px;
  background: var(--vs-warn-bg); border: 1px solid var(--vs-warn-border); color: var(--vs-warn-text);
  box-shadow: 0 0 0 2px var(--vs-surface);
  font-size: 10px; line-height: 14px; font-weight: 600; text-align: center; }
.vs-rail-foot { margin-top: auto; display: flex; flex-direction: column; align-items: center; gap: var(--vs-space-1); }
.vs-rail-avatar { margin-top: var(--vs-space-1); padding: 0; border-radius: 50%; }
.vs-rail-avatar .vs-avatar { width: calc(var(--vs-control-h) - 4px); height: calc(var(--vs-control-h) - 4px); }
/* A tool with no icon of its own: its first letter in a square. */
.vs-rail-letter { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; box-sizing: border-box;
  border: 1.5px solid currentColor; border-radius: 4px; font-size: 10px; font-weight: 700; line-height: 1; }

/* Panes. */
.vs-rows { list-style: none; margin: 0; padding: 0; }
.vs-rows > li { display: block; }
.vs-pane-note { padding: var(--vs-space-2) var(--vs-pane-pad); }
.vs-list-tools { display: flex; gap: var(--vs-space-1); align-items: center; padding: var(--vs-space-2) var(--vs-space-2) var(--vs-space-2) var(--vs-pane-pad); }
.vs-list-tools .vs-input { flex: 1; min-width: 0; }
.vs-filter-form { display: flex; flex-direction: column; gap: var(--vs-space-3); min-width: 14rem; }
.vs-list-foot { display: flex; justify-content: space-between; align-items: center; gap: var(--vs-space-2);
  padding: var(--vs-space-2) var(--vs-pane-pad); border-top: 1px solid var(--vs-border); }
/* The search stays at the top and the count at the bottom of a long list; a short one, or a note
   that nothing matches, sits under the search with the count still at the bottom. */
.vs-documents .vs-pane-body { display: flex; flex-direction: column; }
.vs-documents .vs-list-tools { position: sticky; top: 0; z-index: 1; background: var(--vs-surface); }
.vs-documents .vs-list-foot { position: sticky; bottom: 0; z-index: 1; margin-top: auto; background: var(--vs-surface); }
/* A row reached by keyboard scrolls clear of both, so its focus is never hidden under them. */
.vs-documents .vs-pane-body { scroll-padding-block: calc(var(--vs-control-h) + 2 * var(--vs-space-2)) calc(var(--vs-control-h) + 2 * var(--vs-space-2) + 1px); }

/* The document region. */
.vs-main { min-width: 0; }
.vs-document-region { flex: 1; min-height: 0; overflow: auto; background: var(--vs-bg); container-type: inline-size; }
/* Scrolling regions hold what is positioned inside them, such as visually hidden labels, so nothing
   reaches past the shell and the page itself never scrolls. */
.vs-document-region, .vs-screen { position: relative; }
.vs-region-note { padding: var(--vs-space-4) var(--vs-pane-pad); }
/* An empty document region centres its sentence and action, a little above the middle. */
.vs-document-region:has(> .vs-empty-state) { display: flex; flex-direction: column; justify-content: center; padding-bottom: 10vh; }
.vs-document-region > .vs-empty-state { gap: var(--vs-space-3); }
.vs-document-region > .vs-empty-state .vs-empty-title { font-size: var(--vs-text-lg); }
.vs-editor { max-width: 52rem; margin: 0 auto; padding: 0 0 var(--vs-space-8); }
/* The header is one line, pinned: the title gives way first, the actions never wrap or leave it. */
.vs-doc-head { position: sticky; top: 0; z-index: 3; height: calc(var(--vs-control-h) + 2 * var(--vs-space-3)); box-sizing: border-box;
  padding: var(--vs-space-3) var(--vs-pane-pad); display: flex; align-items: center; gap: var(--vs-space-3);
  background: var(--vs-bg); }
.vs-doc-back { flex: none; margin-inline-start: calc(-1 * var(--vs-space-2)); }
.vs-doc-title { min-width: 0; flex: 1 1 auto; overflow: hidden; display: flex; align-items: baseline; gap: var(--vs-space-3); }
.vs-root .vs-doc-title h1 { margin: 0; min-width: 3rem; font-size: var(--vs-text-lg); line-height: 1.3;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vs-doc-title .vs-status-line { flex: none; flex-wrap: nowrap; margin: 0; gap: var(--vs-space-2); white-space: nowrap; font-size: var(--vs-text-sm); }
.vs-doc-type { color: var(--vs-text-muted); }
/* "Saved" and "just now" read as one phrase. */
.vs-doc-title .vs-status-line .vs-doc-ago { margin-inline-start: calc(-1 * var(--vs-space-1)); }
.vs-doc-type::after { content: ''; display: inline-block; width: 1px; height: .8em; margin-inline-start: var(--vs-space-2); background: var(--vs-border); vertical-align: -.05em; }
.vs-doc-head .vs-actions { flex: none; flex-wrap: nowrap; gap: var(--vs-space-1); }
.vs-doc-views { position: sticky; top: calc(var(--vs-control-h) + 2 * var(--vs-space-3)); z-index: 2; background: var(--vs-bg); }
/* Who else is editing: faces and a few quiet words before the actions. Empty, it leaves the line. */
.vs-doc-presence { flex: none; display: flex; align-items: center; gap: var(--vs-space-2); font-size: var(--vs-text-sm); color: var(--vs-text-muted); white-space: nowrap; }
.vs-doc-presence:empty { position: absolute; }
.vs-presence-faces { display: inline-flex; }
.vs-presence-faces .vs-avatar { box-shadow: 0 0 0 2px var(--vs-bg); font-size: .5625rem; letter-spacing: -.02em; }
.vs-presence-faces .vs-avatar + .vs-avatar { margin-inline-start: -6px; }
/* As the document region narrows: the type and the save state go, then the Preview button keeps only its icon. */
@container (max-width: 44rem) {
  .vs-doc-type, .vs-doc-save { display: none; }
  /* The faces stay; the words are still read out and are in the tooltip. */
  .vs-presence-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
}
.vs-doc-badges { display: inline-flex; gap: var(--vs-space-2); align-items: center; min-width: 0; }
.vs-doc-badges:empty { display: none; }
@container (max-width: 34rem) {
  .vs-doc-preview .vs-btn-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .vs-doc-preview { padding-inline: 0; width: var(--vs-control-h); justify-content: center; }
  .vs-doc-head { gap: var(--vs-space-2); }
}
.vs-doc-description { color: var(--vs-text-muted); font-size: var(--vs-text-sm); margin: 0; }
.vs-editor-body { padding: var(--vs-space-4) var(--vs-pane-pad); display: flex; flex-direction: column; gap: var(--vs-space-4); }
.vs-editor-body > .vs-banner { margin: 0; }
.vs-skeleton-field { display: flex; flex-direction: column; gap: var(--vs-space-2); }
.vs-editor-loading .vs-doc-title { flex-direction: column; align-items: flex-start; gap: var(--vs-space-1); }
.vs-skeleton-tabs { display: flex; gap: var(--vs-space-4); align-items: center; height: var(--vs-control-h); padding: 0 var(--vs-pane-pad); border-bottom: 1px solid var(--vs-border); }
.vs-problems .vs-rows, .vs-used-by .vs-rows { border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); background: var(--vs-surface); overflow: hidden; }
.vs-screen { overflow: auto; padding: var(--vs-space-4) var(--vs-pane-pad); }
.vs-screen > * { max-width: 60rem; margin-inline: auto; }
.vs-screen-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--vs-space-4); flex-wrap: wrap; margin-bottom: var(--vs-space-3); }
.vs-screen-head h1 { font-size: var(--vs-text-xl); }
/* The login screen: one card in the middle of the window, in either scheme. */
.vs-login { min-height: 100vh; box-sizing: border-box; display: grid; place-items: center; padding: var(--vs-space-6) var(--vs-space-4);
  background: var(--vs-bg); }
.vs-login-card { width: min(22rem, 100%); box-sizing: border-box; display: flex; flex-direction: column; align-items: stretch; gap: var(--vs-space-3);
  padding: var(--vs-space-6); background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: var(--vs-radius-lg);
  box-shadow: var(--vs-shadow-1, none); text-align: center; }
.vs-login-mark { align-self: center; display: inline-flex; align-items: center; justify-content: center; width: 2.5rem; height: 2.5rem;
  border-radius: var(--vs-radius-md); background: var(--vs-text); color: var(--vs-bg); font-weight: 700; font-size: var(--vs-text-lg); }
.vs-login-logo { align-self: center; max-width: 10rem; max-height: 2.5rem; object-fit: contain; }
.vs-root .vs-login-card h1 { margin: var(--vs-space-2) 0 0; font-size: var(--vs-text-xl); line-height: 1.25; }
.vs-root .vs-login-note { margin: 0 0 var(--vs-space-2); color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vs-login-actions { display: flex; flex-direction: column; gap: var(--vs-space-2); }
.vs-login-actions .vs-btn { justify-content: center; width: 100%; box-sizing: border-box; }
.vs-login > h1, .vs-login > p { text-align: center; }

/* Under 640 px: one region at a time. */
.vs-narrow { display: flex; flex-direction: column; min-height: 0; }
.vs-narrow > .vs-pane, .vs-narrow > .vs-document-region { flex: 1; min-height: 0; }
.vs-narrow-split { height: 70vh; flex: none; border-top: 1px solid var(--vs-border); }
.vs-narrow-back { padding: var(--vs-space-1) var(--vs-space-2); border-bottom: 1px solid var(--vs-border); background: var(--vs-surface); }

.vs-muted { color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vs-root .vs-text-danger { color: var(--vs-danger-text); }
.vs-empty { color: var(--vs-text-muted); padding: 1rem 0; }
.vs-row { display: inline-flex; gap: .4rem; align-items: center; }
.vs-status-line { display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; margin: .25rem 0 0; }
.vs-actions { display: flex; gap: var(--vs-space-2); align-items: center; flex-wrap: wrap; }

/* The form: sections, then a grid of fields where short ones sit two to a row. */
.vs-form { display: flex; flex-direction: column; gap: var(--vs-space-5); }
.vs-form-nav { display: flex; flex-wrap: wrap; gap: var(--vs-space-1); margin: calc(-1 * var(--vs-space-2)) 0 0 calc(-1 * var(--vs-space-2)); }
.vs-form-nav .vs-badge { margin-inline-start: var(--vs-space-1); }
/* The section links are a way through the form, so they are quieter than the section headings they lead to. */
.vs-form-nav .vs-btn { color: var(--vs-text-muted); font-weight: 400; }
.vs-form-nav .vs-btn:hover { color: var(--vs-text); }
.vs-form-section { display: flex; flex-direction: column; gap: var(--vs-space-3); scroll-margin-top: calc(2 * var(--vs-control-h) + 2 * var(--vs-space-3) + var(--vs-control-h) + var(--vs-space-4)); }
.vs-form-section + .vs-form-section { padding-top: var(--vs-space-5); border-top: 1px solid var(--vs-border); }
.vs-form-section-head h2 { font-size: var(--vs-text-md); font-weight: 600; margin: 0; }
.vs-form-section-head .vs-field-help { margin-top: var(--vs-space-1); }
.vs-form-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--vs-field-gap) var(--vs-space-4); container-type: inline-size; }
.vs-form-cell { grid-column: 1 / -1; min-width: 0; }
.vs-form-cell-half { grid-column: auto; }
/* A field opened from the preview page is marked for a moment. */
.vs-form-cell-found { animation: vs-found 1.6s ease-out; border-radius: var(--vs-radius-sm); }
@keyframes vs-found { from { box-shadow: 0 0 0 3px var(--vs-focus); } to { box-shadow: 0 0 0 3px transparent; } }
@media (prefers-reduced-motion: reduce) { .vs-form-cell-found { animation-duration: 0.01s; } }
/* A checkbox beside a control in a half-width pair sits level with that control, under a blank label line. */
.vs-form-cell-half > .vs-field-inline > .vs-field-spacer { display: flex; }
@container (max-width: 30rem) { .vs-form-cell-half { grid-column: 1 / -1; } .vs-form-cell-half > .vs-field-inline > .vs-field-spacer { display: none; } }
.vs-form-cell > .vs-field { height: 100%; }
fieldset.vs-field-set { border: 0; margin: 0; padding: 0; min-width: 0; }
fieldset.vs-field-set > legend.vs-field-label { padding: 0; margin-bottom: var(--vs-space-1); }
/* Plugins' markers sit on the legend's line, at its end, outside the legend so they are not part of the group's name. */
fieldset.vs-field-marked { position: relative; }
fieldset.vs-field-marked > legend.vs-field-label { padding-inline-end: var(--vs-space-8); }
fieldset.vs-field-set > .vs-field-markers { position: absolute; inset-block-start: 0; inset-inline-end: 0; }
.vs-field-note { color: var(--vs-text-muted); font-size: var(--vs-text-sm); margin: 0; }
.vs-nested { border-left: 2px solid var(--vs-border); padding-left: var(--vs-space-3); display: flex; flex-direction: column; gap: var(--vs-field-gap); }
.vs-locale-field { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
.vs-locale-field > .vs-locale-one { grid-area: 1 / 1 / 2 / 3; min-width: 0; }
.vs-locale-field > .vs-locale-switch { grid-area: 1 / 2; z-index: 1; align-self: start; display: flex; gap: 2px; margin-top: -4px; }
.vs-locale-field > .vs-field-errors { grid-column: 1 / -1; }
.vs-locale-tab { height: 24px; min-width: 32px; padding: 0 var(--vs-space-1); gap: 3px; font-size: var(--vs-text-xs); font-weight: 500; letter-spacing: .04em; color: var(--vs-text-muted); }
.vs-locale-tab[aria-pressed="true"] { background: var(--vs-selected); color: var(--vs-text); }
.vs-locale-mark { width: 6px; height: 6px; border-radius: 50%; box-sizing: border-box; flex: none; }
.vs-locale-empty { border: 1px solid currentColor; }
.vs-locale-problem { background: var(--vs-danger); }
.vs-add { display: flex; flex-wrap: wrap; gap: var(--vs-space-1); }
.vs-list + .vs-add { margin-top: var(--vs-space-1); }
.vs-scalar-list { display: flex; flex-direction: column; gap: var(--vs-space-2); }
.vs-scalar-item { display: flex; gap: var(--vs-space-1); align-items: flex-end; }
.vs-scalar-item > .vs-field { flex: 1; }
.vs-scalar-item .vs-field-label { font-weight: 400; font-size: var(--vs-text-sm); color: var(--vs-text-muted); }

/* A list of strings as tokens, in one box that looks like an input. */
.vs-tokens { display: flex; flex-wrap: wrap; align-items: center; gap: var(--vs-space-1); min-height: var(--vs-control-h);
  padding: 2px var(--vs-space-1); cursor: text;
  border: 1px solid var(--vs-border-strong); border-radius: var(--vs-radius-md); background: var(--vs-field); }
.vs-tokens:hover { border-color: var(--vs-text-faint); }
.vs-tokens:focus-within:has(.vs-token-input:focus-visible) { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: -1px; }
.vs-field-invalid .vs-tokens { border-color: var(--vs-danger); }
.vs-tokens-readonly { cursor: default; }
.vs-token-list { display: contents; list-style: none; }
.vs-token { display: inline-flex; align-items: center; gap: 2px; max-width: 100%; min-height: calc(var(--vs-control-h) - 8px);
  padding: 0 2px 0 var(--vs-space-2); border-radius: var(--vs-radius-sm); background: var(--vs-surface-sunken);
  border: 1px solid var(--vs-border); cursor: default; }
.vs-tokens-readonly .vs-token { padding-inline-end: var(--vs-space-2); }
.vs-token-invalid { border-color: var(--vs-danger); }
.vs-token-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vs-token-remove { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; flex: none;
  padding: 0; border: 0; border-radius: var(--vs-radius-sm); background: none; color: var(--vs-text-muted); cursor: pointer; }
.vs-token-remove:hover { background: var(--vs-hover); color: var(--vs-text); }
.vs-token-remove .vs-icon-svg { width: 12px; height: 12px; }
.vs-tokens .vs-token-input { flex: 1 1 6rem; min-width: 6rem; width: auto; min-height: calc(var(--vs-control-h) - 6px);
  padding: 0 var(--vs-space-1); border: 0; background: transparent; }
.vs-tokens .vs-token-input:focus-visible { outline: none; }

/* Block lists. */
.vs-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--vs-space-1); }
.vs-item { position: relative; border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); background: var(--vs-surface); }
.vs-item-handle { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 24px;
  margin-inline-end: calc(-1 * var(--vs-space-1)); color: var(--vs-text-faint); cursor: grab; touch-action: none; border-radius: var(--vs-radius-sm); }
.vs-item-handle:hover { color: var(--vs-text); background: var(--vs-hover); }
.vs-list-dragging { user-select: none; }
.vs-item-handle-active { cursor: grabbing; color: var(--vs-text); }
.vs-item-dragging { opacity: .45; }
/* Where a dragged item would land: a line in the gap, in the text colour, as every mark is. */
.vs-item[data-drop]::after { content: ''; position: absolute; left: 0; right: 0; height: 2px; border-radius: 1px; background: var(--vs-text); pointer-events: none; }
.vs-item[data-drop="before"]::after { top: calc(-1 * var(--vs-space-1) / 2 - 2px); }
.vs-item[data-drop="after"]::after { bottom: calc(-1 * var(--vs-space-1) / 2 - 2px); }
/* The insert point in the gap above an item: a line and a plus that show on hover. */
.vs-insert { position: absolute; z-index: 1; left: var(--vs-space-4); right: var(--vs-space-4); top: calc(-1 * var(--vs-space-1) / 2 - 8px); height: 16px;
  display: flex; align-items: center; justify-content: center; padding: 0; border: 0; background: none; color: var(--vs-text); cursor: pointer; opacity: 0;
  transition: opacity var(--vs-duration); }
.vs-insert::before { content: ''; position: absolute; left: 0; right: 0; top: 50%; height: 1px; background: currentColor; }
.vs-insert > .vs-icon-svg { position: relative; width: 16px; height: 16px; padding: 2px; border-radius: 50%; background: var(--vs-surface-raised); box-shadow: 0 0 0 1px currentColor; }
.vs-insert:hover, .vs-insert:focus-visible, .vs-insert[data-popup-open] { opacity: 1; }
.vs-list-dragging .vs-insert { display: none; }
@media (hover: none) { .vs-insert { display: none; } }
.vs-item-head { display: flex; align-items: center; justify-content: space-between; gap: var(--vs-space-2);
  min-height: var(--vs-row-h); padding: 0 var(--vs-space-1) 0 var(--vs-space-1); }
.vs-item-title, .vs-item-toggle { display: flex; align-items: center; gap: var(--vs-space-2); min-width: 0; flex: 1; }
.vs-item-title { padding-inline-start: var(--vs-space-1); }
.vs-item-toggle { border: 0; background: none; cursor: pointer; text-align: start; color: inherit; font: inherit;
  min-height: var(--vs-control-h-sm); padding: 0 var(--vs-space-1); border-radius: var(--vs-radius-sm); }
.vs-item-toggle:hover { background: var(--vs-hover); }
.vs-item-toggle > .vs-icon-svg { flex: none; color: var(--vs-text-muted); }
.vs-item-kind { font-weight: 500; flex: none; }
.vs-item-summary { color: var(--vs-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
.vs-item-actions { display: inline-flex; gap: 2px; align-items: center; flex-shrink: 0; }
.vs-item-head .vs-item-actions { opacity: .55; transition: opacity var(--vs-duration); }
.vs-item:hover .vs-item-actions, .vs-item-head:focus-within .vs-item-actions { opacity: 1; }
.vs-item-body { padding: var(--vs-space-3); border-top: 1px solid var(--vs-border); background: var(--vs-bg);
  border-radius: 0 0 var(--vs-radius-md) var(--vs-radius-md); display: flex; flex-direction: column; gap: var(--vs-field-gap); }

/* References and assets. */
.vs-ref { display: flex; align-items: center; gap: var(--vs-space-2); min-height: var(--vs-row-h); flex-wrap: wrap;
  padding: var(--vs-space-1) var(--vs-space-1) var(--vs-space-1) var(--vs-space-2);
  border: 1px solid var(--vs-border-strong); border-radius: var(--vs-radius-md); background: var(--vs-field); }
.vs-ref-empty { border-style: dashed; }
.vs-ref-mark { display: inline-flex; color: var(--vs-warn-text); }
.vs-ref-main { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.vs-ref-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vs-ref-meta { color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vs-ref .vs-link { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.vs-drop-over { outline: 2px dashed var(--vs-focus); outline-offset: 2px; }
.vs-thumb { display: inline-flex; width: 2.5rem; height: 2.5rem; align-items: center; justify-content: center; flex-shrink: 0;
  border: 1px solid var(--vs-border); border-radius: var(--vs-radius-sm); overflow: hidden; background: var(--vs-bg); color: var(--vs-text-muted); }
.vs-thumb img { width: 100%; height: 100%; object-fit: cover; }
.vs-asset-thumb { width: 4rem; height: 4rem; }
.vs-row-thumb { width: 2rem; height: 2rem; }
/* A row with no picture keeps a quiet frame, not a filled square, so it reads as empty in both schemes. */
.vs-thumb:empty { background: transparent; border-style: dashed; }
.vs-row-langs { display: inline-flex; gap: 2px; }
.vs-row-lang { padding: 0 3px; border: 1px solid var(--vs-border-strong); border-radius: var(--vs-radius-sm); font-size: 11px; line-height: 15px;
  font-family: var(--vs-font-mono); color: var(--vs-text-muted); }
.vs-row-lang[data-missing] { border-style: dashed; border-color: var(--vs-border); text-decoration: line-through; }
.vs-asset-summary { display: flex; gap: var(--vs-space-3); align-items: center; }
.vs-asset-summary .vs-thumb { width: 6rem; height: 6rem; }

/* The picker. */
.vs-picker { display: flex; flex-direction: column; gap: var(--vs-space-2); min-height: 18rem; }
.vs-pick-list { max-height: 50vh; overflow: auto; margin: 0 calc(-1 * var(--vs-space-2)); }
.vs-pick-list .vs-list-row { width: 100%; }
.vs-pick-list .vs-pick-active { background: var(--vs-hover); }
.vs-pick-list .vs-thumb { width: 2rem; height: 2rem; }
.vs-picker.vs-drop-over { outline-offset: 4px; border-radius: var(--vs-radius-md); }
.vs-pick-grid { list-style: none; margin: 0; padding: 2px; display: grid; grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
  gap: var(--vs-space-2); max-height: 55vh; overflow: auto; }
.vs-pick-card { display: flex; flex-direction: column; gap: 2px; width: 100%; padding: var(--vs-space-1); text-align: start; cursor: pointer;
  font: inherit; color: inherit; background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); }
.vs-pick-card:focus-visible { outline-offset: 1px; }
.vs-pick-card.vs-pick-active { background: var(--vs-hover); border-color: var(--vs-text-faint); }
.vs-pick-card .vs-thumb { width: 100%; height: 6.5rem; margin-bottom: var(--vs-space-1); }
.vs-pick-card-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 2px; }
.vs-pick-card-meta { color: var(--vs-text-muted); font-size: var(--vs-text-xs); padding: 0 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vs-pick-drop { display: flex; align-items: center; gap: var(--vs-space-1); }

/* The "Add block" menu: a search field over the kinds. */
.vs-add-menu { padding: 0; width: 18rem; }
.vs-add-search { display: flex; align-items: center; gap: var(--vs-space-2); padding: 0 var(--vs-space-2); border-bottom: 1px solid var(--vs-border); color: var(--vs-text-muted); }
.vs-add-input { flex: 1; min-width: 0; height: var(--vs-control-h); border: 0; background: transparent; color: var(--vs-text); font: inherit; }
.vs-add-input:focus-visible { outline: none; }
.vs-add-search:has(.vs-add-input:focus-visible) { box-shadow: inset 0 -2px 0 var(--vs-focus); }
.vs-add-list { max-height: min(20rem, 50vh); overflow: auto; padding: var(--vs-space-1); }
.vs-add-option { display: flex; flex-direction: column; justify-content: center; min-height: var(--vs-control-h); padding: 2px var(--vs-space-2);
  border-radius: var(--vs-radius-sm); cursor: pointer; }
.vs-add-option[aria-selected="true"] { background: var(--vs-selected); }
.vs-add-option-hint { color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vs-add-empty { padding: var(--vs-space-3); color: var(--vs-text-muted); text-align: center; }

/* Crop and focus point. */
.vs-framing { display: flex; flex-direction: column; gap: var(--vs-space-4); }
.vs-framing-main { display: grid; grid-template-columns: minmax(0, 1fr) 11rem; gap: var(--vs-space-4); align-items: start; }
@media (max-width: 640px) { .vs-framing-main { grid-template-columns: 1fr; } }
.vs-framing-stage { position: relative; justify-self: center; max-width: 100%; touch-action: none; cursor: crosshair; user-select: none;
  background: var(--vs-surface-sunken); border-radius: var(--vs-radius-sm); overflow: hidden; line-height: 0; }
.vs-framing-stage img { display: block; max-width: 100%; max-height: 50vh; }
.vs-framing-crop { position: absolute; box-shadow: 0 0 0 100vmax var(--vs-backdrop); outline: 1px solid var(--vs-surface-raised); pointer-events: none; }
/* Handles on the crop's edges and corners: 24 px to grab, mostly inside the crop so the image's edge never clips
   them, with a light mark and a dark edge to see on any image. */
.vs-framing-handle { position: absolute; width: 24px; height: 24px; pointer-events: auto; touch-action: none; z-index: 1; }
.vs-framing-handle::after { content: ''; position: absolute; background: var(--vs-surface-raised); box-shadow: 0 0 0 1px var(--vs-text); border-radius: 2px; }
.vs-framing-handle-n, .vs-framing-handle-s { left: 50%; margin-left: -12px; cursor: ns-resize; }
.vs-framing-handle-w, .vs-framing-handle-e { top: 50%; margin-top: -12px; cursor: ew-resize; }
.vs-framing-handle-n, .vs-framing-handle-nw, .vs-framing-handle-ne { top: -3px; }
.vs-framing-handle-s, .vs-framing-handle-sw, .vs-framing-handle-se { bottom: -3px; }
.vs-framing-handle-w, .vs-framing-handle-nw, .vs-framing-handle-sw { left: -3px; }
.vs-framing-handle-e, .vs-framing-handle-ne, .vs-framing-handle-se { right: -3px; }
.vs-framing-handle-nw, .vs-framing-handle-se { cursor: nwse-resize; }
.vs-framing-handle-ne, .vs-framing-handle-sw { cursor: nesw-resize; }
.vs-framing-handle-n::after { left: 2px; right: 2px; top: 1px; height: 4px; }
.vs-framing-handle-s::after { left: 2px; right: 2px; bottom: 1px; height: 4px; }
.vs-framing-handle-w::after { top: 2px; bottom: 2px; left: 1px; width: 4px; }
.vs-framing-handle-e::after { top: 2px; bottom: 2px; right: 1px; width: 4px; }
.vs-framing-handle-nw::after, .vs-framing-handle-ne::after, .vs-framing-handle-sw::after, .vs-framing-handle-se::after { width: 10px; height: 10px; }
.vs-framing-handle-nw::after { top: 1px; left: 1px; } .vs-framing-handle-ne::after { top: 1px; right: 1px; }
.vs-framing-handle-sw::after { bottom: 1px; left: 1px; } .vs-framing-handle-se::after { bottom: 1px; right: 1px; }
.vs-framing-sides { display: flex; flex-direction: column; gap: var(--vs-space-2); }
.vs-framing-previews { display: flex; flex-wrap: wrap; gap: var(--vs-space-3); align-items: flex-end; }
.vs-framing-previews > .vs-field-label { flex-basis: 100%; margin: 0; }
.vs-framing-preview { margin: 0; display: flex; flex-direction: column; gap: var(--vs-space-1); color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vs-framing-box { position: relative; display: block; height: 6rem; overflow: hidden; border-radius: var(--vs-radius-sm); border: 1px solid var(--vs-border); }
.vs-framing-box img { position: absolute; max-width: none; }

/* Rich text. */
.vs-rich { border: 1px solid var(--vs-border-strong); border-radius: var(--vs-radius-md); background: var(--vs-field); }
.vs-field-invalid .vs-rich { border-color: var(--vs-danger); }
.vs-rich-toolbar { position: sticky; top: calc(2 * var(--vs-control-h) + 3 * var(--vs-space-3)); z-index: 1; gap: 2px; padding: var(--vs-space-1);
  border-bottom: 1px solid var(--vs-border); background: var(--vs-surface); border-radius: var(--vs-radius-md) var(--vs-radius-md) 0 0; }
.vs-rt-gap { width: 1px; align-self: stretch; margin: 2px var(--vs-space-1); background: var(--vs-border); }
.vs-rt-push { margin-inline-start: auto; background: transparent; }
/* Where the toolbar may wrap, a rule could end up alone at the end of a line, so groups are kept apart by space only. */
@container (max-width: 40rem) { .vs-rt-gap { background: transparent; } }
.vs-rt-tool[aria-pressed="true"] { background: var(--vs-selected); color: var(--vs-text); }
.vs-rt-select { width: auto; min-width: 8.5rem; height: var(--vs-control-h-sm); }
.vs-rt-letter { font-weight: 600; font-size: var(--vs-text-sm); line-height: 1; }
.vs-rich-editable { padding: var(--vs-space-2) var(--vs-space-3); min-height: 8rem; outline: none; }
.vs-rich-editable:focus-visible { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: -2px; border-radius: 0 0 var(--vs-radius-md) var(--vs-radius-md); }
.vs-rich-editable p, .vs-rich-editable h1, .vs-rich-editable h2, .vs-rich-editable h3, .vs-rich-editable h4,
.vs-rich-editable h5, .vs-rich-editable h6, .vs-rich-editable blockquote { margin: 0 0 .6em; }
.vs-rich-editable h1 { font-size: 1.6em; } .vs-rich-editable h2 { font-size: 1.35em; }
.vs-rich-editable h3 { font-size: 1.15em; font-weight: 700; } .vs-rich-editable h4 { font-size: 1em; font-weight: 700; }
.vs-rich-editable blockquote { border-left: 3px solid var(--vs-border); padding-left: .8em; color: var(--vs-text-muted); }
.vs-rich-editable code { font-family: var(--vs-font-mono); background: var(--vs-hover); padding: 0 .2em; border-radius: 3px; }
.vs-rich-li { display: list-item; margin-bottom: .2em; }
.vs-rich-li-bullet { list-style: disc; } .vs-rich-li-number { list-style: decimal; }
.vs-rich-annotation { color: var(--vs-text); text-decoration: underline; text-underline-offset: 2px; }
.vs-rich-block { margin: 0 0 .6em; border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); background: var(--vs-surface); }
.vs-rich-block-selected { outline: var(--vs-focus-width) solid var(--vs-focus); }
.vs-rich-block-inner { display: flex; align-items: center; gap: var(--vs-space-2); padding: var(--vs-space-1) var(--vs-space-1) var(--vs-space-1) var(--vs-space-3); }
.vs-rich-block-inner .vs-item-summary { flex: 1; }
.vs-rich-full { position: fixed; inset: 0; z-index: calc(var(--vs-z-overlay) - 1); display: flex; flex-direction: column; border: 0; border-radius: 0; }
.vs-rich-full-title { margin: 0; padding: var(--vs-space-2) max(var(--vs-space-4), calc((100% - 46rem) / 2)); font-weight: 600; background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); }
.vs-rich-full .vs-rich-toolbar { position: static; border-radius: 0; padding-inline: calc(max(var(--vs-space-4), (100% - 46rem) / 2) - var(--vs-space-1)); }
.vs-rich-full .vs-rich-editable { flex: 1; overflow: auto; min-height: 0; padding: var(--vs-space-6) max(var(--vs-space-4), calc((100% - 46rem) / 2)); font-size: var(--vs-text-md); line-height: 1.6; }
.vs-rich-full .vs-rich-editable:focus-visible { border-radius: 0; }
.vs-rt-link-to { margin-bottom: var(--vs-field-gap); }
.vs-json-tabs { margin-bottom: var(--vs-space-2); }
.vs-json { margin: 0; max-height: 60vh; overflow: auto; padding: var(--vs-space-3); white-space: pre; font-family: var(--vs-font-mono); font-size: var(--vs-text-xs); line-height: 1.5;
  background: var(--vs-surface-sunken); border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); }
.vs-json:focus-visible { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: 1px; }
.vs-dialog-aside { margin-inline-end: auto; }

/* The media library. */
.vs-media-screen { display: flex; flex-direction: column; gap: var(--vs-space-3); min-height: 100%; border-radius: var(--vs-radius-md); }
.vs-media-tools { display: flex; gap: var(--vs-space-2); align-items: center; flex-wrap: wrap; }
.vs-media-tools > .vs-input:not(.vs-select) { flex: 1 1 14rem; max-width: 24rem; }
.vs-media-tools > .vs-select { flex: none; width: auto; min-width: 8rem; }
.vs-media { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr)); gap: var(--vs-space-3); }
.vs-media > li { position: relative; min-width: 0; }
.vs-media-card { display: flex; flex-direction: column; gap: 2px; padding: var(--vs-space-1); border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md);
  background: var(--vs-surface); text-decoration: none; color: var(--vs-text); height: 100%; }
.vs-media-card:hover { background: var(--vs-hover); }
.vs-media-chosen .vs-media-card { background: var(--vs-selected); border-color: var(--vs-border-strong); }
.vs-media-card .vs-thumb { width: 100%; height: auto; aspect-ratio: 4 / 3; margin-bottom: var(--vs-space-1); border-radius: var(--vs-radius-sm); background: var(--vs-surface-sunken); }
.vs-media-card .vs-thumb img { object-fit: contain; }
.vs-media-card .vs-thumb .vs-icon-svg { width: 1.75rem; height: 1.75rem; color: var(--vs-text-muted); }
.vs-media-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 2px; }
.vs-media-meta { color: var(--vs-text-muted); font-size: var(--vs-text-xs); padding: 0 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The box to choose a file shows on hover, on focus, and once anything is chosen. */
.vs-media-check { position: absolute; top: calc(var(--vs-space-1) + 6px); left: calc(var(--vs-space-1) + 6px); display: inline-flex;
  padding: 4px; border-radius: var(--vs-radius-sm); background: var(--vs-surface); box-shadow: 0 0 0 1px var(--vs-border); opacity: 0; }
.vs-media > li:hover .vs-media-check, .vs-media-check:focus-within, .vs-media-choosing .vs-media-check { opacity: 1; }
@media (hover: none) { .vs-media-check { opacity: 1; } }

/* Choosing several rows or files. */
.vs-select-bar { display: flex; align-items: center; gap: var(--vs-space-3); min-height: 2rem; padding: 0 var(--vs-space-2);
  border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); background: var(--vs-surface); font-size: var(--vs-text-sm); }
.vs-select-actions { display: flex; align-items: center; gap: var(--vs-space-1); margin-inline-start: auto; }
/* Also inside .vs-rows, whose items are display: block. */
.vs-pick-row, .vs-rows > .vs-pick-row { display: flex; align-items: center; gap: var(--vs-space-1); padding-inline-start: var(--vs-space-2); }
.vs-pick-row > .vs-list-row { flex: 1; min-width: 0; }
.vs-pick-gap { width: 16px; flex: none; }
.vs-drafts { list-style: none; margin: 0; padding: 0; border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); background: var(--vs-surface); overflow: hidden; }
.vs-drafts > li + li { border-top: 1px solid var(--vs-border); }
.vs-drafts-screen { display: flex; flex-direction: column; gap: var(--vs-space-3); }
.vs-drafts-screen .vs-screen-head { margin-bottom: 0; }

/* The preview. */
.vs-preview { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--vs-surface); container-type: inline-size; }
.vs-preview-head { display: flex; justify-content: space-between; align-items: center; gap: var(--vs-space-2);
  height: calc(var(--vs-control-h) + var(--vs-space-2)); padding: 0 var(--vs-space-2) 0 var(--vs-pane-pad); border-bottom: 1px solid var(--vs-border); }
.vs-preview-head > strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vs-preview-actions { display: inline-flex; flex: none; align-items: center; gap: var(--vs-space-1); }
/* A narrow pane keeps every control: "Open in a new tab" keeps only its icon. */
@container (max-width: 30rem) {
  .vs-preview-open .vs-btn-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .vs-preview-open { padding-inline: 0; width: var(--vs-control-h); justify-content: center; }
}
.vs-preview-nav { display: flex; align-items: center; gap: var(--vs-space-1); padding: var(--vs-space-1) var(--vs-space-2); border-bottom: 1px solid var(--vs-border); }
.vs-preview-address { flex: 1; min-width: 0; font-family: var(--vs-font-mono); font-size: var(--vs-text-xs); }
.vs-preview-hint { margin: 0; padding: var(--vs-space-1) var(--vs-pane-pad); color: var(--vs-text-muted); font-size: var(--vs-text-xs); border-bottom: 1px solid var(--vs-border); }
.vs-preview > .vs-banner, .vs-preview > .vs-empty-state { margin: var(--vs-space-3) var(--vs-pane-pad); }
/* A site preview paints its own background; an empty frame takes the raised surface, not a white rectangle in dark mode. */
.vs-preview-frame { flex: 1; width: 100%; border: 0; background: var(--vs-surface-raised); }
.vs-preview-body { flex: 1; min-height: 0; display: flex; justify-content: center; background: var(--vs-surface-sunken); overflow: auto; }
.vs-preview-body > .vs-preview-frame { flex: none; height: 100%; }

/* History: the timeline beside the comparison, each taking the document's width between them. */
.vs-history { display: grid; grid-template-columns: minmax(13rem, 17rem) minmax(0, 1fr); gap: var(--vs-space-4); align-items: start; }
.vs-history-empty { display: block; }
@container (max-width: 640px) { .vs-history { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 720px) { .vs-history { grid-template-columns: minmax(0, 1fr); } }
.vs-history-list { display: flex; flex-direction: column; gap: var(--vs-space-3); position: sticky; top: 0; max-height: calc(100vh - 9rem); overflow: auto; }
.vs-history-day { display: flex; flex-direction: column; gap: var(--vs-space-1); }
.vs-history-day-title { margin: 0; font-size: var(--vs-text-xs); font-weight: 500; color: var(--vs-text-muted); text-transform: uppercase; letter-spacing: .04em; }
.vs-timeline { list-style: none; margin: 0; padding: 0; border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); background: var(--vs-surface); overflow: hidden; }
.vs-timeline > li + li { border-top: 1px solid var(--vs-border); }
.vs-timeline-entry { width: 100%; }
.vs-timeline-entry[aria-disabled="true"] { color: var(--vs-text-muted); }
.vs-history-detail { min-width: 0; display: flex; flex-direction: column; gap: var(--vs-space-3); }
.vs-history-head { display: flex; justify-content: space-between; align-items: center; gap: var(--vs-space-3); flex-wrap: wrap; }
.vs-history-tools { display: flex; align-items: center; gap: var(--vs-space-2); flex-wrap: wrap; }
.vs-history-against { width: auto; min-width: 14rem; max-width: 100%; }
.vs-history-count { margin-inline-start: auto; }

/* The comparison, in history, a conflict and a refused publish. */
.vs-table.vs-compare { table-layout: fixed; border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); overflow: hidden; }
.vs-compare tbody th { color: var(--vs-text-muted); }
.vs-compare-side { display: flex; flex-direction: column; align-items: flex-start; gap: var(--vs-space-1); }
.vs-compare-value { white-space: pre-wrap; overflow-wrap: anywhere; }
.vs-compare-unset { color: var(--vs-text-faint); font-style: italic; }
.vs-compare td.vs-selected { box-shadow: inset 2px 0 0 var(--vs-text); }
/* The kept side's button carries the check, so the table's own mark would say it twice. */
.vs-compare .vs-table-mark { display: none; }
.vs-banner .vs-compare { margin: var(--vs-space-2) 0; color: var(--vs-text); }

/* A conflict takes the document's place until it is settled. */
.vs-conflict { display: flex; flex-direction: column; gap: var(--vs-space-3); }
.vs-conflict-actions { display: flex; align-items: center; gap: var(--vs-space-2); flex-wrap: wrap; }
.vs-conflict-actions > .vs-muted { margin-inline-start: auto; }

/* Older screens still on these: the drafts screen, sign-in again. */
.vs-banner { margin: 0; }
.vs-banner ul { margin: 0 0 .5rem; padding-left: 1.2rem; }
.vs-editor-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
.vs-table { width: 100%; border-collapse: collapse; background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 10px; overflow: hidden; table-layout: auto; }
.vs-table th { text-align: start; font-size: var(--vs-text-sm); color: var(--vs-text-muted); font-weight: 500; }
.vs-table th, .vs-table td { padding: .55rem .8rem; border-bottom: 1px solid var(--vs-border); }
.vs-table tr:last-child td { border-bottom: 0; }
.vs-pager { display: flex; justify-content: space-between; align-items: center; margin-top: .75rem; }
.vs-signin-again { margin: 0; border-radius: 0; border-width: 0 0 1px; }
.vs-kept { margin: 0; border-radius: 0; border-width: 0 0 1px; display: grid; gap: var(--vs-space-2); }
.vs-kept-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--vs-space-2); }
.vs-kept-row p { margin: 0; flex: 1 1 16rem; }
.vs-signin-again p { margin: 0 0 .5rem; }

/* Older class names: the M2 screens not yet reworked, and the inputs of @vandracms/fields. */
.vs-button { display: inline-flex; align-items: center; gap: .3rem; padding: 0 var(--vs-space-3); border-radius: var(--vs-radius-md);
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
.vs-link { border: 0; background: none; padding: 0; color: var(--vs-text); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; text-align: start; font: inherit; }
/* A badge with no tone is a draft; .vs-badge-warn has meant "problems" since M1, so it takes the danger tokens. */
.vs-badge:not([class*="vs-badge-"]) { background: var(--vs-warn-bg); border-color: var(--vs-warn-border); color: var(--vs-warn-text); }
.vs-badge.vs-badge-warn { background: var(--vs-danger-bg); border-color: var(--vs-danger-border); color: var(--vs-danger-text); }
div.vs-field:not(:has(> .vs-field-label-row)) { display: flex; flex-direction: column; gap: var(--vs-space-1); }
.vs-label { display: block; font-weight: 500; }
.vs-required { color: var(--vs-danger-text); }
.vs-help { color: var(--vs-text-muted); font-size: var(--vs-text-sm); margin: 0; }
.vs-input-short { max-width: 18rem; }
.vs-issues { color: var(--vs-danger-text); font-size: var(--vs-text-sm); margin: 0; padding: 0; list-style: none; }
}
`
