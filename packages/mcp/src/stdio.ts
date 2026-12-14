/**
 * `vandra mcp`: the MCP server over stdin and stdout for a local project
 * (spec section 07). Stdout carries the protocol, so nothing else may write
 * to it while the server runs.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { Host } from '@vandra/core'
import { createMcpServer, type McpServerOptions, type VandraMcpServer } from './server.js'

export interface StdioOptions extends Omit<McpServerOptions, 'root'> {
  /** The project folder. Uploads by `filePath` must be inside it. Defaults to the working directory. */
  root?: string
  stdin?: NodeJS.ReadableStream
  stdout?: NodeJS.WritableStream
}

/**
 * Serve a host over stdio. Resolves once connected. The server stops, and
 * closes the host, when stdin closes.
 */
export async function serveStdio(host: Host, options: StdioOptions = {}): Promise<VandraMcpServer> {
  if (host.mode !== 'local' && !options.actor)
    throw new Error(
      'MCP over stdio is for local projects. Create the host with mode "local", or pass the actor to run as.',
    )
  const { stdin, stdout, ...rest } = options
  const mcp = createMcpServer(host, { ...rest, root: options.root ?? process.cwd() })
  const transport = new StdioServerTransport(
    stdin as NodeJS.ReadStream | undefined,
    stdout as NodeJS.WriteStream | undefined,
  )
  transport.onclose = () => {
    void host.close()
  }
  await mcp.connect(transport)
  return mcp
}
