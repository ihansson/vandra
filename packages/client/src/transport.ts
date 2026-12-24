/**
 * A transport carries operation calls and queries to core. The client is the
 * same over every transport, so query and write code does not change between
 * HTTP and in-process use.
 */
import type { Actor, Core, Query, QueryResponse } from '@vandracms/core'

export interface Transport {
  /** Run an operation by name with its JSON input and return its output. */
  call(name: string, input: unknown): Promise<unknown>
  /** Run a query in the JSON form. Same as `documents.query`, but a transport may route it differently. */
  query(query: Query): Promise<QueryResponse>
  /** Release what the transport holds. */
  close?(): Promise<void>
}

export interface CoreTransportOptions {
  /** Who the calls run as. Without one they are anonymous, which reads published content only. */
  actor?: Actor
  /**
   * A preview token from `documents.preview`. Calls then run as its preview
   * actor, which reads the draft of the one document the token was issued
   * for. Takes the place of `actor`.
   */
  previewToken?: string
}

/**
 * The in-process transport over a core instance the caller made. The caller
 * owns the instance, so closing the client does not close it.
 */
export function coreTransport(core: Core, options: CoreTransportOptions = {}): Transport {
  const token = options.previewToken
  if (token !== undefined) {
    // Checked on first use and then kept. A token that has run out fails every call.
    let actor: Promise<Actor> | undefined
    const as = async () => {
      actor ??= core.previewActor(token)
      return { actor: await actor }
    }
    return {
      call: async (name, input) => core.call(name as never, input as never, await as()),
      query: async (query) => core.executor(await as())(query),
    }
  }
  const callOptions = options.actor ? { actor: options.actor } : {}
  const query = core.executor(callOptions)
  return {
    call: (name, input) => core.call(name as never, input as never, callOptions),
    query,
  }
}

/**
 * A transport that becomes available later, such as one whose core is still
 * being imported. Every call waits for it.
 */
export function deferredTransport(load: () => Promise<Transport>): Transport {
  let pending: Promise<Transport> | undefined
  const get = () => {
    pending ??= load()
    return pending
  }
  return {
    call: async (name, input) => (await get()).call(name, input),
    query: async (query) => (await get()).query(query),
    async close() {
      if (!pending) return
      const transport = await pending
      await transport.close?.()
    },
  }
}
