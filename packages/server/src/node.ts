/**
 * `@vandracms/server/node`: the parts of the server that need Node. `serve`
 * runs the handler on `node:http`, and `downloadUrl` is the address-pinned
 * download for upload by URL, which `serve` uses and `@vandracms/mcp` shares.
 * When you mount `createHandler` in a Node framework yourself, pass
 * `download: downloadUrl` to get the pinned one.
 */
export { downloadUrl } from './node/download.js'
export { type RunningServer, type ServeOptions, serve } from './node/serve.js'
