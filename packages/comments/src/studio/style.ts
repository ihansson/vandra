/** The plugin's few styles, on the Studio's tokens, so they follow light and dark and both densities. */
export const STYLE = `
.vsc { display: flex; flex-direction: column; gap: var(--vs-space-4); max-width: 46rem; padding: var(--vs-space-1) 0; }
.vsc-heading { margin: 0; font-size: var(--vs-text-md); }
.vsc-subheading { margin: 0; font-size: var(--vs-text-sm); font-weight: 600; }
.vsc-subheading:focus { outline: none; }
.vsc-subheading:focus-visible { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: 2px; border-radius: var(--vs-radius-sm); }
.vsc-muted { color: var(--vs-text-muted); font-size: var(--vs-text-sm); margin: 0; }
.vsc-label { font-weight: 500; }
.vsc-new { display: flex; flex-direction: column; gap: var(--vs-space-2); }
.vsc-on { display: flex; align-items: center; gap: var(--vs-space-2); }
.vsc-on > :last-child { flex: 1; min-width: 0; max-width: 24rem; }
.vsc-composer { display: flex; flex-direction: column; gap: var(--vs-space-1); }
.vsc-composer-field { position: relative; }
.vsc-composer-field .vs-textarea { width: 100%; }
.vsc-composer-actions { display: flex; justify-content: flex-end; gap: var(--vs-space-2); }
.vsc-help { font-size: var(--vs-text-xs); }
.vsc-people { position: absolute; inset-inline: 0; top: calc(100% + 2px); z-index: var(--vs-z-overlay);
  list-style: none; margin: 0; padding: var(--vs-space-1); max-height: 14rem; overflow: auto;
  background: var(--vs-surface-raised); border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); box-shadow: var(--vs-shadow-2); }
.vsc-person { display: flex; align-items: baseline; justify-content: space-between; gap: var(--vs-space-2);
  min-height: var(--vs-row-h); padding: 0 var(--vs-space-2); border-radius: var(--vs-radius-sm); cursor: pointer; }
.vsc-person:hover { background: var(--vs-hover); }
.vsc-person-active { background: var(--vs-selected); }
.vsc-people-none { padding: var(--vs-space-1) var(--vs-space-2); color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vsc-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--vs-space-3); }
.vsc-thread { border: 1px solid var(--vs-border); border-radius: var(--vs-radius-md); padding: var(--vs-space-2) var(--vs-space-3); }
.vsc-thread-resolved { background: var(--vs-surface-sunken); }
.vsc-thread-head { display: flex; align-items: center; gap: var(--vs-space-2); margin-bottom: var(--vs-space-2); }
.vsc-messages { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--vs-space-2); }
.vsc-message-head { display: flex; align-items: center; gap: var(--vs-space-2); min-height: var(--vs-control-h); }
.vsc-author { font-weight: 500; }
.vsc-edit { margin-inline-start: auto; }
.vsc-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.vsc-text a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
.vsc-mention { font-weight: 600; }
.vsc-thread-actions { display: flex; gap: var(--vs-space-1); margin-top: var(--vs-space-1); }
.vsc-thread .vsc-composer { margin-top: var(--vs-space-2); }
.vsc-resolved { display: flex; flex-direction: column; gap: var(--vs-space-2); align-items: flex-start; }
.vsc-resolved > .vsc-list { align-self: stretch; }
.vsc-badge { display: inline-flex; align-items: center; gap: var(--vs-space-1); white-space: nowrap; }
`
