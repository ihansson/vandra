/** The plugin's few styles, on the Studio's tokens. */
export const STYLE = `
.vsch { padding: var(--vs-space-1) 0; }
.vsch h1, .vsch h2 { margin: 0; }
.vsch-muted { color: var(--vs-text-muted); font-size: var(--vs-text-sm); margin: 0; }
.vsch-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--vs-space-2); }
.vsch-row { display: flex; align-items: center; justify-content: space-between; gap: var(--vs-space-3);
  padding: var(--vs-space-2) var(--vs-space-3); border: 1px solid var(--vs-border); border-radius: var(--vs-radius-sm); }
.vsch-badge { display: inline-flex; align-items: center; gap: var(--vs-space-1); white-space: nowrap; }
.vsch-docs { display: flex; flex-direction: column; gap: var(--vs-space-1); }
.vsch-link { all: unset; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; text-decoration-color: var(--vs-border-strong); }
.vsch-link:hover { text-decoration-color: currentColor; }
.vsch-link:focus-visible { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: 2px; border-radius: var(--vs-radius-sm); }
`
