/**
 * The Comments view, a tab beside History and Used by: a new comment on the
 * document or one of its fields, the open threads, oldest first, with their
 * replies, and the resolved ones behind a button. A field's marker opens it
 * at that field's threads.
 */
import { Avatar, Badge, Banner, Button, cx, EmptyState, icons, Select, Skeleton } from '@vandracms/ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { pathKey } from '../text.js'
import {
  addThread,
  type CommentMessage,
  type CommentsViewProps,
  type CommentThread,
  editMessage,
  type Person,
  problemOf,
  replyTo,
  setResolved,
} from './api.js'
import { CommentText } from './CommentText.js'
import { Composer } from './Composer.js'
import { fieldChoices, pathLabel } from './fields.js'
import { takeField, usePeople, useSelf, useThreads } from './store.js'
import { formatWhen, type Say, useCommentsStrings } from './strings.js'
import { STYLE } from './style.js'

const DOCUMENT = ' document'

export function CommentsView(props: CommentsViewProps) {
  const { documentId, schemaType, document, api, navigate } = props
  const { say, strings } = useCommentsStrings()
  const { threads, error, put } = useThreads(api, documentId, props.version ?? 0)
  const self = useSelf(api)
  const people = usePeople(api, documentId, threads, self)
  const [failure, setFailure] = useState<string>()
  const [showResolved, setShowResolved] = useState(false)
  const [mayResolve, setMayResolve] = useState(false)
  const [startAt] = useState(() => takeField(documentId))
  const [on, setOn] = useState<string>(startAt ?? DOCUMENT)
  const list = useRef<HTMLDivElement>(null)

  // Whoever may change the document resolves its threads (the plugin checks again).
  useEffect(() => {
    let live = true
    api.call('system.permissions', { id: documentId }).then(
      (answer) =>
        live &&
        setMayResolve(
          (answer as { document?: { operations: Record<string, boolean> } }).document?.operations[
            'documents.patch'
          ] === true,
        ),
      () => live && setMayResolve(false),
    )
    return () => {
      live = false
    }
  }, [api, documentId])

  const choices = useMemo(() => fieldChoices(schemaType, document, say), [schemaType, document, say])
  const label = (thread: CommentThread) =>
    thread.field ? pathLabel(schemaType, document, thread.field, say) : undefined

  // Opened from a field's marker: bring its first thread into view.
  const arrived = useRef(false)
  useEffect(() => {
    if (arrived.current || !startAt || !threads) return
    arrived.current = true
    const heading = list.current?.querySelector<HTMLElement>(`[data-field="${CSS.escape(startAt)}"] h3`)
    heading?.focus()
    heading?.scrollIntoView({ block: 'nearest' })
  }, [startAt, threads])

  const run = async (work: () => Promise<CommentThread>) => {
    setFailure(undefined)
    try {
      put(await work())
    } catch (caught) {
      setFailure(problemOf(caught))
      throw caught
    }
  }

  const open = (threads ?? []).filter((thread) => !thread.resolved)
  const resolved = (threads ?? []).filter((thread) => thread.resolved)
  const field = choices.find((choice) => choice.key === on)

  return (
    <div className="vsc" data-testid="comments-view">
      <style>{STYLE}</style>
      <h2 className="vsc-heading">{say('comments.heading')}</h2>
      {failure ? (
        <Banner tone="danger" title={say('comments.failed')}>
          {failure}
        </Banner>
      ) : null}
      <section className="vsc-new" aria-labelledby={`vsc-new-${documentId}`}>
        <h3 className="vsc-subheading" id={`vsc-new-${documentId}`}>
          {say('comments.new')}
        </h3>
        <div className="vsc-on">
          <span className="vsc-label" aria-hidden="true">
            {say('comments.on')}
          </span>
          <Select
            aria-label={say('comments.on')}
            value={field ? on : DOCUMENT}
            onChange={(value) => setOn(value ?? DOCUMENT)}
            options={[
              { value: DOCUMENT, label: say('comments.on.document') },
              ...choices.map((choice) => ({ value: choice.key, label: choice.label })),
            ]}
          />
        </div>
        <Composer
          testId="comments-new"
          label={say('comments.write')}
          help={say('comments.write.help')}
          people={people}
          submitLabel={say('comments.send')}
          onSubmit={(text) =>
            run(() => addThread(api, { document: documentId, ...(field ? { field: field.path } : {}), text }))
          }
        />
      </section>

      {error && !threads ? (
        <Banner tone="danger" title={say('comments.readFailed')}>
          {error}
        </Banner>
      ) : !threads ? (
        <div role="status" aria-label={say('comments.reading')}>
          <Skeleton />
        </div>
      ) : threads.length === 0 ? (
        <EmptyState title={say('comments.empty')} icon={icons.Comment}>
          {say('comments.empty.hint')}
        </EmptyState>
      ) : (
        <div ref={list} className="vsc-threads">
          {open.length ? (
            <ul className="vsc-list" aria-label={say('comments.open')}>
              {open.map((thread) => (
                <ThreadItem
                  key={thread.id}
                  thread={thread}
                  label={label(thread)}
                  people={people}
                  self={self}
                  mayResolve={mayResolve}
                  say={say}
                  when={(at) => formatWhen(at, strings)}
                  goToField={
                    thread.field && !thread.detached
                      ? () =>
                          navigate(
                            `/doc/${encodeURIComponent(documentId)}/edit/${encodeURIComponent(JSON.stringify(thread.field))}`,
                          )
                      : undefined
                  }
                  run={run}
                  api={api}
                />
              ))}
            </ul>
          ) : null}
          {resolved.length ? (
            <div className="vsc-resolved">
              <Button
                size="sm"
                variant="quiet"
                aria-expanded={showResolved}
                icon={showResolved ? icons.ChevronDown : icons.ChevronRight}
                onClick={() => setShowResolved(!showResolved)}
              >
                {showResolved
                  ? say('comments.hideResolved')
                  : say('comments.showResolved', { count: resolved.length })}
              </Button>
              {showResolved ? (
                <ul className="vsc-list" aria-label={say('comments.resolved')}>
                  {resolved.map((thread) => (
                    <ThreadItem
                      key={thread.id}
                      thread={thread}
                      label={label(thread)}
                      people={people}
                      self={self}
                      mayResolve={mayResolve}
                      say={say}
                      when={(at) => formatWhen(at, strings)}
                      run={run}
                      api={api}
                    />
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}

function ThreadItem({
  thread,
  label,
  people,
  self,
  mayResolve,
  say,
  when,
  goToField,
  run,
  api,
}: {
  thread: CommentThread
  label: string | undefined
  people: readonly Person[]
  self: string | undefined
  mayResolve: boolean
  say: Say
  when(at: string): string
  goToField?: () => void
  run(work: () => Promise<CommentThread>): Promise<void>
  api: CommentsViewProps['api']
}) {
  const [replying, setReplying] = useState(false)
  const [editing, setEditing] = useState<string>()
  const title = label ? say('comments.thread.field', { field: label }) : say('comments.thread.document')
  return (
    <li
      className={cx('vsc-thread', thread.resolved && 'vsc-thread-resolved')}
      data-testid="comments-thread"
      data-thread={thread.id}
      data-field={pathKey(thread.field)}
    >
      <article aria-label={title}>
        <header className="vsc-thread-head">
          <h3 className="vsc-subheading" tabIndex={-1}>
            {title}
          </h3>
          {thread.detached ? (
            <Badge tone="warn" title={say('comments.thread.detached.hint')}>
              {say('comments.thread.detached')}
            </Badge>
          ) : null}
        </header>
        <ol className="vsc-messages">
          {thread.messages.map((message) =>
            editing === message.key ? (
              <li key={message.key} className="vsc-message">
                <Composer
                  testId="comments-edit"
                  label={say('comments.edit')}
                  people={people}
                  initial={message.text}
                  submitLabel={say('comments.save')}
                  autoFocus
                  onCancel={() => setEditing(undefined)}
                  onSubmit={async (text) => {
                    await run(() => editMessage(api, thread.id, message.key, text))
                    setEditing(undefined)
                  }}
                />
              </li>
            ) : (
              <MessageItem
                key={message.key}
                message={message}
                people={people}
                say={say}
                when={when}
                {...(message.author.id === self ? { onEdit: () => setEditing(message.key) } : {})}
              />
            ),
          )}
        </ol>
        {thread.resolved && thread.resolvedBy ? (
          <p className="vsc-muted">
            {say('comments.resolvedBy', {
              name: thread.resolvedBy.name ?? thread.resolvedBy.id,
              when: thread.resolvedAt ? when(thread.resolvedAt) : '',
            })}
          </p>
        ) : null}
        {replying ? (
          <Composer
            testId="comments-reply"
            label={say('comments.writeReply')}
            people={people}
            submitLabel={say('comments.sendReply')}
            autoFocus
            onCancel={() => setReplying(false)}
            onSubmit={async (text) => {
              await run(() => replyTo(api, thread.id, text))
              setReplying(false)
            }}
          />
        ) : (
          <div className="vsc-thread-actions">
            <Button size="sm" variant="quiet" onClick={() => setReplying(true)}>
              {say('comments.reply')}
            </Button>
            {goToField ? (
              <Button size="sm" variant="quiet" onClick={goToField}>
                {say('comments.goToField')}
              </Button>
            ) : null}
            {mayResolve ? (
              <Button
                size="sm"
                variant="quiet"
                icon={thread.resolved ? undefined : icons.Check}
                onClick={() => void run(() => setResolved(api, thread.id, !thread.resolved)).catch(() => {})}
              >
                {thread.resolved ? say('comments.reopen') : say('comments.resolve')}
              </Button>
            ) : null}
          </div>
        )}
      </article>
    </li>
  )
}

function MessageItem({
  message,
  people,
  say,
  when,
  onEdit,
}: {
  message: CommentMessage
  people: readonly Person[]
  say: Say
  when(at: string): string
  onEdit?: () => void
}) {
  const name =
    people.find((person) => person.id === message.author.id)?.name ??
    message.author.name ??
    message.author.id ??
    say('comments.unknown')
  const at = when(message.at)
  return (
    <li className="vsc-message" data-testid="comments-message">
      <div className="vsc-message-head">
        <span aria-hidden="true">
          <Avatar name={name} size={20} />
        </span>
        <span className="vsc-author">{name}</span>
        <time className="vsc-muted" dateTime={message.at}>
          {at}
        </time>
        {message.editedAt ? <span className="vsc-muted">({say('comments.edited')})</span> : null}
        {onEdit ? (
          <Button
            size="sm"
            variant="quiet"
            className="vsc-edit"
            icon={icons.Edit}
            aria-label={say('comments.editNamed', { when: at })}
            onClick={onEdit}
          >
            {say('comments.edit')}
          </Button>
        ) : null}
      </div>
      <CommentText text={message.text} people={people} />
    </li>
  )
}
