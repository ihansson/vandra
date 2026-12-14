/**
 * `vandra mcp` (spec sections 07 and 10): the MCP server over stdio for a
 * coding agent working in the project. Stdout carries the protocol, so this
 * command writes nothing else to it.
 */
import type { Host } from '@vandra/core'
import { serveStdio } from '@vandra/mcp'
import type { Project } from '../project.js'

/** Serve until the agent closes the connection or stdin ends. */
export async function mcp(project: Project, host: Host): Promise<{ closed: Promise<void> }> {
  const server = await serveStdio(host, { root: project.dir })
  const closed = new Promise<void>((resolve) => {
    const previous = server.server.onclose
    server.server.onclose = () => {
      previous?.()
      resolve()
    }
    // The SDK's stdio transport does not notice stdin ending. Once it has
    // ended and every call in flight has answered, nothing is left for the
    // event loop to do, which is when Node emits beforeExit.
    process.once('beforeExit', () => resolve())
  })
  return {
    closed: closed.then(() => server.close().catch(() => {})),
  }
}
