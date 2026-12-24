/**
 * `vandra mcp`: the MCP server over stdin and stdout for a local project
 * (spec section 07). Stdout carries the protocol, so nothing else may write
 * to it while the server runs.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { Host } from '@vandracms/core'
import { createMcpServer, type HostSource, type McpServerOptions, type VandraMcpServer } from './server.js'

export interface StdioOptions extends Omit<McpServerOptions, 'root'> {
  /** The project folder. Uploads by `filePath` must be inside it. Defaults to the working directory. */
  root?: string
  stdin?: NodeJS.ReadableStream
  stdout?: NodeJS.WritableStream
}

/**
 * Serve a host, or a source of hosts, over stdio. Resolves once connected. The server stops, and
 * closes the host, when stdin closes.
 */
export async function serveStdio(
  source: Host | HostSource,
  options: StdioOptions = {},
): Promise<VandraMcpServer> {
  const first = typeof source === 'function' ? await source() : source
  if (first.mode !== 'local' && !options.actor)
    throw new Error(
      'MCP over stdio is for local projects. Create the host with mode "local", or pass the actor to run as.',
    )
  const { stdin, stdout, ...rest } = options
  const mcp = createMcpServer(source, { ...rest, root: options.root ?? process.cwd() })
  const transport = new StdioServerTransport(
    stdin as NodeJS.ReadStream | undefined,
    stdout as NodeJS.WriteStream | undefined,
  )
  // A host it was given, it closes. A source's hosts belong to the source.
  if (typeof source !== 'function')
    transport.onclose = () => {
      void source.close()
    }
  await mcp.connect(transport)
  return mcp
}
