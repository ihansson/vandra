/**
 * A message's text as it reads: plain text with its line breaks, a mention
 * as "@Name", and an address written out in full as a link, if core's
 * `linkHref()` lets it be one. Never HTML: every piece is a text node.
 */
import { linkHref } from '@vandracms/core'
import { Fragment, useMemo } from 'react'
import { parseText } from '../text.js'
import type { Person } from './api.js'

const linkCheck = linkHref()

/** Whether core's link rule takes an address, the rule a rich text link meets. */
export function allowedLink(href: string): boolean {
  const result = linkCheck['~standard'].validate(href)
  return !(result instanceof Promise) && !('issues' in result && result.issues)
}

export function CommentText({ text, people }: { text: string; people: readonly Person[] }) {
  // The parts of one text have no identity beyond their place.
  const parts = useMemo(() => parseText(text, allowedLink).map((part, at) => ({ ...part, at })), [text])
  return (
    <p className="vsc-text">
      {parts.map((part) => {
        if (part.kind === 'mention') {
          const person = people.find((one) => one.id === part.actor)
          return (
            <span key={part.at} className="vsc-mention" title={part.actor}>
              @{person?.name ?? part.actor}
            </span>
          )
        }
        if (part.kind === 'link')
          return (
            <a key={part.at} href={part.href} target="_blank" rel="noopener noreferrer nofollow ugc">
              {part.href}
            </a>
          )
        return <Fragment key={part.at}>{part.text}</Fragment>
      })}
    </p>
  )
}
