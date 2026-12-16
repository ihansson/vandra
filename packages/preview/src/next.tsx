'use client'
/**
 * The Next.js adapter: put `<VandraPreview />` in the root layout while
 * previewing. A change re-renders the server components with
 * `router.refresh()`, which keeps client state and scroll, instead of
 * reloading the page.
 *
 * ```tsx
 * {preview ? <VandraPreview server="http://localhost:4321" /> : null}
 * ```
 */
import { useRouter } from 'next/navigation.js'
import { useEffect, useRef } from 'react'
import { type EnablePreviewOptions, enablePreview } from './live.js'

export type VandraPreviewProps = Omit<EnablePreviewOptions, 'refresh'> & {
  /** Replaces `router.refresh()`. */
  refresh?: EnablePreviewOptions['refresh']
}

export function VandraPreview(props: VandraPreviewProps): null {
  const router = useRouter()
  // The latest props, read when a change comes in, so a new render does not reconnect.
  const latest = useRef({ props, router })
  latest.current = { props, router }
  const { server, studio, token, overlay, handshakeMs, settleMs } = props
  useEffect(
    () =>
      enablePreview({
        ...(server !== undefined ? { server } : {}),
        ...(studio !== undefined ? { studio } : {}),
        ...(token !== undefined ? { token } : {}),
        ...(overlay !== undefined ? { overlay } : {}),
        ...(handshakeMs !== undefined ? { handshakeMs } : {}),
        ...(settleMs !== undefined ? { settleMs } : {}),
        onError: (error) => (latest.current.props.onError ?? console.error)(error),
        refresh: (change) => {
          const own = latest.current.props.refresh
          if (own) return own(change)
          latest.current.router.refresh()
        },
      }),
    [server, studio, token, overlay, handshakeMs, settleMs],
  )
  return null
}
