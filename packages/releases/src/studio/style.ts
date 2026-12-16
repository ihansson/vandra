/** The plugin's few styles, on the Studio's tokens. */
export const STYLE = `
.vrel h1, .vrel h2 { margin: 0; }
.vrel-muted { color: var(--vs-text-muted); font-size: var(--vs-text-sm); margin: 0; }
.vrel-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--vs-space-3); flex-wrap: wrap; }
.vrel-title { display: flex; align-items: center; gap: var(--vs-space-2); flex-wrap: wrap; }
.vrel-actions { display: flex; gap: var(--vs-space-2); flex-wrap: wrap; }
.vrel-list { margin: 0; padding-left: var(--vs-space-4); display: flex; flex-direction: column; gap: var(--vs-space-1); }
.vrel-badge { display: inline-flex; align-items: center; gap: var(--vs-space-1); white-space: nowrap; max-width: 24em; overflow: hidden; text-overflow: ellipsis; }
.vrel-link { all: unset; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; text-decoration-color: var(--vs-border-strong); }
.vrel-link:hover { text-decoration-color: currentColor; }
.vrel-link:focus-visible { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: 2px; border-radius: var(--vs-radius-sm); }
.vrel-back { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: var(--vs-space-1); color: var(--vs-text-muted); font-size: var(--vs-text-sm); }
.vrel-back:hover { color: var(--vs-text); }
.vrel-back:focus-visible { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: 2px; border-radius: var(--vs-radius-sm); }
.vrel-url { font-family: var(--vs-font-mono); font-size: var(--vs-text-sm); word-break: break-all; color: var(--vs-text-muted); margin: 0; }
`
