/**
 * "Add to release…" in a document's actions: a dialog that puts the
 * document in an open release, or in a new one it names. For a document
 * already in a release it says which, opens it, or takes the document out.
 */
import { Banner, Button, Dialog, Field, RadioGroup, Stack, TextInput } from '@vandracms/ui'
import { useEffect, useState } from 'react'
import { change, isOpen, listReleases, problemOf, type ReleaseActionProps, type ReleaseInfo } from './api.js'
import { formatWhen, useReleasesStrings } from './strings.js'
import { STYLE } from './style.js'

const NEW = '~new'

export function ReleaseAction({ documentId, api, navigate, close, done }: ReleaseActionProps) {
  const { say, strings } = useReleasesStrings()
  const [open, setOpen] = useState<ReleaseInfo[]>()
  const [current, setCurrent] = useState<ReleaseInfo>()
  const [choice, setChoice] = useState<string>(NEW)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()

  useEffect(() => {
    let live = true
    Promise.all([listReleases(api), listReleases(api, { document: documentId })]).then(
      ([all, holding]) => {
        if (!live) return
        const choices = all.filter(isOpen)
        setOpen(choices)
        setCurrent(holding.find(isOpen))
        if (choices[0]) setChoice(choices[0].id)
      },
      (error) => live && setProblem(problemOf(error)),
    )
    return () => {
      live = false
    }
  }, [api, documentId])

  const run = async (work: () => Promise<string>) => {
    setBusy(true)
    setProblem(undefined)
    try {
      done(await work())
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)
    }
  }

  const add = () =>
    run(async () => {
      if (choice === NEW) {
        const { release } = await change(api, 'create', { title, documents: [documentId] })
        return say('releases.added', { title: release.title })
      }
      const { release } = await change(api, 'add', { id: choice, documents: [documentId] })
      return say('releases.added', { title: release.title })
    })

  const takeOut = (release: ReleaseInfo) =>
    run(async () => {
      await change(api, 'remove', { id: release.id, documents: [documentId] })
      return say('releases.removed', { title: release.title })
    })

  const banner = problem ? <Banner tone="danger">{problem}</Banner> : null

  if (current)
    return (
      <Dialog
        open
        onOpenChange={(next) => !next && close()}
        title={say('releases.dialog.title')}
        size="sm"
        actions={
          <>
            <Button onClick={close}>{say('releases.close')}</Button>
            <Button busy={busy} onClick={() => void takeOut(current)}>
              {say('releases.dialog.removeFrom')}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                close()
                navigate(`/tool/releases/${encodeURIComponent(current.id)}`)
              }}
            >
              {say('releases.dialog.open')}
            </Button>
          </>
        }
      >
        <style>{STYLE}</style>
        <Stack gap={3} className="vrel" data-testid="release-dialog" data-release={current.id}>
          <p>
            {current.publishAt
              ? say('releases.dialog.inScheduled', {
                  title: current.title,
                  when: formatWhen(current.publishAt, strings),
                })
              : say('releases.dialog.in', { title: current.title })}
          </p>
          <p className="vrel-muted">{say('releases.dialog.alone')}</p>
          {banner}
        </Stack>
      </Dialog>
    )

  const naming = choice === NEW
  return (
    <Dialog
      open
      onOpenChange={(next) => !next && close()}
      title={say('releases.dialog.title')}
      size="sm"
      actions={
        <>
          <Button onClick={close}>{say('releases.cancel')}</Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={!open || (naming && !title.trim())}
            onClick={() => void add()}
          >
            {say('releases.dialog.add')}
          </Button>
        </>
      }
    >
      <style>{STYLE}</style>
      <Stack gap={4} className="vrel" data-testid="release-dialog">
        {open?.length ? (
          <Field label={say('releases.dialog.which')}>
            <RadioGroup
              value={choice}
              onChange={setChoice}
              options={[
                ...open.map((release) => ({
                  value: release.id,
                  label: release.publishAt
                    ? `${release.title} (${say('releases.publishesAt', { when: formatWhen(release.publishAt, strings) })})`
                    : release.title,
                })),
                { value: NEW, label: say('releases.dialog.newOption') },
              ]}
            />
          </Field>
        ) : open ? (
          <p className="vrel-muted">{say('releases.dialog.none')}</p>
        ) : null}
        {naming ? (
          <Field label={say('releases.field.title')} required>
            <TextInput
              value={title}
              required
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && title.trim()) void add()
              }}
            />
          </Field>
        ) : null}
        {banner}
      </Stack>
    </Dialog>
  )
}
