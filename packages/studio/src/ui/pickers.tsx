/**
 * Reference and asset inputs, the dialog they pick from, uploading from a
 * field, and the crop and focus point of one use of an image.
 */
import type { FieldManifest } from '@vandra/core'
import {
  Button,
  cx,
  Dialog,
  Field,
  IconButton,
  icons,
  ListRow,
  Menu,
  NumberInput,
  StatusDot,
  type Strings,
  TextInput,
  useStrings,
} from '@vandra/ui'
import {
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { toStudioError } from '../adapter.js'
import { ASSET_TYPE, documentTitle, findType, setStep, typeLabel } from '../model.js'
import { englishStrings, translator, useT } from '../strings/index.js'
import type { Uploader } from '../upload.js'
import { useLoad, useStudio } from './context.js'
import { type FieldInputProps, FieldSet, FieldShell } from './fields.js'

type Row = Record<string, unknown> & { _id: string; _type: string }

export function formatSize(bytes: unknown, strings: Strings = englishStrings): string {
  if (typeof bytes !== 'number') return ''
  const t = translator(strings)
  if (bytes < 1024) return t('size.bytes', { size: strings.number(bytes) })
  if (bytes < 1024 * 1024)
    return t('size.kilobytes', { size: strings.number(bytes / 1024, { maximumFractionDigits: 0 }) })
  return t('size.megabytes', {
    size: strings.number(bytes / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  })
}

const isImage = (asset: Record<string, unknown> | null | undefined) =>
  typeof asset?.mimeType === 'string' && asset.mimeType.startsWith('image/')

/** The URL of an asset's file, which the asset store produces and nothing stores (spec section 03). */
function useAssetUrl(asset: Record<string, unknown> | null | undefined, wanted: boolean) {
  const { api, assets } = useStudio()
  const id = typeof asset?._id === 'string' ? asset._id : undefined
  return useLoad(
    async () => (assets && wanted && id ? (await api['assets.get']({ id, perspective: 'draft' })).url : null),
    [id, wanted, assets],
  )
}

/**
 * A small picture of an asset. Lists show the tiny preview stored on the
 * asset document. With `full`, or when there is no preview, the file's own
 * URL is asked for.
 */
export function AssetThumb({
  asset,
  full,
  className,
}: {
  asset: Record<string, unknown> | null | undefined
  full?: boolean
  className?: string
}) {
  const image = isImage(asset)
  const preview = typeof asset?.lqip === 'string' ? asset.lqip : undefined
  const file = useAssetUrl(asset, image && (full === true || !preview))
  const [failed, setFailed] = useState(false)
  const source = (failed ? undefined : file.data) ?? preview
  return (
    <span className={cx('vs-thumb', className)}>
      {source && image ? (
        <img src={source} alt="" loading="lazy" onError={() => setFailed(true)} />
      ) : image ? (
        <icons.Image />
      ) : (
        <icons.Document />
      )}
    </span>
  )
}

/** Width, height and a tiny preview, computed here so the server needs no image library (spec section 03). */
export async function measure(file: File): Promise<{ width?: number; height?: number; lqip?: string }> {
  if (!file.type.startsWith('image/') || typeof createImageBitmap !== 'function') return {}
  try {
    const bitmap = await createImageBitmap(file)
    const { width, height } = bitmap
    const scale = 20 / Math.max(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    return { width, height, lqip: canvas.toDataURL('image/webp', 0.4) }
  } catch {
    return {}
  }
}

/** Uploads files one after another and returns the new assets' ids. */
export async function uploadFiles(uploader: Uploader, files: Iterable<File>): Promise<string[]> {
  const ids: string[] = []
  for (const file of files) {
    const result = await uploader.upload({
      file,
      filename: file.name,
      ...(file.type ? { mimeType: file.type } : {}),
      fields: await measure(file),
    })
    ids.push(result.asset._id)
  }
  return ids
}

/** Uploading from a control: whether it is busy, what went wrong, and `run`. */
export function useUpload(onDone: (ids: string[]) => void) {
  const { uploader, bump } = useStudio()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const run = async (files: Iterable<File> | null | undefined) => {
    const list = files ? Array.from(files) : []
    if (list.length === 0) return
    setBusy(true)
    setProblem(undefined)
    try {
      const ids = await uploadFiles(uploader, list)
      bump()
      onDone(ids)
    } catch (error) {
      setProblem(toStudioError(error).message)
    } finally {
      setBusy(false)
    }
  }
  return { busy, problem, run, clear: () => setProblem(undefined) }
}

/** A hidden file input and a way to open it, for a button or a menu item. */
export function useFileChooser(onFiles: (files: FileList | null) => void, multiple = false) {
  const ref = useRef<HTMLInputElement>(null)
  const t = useT()
  return {
    input: (
      <input
        ref={ref}
        type="file"
        multiple={multiple}
        className="vs-visually-hidden"
        tabIndex={-1}
        aria-label={t('upload.files')}
        onChange={(event) => {
          onFiles(event.target.files)
          event.target.value = ''
        }}
      />
    ),
    open: () => ref.current?.click(),
  }
}

/** A button that opens the file chooser. */
export function UploadButton({
  busy,
  multiple,
  onFiles,
  variant,
  size,
  label,
}: {
  busy: boolean
  multiple?: boolean
  onFiles(files: FileList | null): void
  variant?: 'primary' | 'default' | 'quiet'
  size?: 'sm' | 'md'
  label?: string
}) {
  const chooser = useFileChooser(onFiles, multiple)
  const t = useT()
  return (
    <>
      {chooser.input}
      <Button
        {...(variant ? { variant } : {})}
        {...(size ? { size } : {})}
        icon={icons.Upload}
        busy={busy}
        disabled={busy}
        onClick={chooser.open}
      >
        {busy ? t('upload.busy') : (label ?? t('upload.label'))}
      </Button>
    </>
  )
}

/** Handlers that take files dropped on an element, and whether some are over it. */
export function useDropFiles(onFiles: (files: FileList) => void, enabled = true) {
  const [over, setOver] = useState(false)
  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files')
  if (!enabled) return { over: false, handlers: {} }
  return {
    over,
    handlers: {
      onDragOver: (event: DragEvent) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        setOver(true)
      },
      onDragLeave: () => setOver(false),
      onDrop: (event: DragEvent) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        setOver(false)
        onFiles(event.dataTransfer.files)
      },
    },
  }
}

const rowState = (row: Row): 'draft' | 'published' => (row._status === 'draft' ? 'draft' : 'published')

/**
 * Search the documents of some types and pick one. Assets show as a grid
 * of pictures, since choosing an image is a visual task, and files dropped
 * anywhere in the dialog are uploaded and picked.
 *
 * Keyboard: focus starts in the search field. Down and Up move through the
 * results while focus stays there (in the grid, in reading order), Enter
 * picks the marked one, Escape closes. The results are also buttons in Tab
 * order.
 */
export function DocumentPicker({
  title,
  types,
  onPick,
  onClose,
}: {
  title: string
  types: string[]
  onPick(row: Row): void
  onClose(): void
}) {
  const { api, manifest, version, assets } = useStudio()
  const strings = useStrings()
  const t = translator(strings)
  const [search, setSearch] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const result = useLoad(
    () =>
      api['documents.query']({
        from: types.length === 1 ? (types[0] as string) : types,
        perspective: 'draft',
        raw: true,
        orderBy: [{ field: '_updatedAt', direction: 'desc' }],
        limit: 50,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
    [types.join(','), search, version],
  )
  const rows = (result.data?.items ?? []) as Row[]
  const marked = Math.min(active, Math.max(rows.length - 1, 0))
  const forAssets = types.length === 1 && types[0] === ASSET_TYPE
  const upload = useUpload((ids) => {
    const id = ids[0]
    if (id) onPick({ _id: id, _type: ASSET_TYPE })
  })
  const drop = useDropFiles((files) => void upload.run([...files].slice(0, 1)), forAssets && assets)
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
  })
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(Math.min(Math.max(marked + step, 0), Math.max(rows.length - 1, 0)))
    } else if (event.key === 'Enter') {
      const row = rows[marked]
      if (row) {
        event.preventDefault()
        onPick(row)
      }
    }
  }
  const mark = (index: number) => ({
    onMouseMove: () => index !== marked && setActive(index),
    ...(index === marked ? { 'data-active': '' } : {}),
  })
  return (
    <Dialog
      open
      {...(forAssets ? { size: 'lg' as const } : {})}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={title}
      {...(forAssets && assets
        ? {
            actions: (
              <UploadButton
                busy={upload.busy}
                label={t('upload.new')}
                onFiles={(files) => void upload.run(files ? [...files].slice(0, 1) : [])}
              />
            ),
          }
        : {})}
    >
      <div className={cx('vs-picker', drop.over && 'vs-drop-over')} {...drop.handlers}>
        <Field label={t('common.search')}>
          <TextInput
            type="search"
            value={search}
            autoComplete="off"
            aria-controls={listId}
            // biome-ignore lint/a11y/noAutofocus: the dialog exists to search, and focus moves into it on open
            autoFocus
            onKeyDown={onKeyDown}
            onChange={(event) => {
              setSearch(event.target.value)
              setActive(0)
            }}
          />
        </Field>
        {result.error ? <p className="vs-field-note vs-text-danger">{result.error.message}</p> : null}
        {upload.problem ? <p className="vs-field-note vs-text-danger">{upload.problem}</p> : null}
        {forAssets ? (
          <ul className="vs-pick-grid" id={listId} ref={list} aria-busy={result.loading || undefined}>
            {rows.map((row, index) => {
              const name = typeof row.filename === 'string' ? row.filename : row._id
              return (
                <li key={row._id}>
                  <button
                    type="button"
                    className={cx('vs-pick-card', index === marked && 'vs-pick-active')}
                    onClick={() => onPick(row)}
                    {...mark(index)}
                  >
                    <AssetThumb asset={row} />
                    <span className="vs-pick-card-name">{name}</span>
                    <span className="vs-pick-card-meta">
                      {[
                        formatSize(row.size, strings),
                        row.width && row.height ? `${row.width} × ${row.height}` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <ul className="vs-rows vs-pick-list" id={listId} ref={list} aria-busy={result.loading || undefined}>
            {rows.map((row, index) => {
              const type = findType(manifest, row._type)
              return (
                <li key={row._id}>
                  <ListRow
                    onSelect={() => onPick(row)}
                    className={index === marked ? 'vs-pick-active' : undefined}
                    {...mark(index)}
                    leading={<StatusDot state={rowState(row)} />}
                    title={documentTitle(manifest, row, t)}
                    meta={`${type ? typeLabel(type) : row._type}${row._status === 'draft' ? ` · ${t('usedBy.draft')}` : ''}`}
                  />
                </li>
              )
            })}
          </ul>
        )}
        {!result.loading && rows.length === 0 ? (
          <p className="vs-field-note">{search.trim() ? t('list.nothingMatches') : t('field.list.empty')}</p>
        ) : null}
        {forAssets && assets ? (
          <p className="vs-field-note vs-pick-drop">
            <icons.Upload />
            {upload.busy ? t('upload.busy') : t('asset.pick.drop')}
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}

function useDocument(id: string | undefined) {
  const { api, version } = useStudio()
  return useLoad(
    async () => (id ? (await api['documents.get']({ id, perspective: 'draft' })).document : null),
    [id, version],
  )
}

const refOf = (value: unknown): string | undefined =>
  value && typeof value === 'object' && typeof (value as { _ref?: unknown })._ref === 'string'
    ? (value as { _ref: string })._ref
    : undefined

/** Names the types a reference may point to, such as "post or page". */
function targetNames(
  manifest: ReturnType<typeof useStudio>['manifest'],
  to: string[],
  strings: Strings,
): string {
  const names = to.map((name) =>
    typeLabel(
      findType(manifest, name) ?? { name, fields: {}, localized: false, singleton: false },
    ).toLowerCase(),
  )
  return names.length ? strings.list(names, 'disjunction') : translator(strings)('reference.anyDocument')
}

/** `bare` leaves out the label and Clear, for use as an item of a list. */
export function ReferenceInput(props: FieldInputProps & { bare?: boolean }) {
  const { field, path, value, doc, onChange, readOnly, bare } = props
  const { manifest, navigate } = useStudio()
  const strings = useStrings()
  const t = translator(strings)
  const [picking, setPicking] = useState(false)
  const id = refOf(value)
  const target = useDocument(id)
  const to = field.to ?? []
  const type = target.data ? findType(manifest, String(target.data._type)) : undefined
  const missing = id !== undefined && !target.loading && target.data === null
  return (
    <FieldShell props={props} group bare={bare === true}>
      <div className={cx('vs-ref', !id && 'vs-ref-empty')}>
        {id ? (
          <>
            <span className="vs-ref-mark">
              {missing ? (
                <icons.Warning />
              ) : (
                <StatusDot state={target.data?._status === 'draft' ? 'draft' : 'published'} />
              )}
            </span>
            <span className="vs-ref-main">
              <button type="button" className="vs-link" onClick={() => navigate(`/doc/${id}`)}>
                {target.loading && !target.data ? id : missing ? id : documentTitle(manifest, target.data, t)}
              </button>
              <span className="vs-ref-meta">
                {missing ? t('reference.missing') : type ? typeLabel(type) : ''}
              </span>
            </span>
          </>
        ) : (
          <span className="vs-ref-main vs-ref-meta">
            {t('reference.none', { targets: targetNames(manifest, to, strings) })}
          </span>
        )}
        {readOnly ? null : (
          <span className="vs-item-actions">
            <Button size="sm" onClick={() => setPicking(true)}>
              {id ? t('reference.change') : t('reference.choose')}
            </Button>
            {id && !bare ? (
              <IconButton
                size="sm"
                icon={icons.Close}
                label={t('common.clear')}
                onClick={() => onChange(setStep(doc, path, undefined))}
              />
            ) : null}
          </span>
        )}
      </div>
      {picking ? (
        <DocumentPicker
          title={t('reference.pick', { targets: targetNames(manifest, to, strings) })}
          types={to}
          onClose={() => setPicking(false)}
          onPick={(row) => {
            setPicking(false)
            onChange(setStep(doc, path, { _ref: row._id }))
          }}
        />
      ) : null}
    </FieldShell>
  )
}

export interface Crop {
  top: number
  bottom: number
  left: number
  right: number
}
export interface Hotspot {
  x: number
  y: number
}

const NO_CROP: Crop = { top: 0, bottom: 0, left: 0, right: 0 }
/** At most this much is cut from two opposite sides together, so something is always left. */
const MAX_CUT = 0.95
/** The edges and corners of the crop that can be dragged, and the sides each one moves. */
const CROP_HANDLES = [
  ['n', ['top']],
  ['s', ['bottom']],
  ['w', ['left']],
  ['e', ['right']],
  ['nw', ['top', 'left']],
  ['ne', ['top', 'right']],
  ['sw', ['bottom', 'left']],
  ['se', ['bottom', 'right']],
] as const
const CENTRE: Hotspot = { x: 0.5, y: 0.5 }

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high)
const round = (value: number) => Math.round(value * 1000) / 1000

function readCrop(value: unknown): Crop | undefined {
  if (!value || typeof value !== 'object') return undefined
  const crop = value as Partial<Crop>
  const sides = ['top', 'bottom', 'left', 'right'] as const
  if (!sides.every((side) => typeof crop[side] === 'number')) return undefined
  return {
    top: crop.top as number,
    bottom: crop.bottom as number,
    left: crop.left as number,
    right: crop.right as number,
  }
}

function readHotspot(value: unknown): Hotspot | undefined {
  if (!value || typeof value !== 'object') return undefined
  const spot = value as Partial<Hotspot>
  return typeof spot.x === 'number' && typeof spot.y === 'number' ? { x: spot.x, y: spot.y } : undefined
}

/**
 * Where an image goes in a box of the given aspect ratio (width / height),
 * cropped by `crop` and framed around `hotspot` as far as the crop allows:
 * the image's size and offset as fractions of the box. What a site does
 * with the stored crop and hotspot is up to it; this is the usual reading,
 * used for the previews.
 */
export function frame(
  image: { width: number; height: number },
  box: number,
  crop: Crop,
  hotspot: Hotspot,
): { width: number; height: number; left: number; top: number } {
  const cropW = image.width * (1 - crop.left - crop.right)
  const cropH = image.height * (1 - crop.top - crop.bottom)
  // Box of height 1 and width `box`, in the units of the image's pixels times `scale`.
  const scale = Math.max(box / cropW, 1 / cropH)
  const viewW = box / scale
  const viewH = 1 / scale
  const cropX = crop.left * image.width
  const cropY = crop.top * image.height
  const x = clamp(hotspot.x * image.width - viewW / 2, cropX, cropX + cropW - viewW)
  const y = clamp(hotspot.y * image.height - viewH / 2, cropY, cropY + cropH - viewH)
  return {
    width: (image.width * scale) / box,
    height: image.height * scale,
    left: (-x * scale) / box,
    top: -y * scale,
  }
}

const PREVIEW_RATIOS = [
  ['framing.ratio.square', 1],
  ['framing.ratio.wide', 16 / 9],
  ['framing.ratio.tall', 3 / 4],
] as const

/**
 * The crop and focus point of one use of an image (spec section 03). The
 * crop is what to cut from each side, as a share of the image; the focus
 * point is what to keep in view when a site fits the image to another shape.
 *
 * The pointer drags the crop's edges and corners on the image, and clicks
 * or drags anywhere else on it to place the focus point.
 *
 * Keyboard: the crop sides are number fields; the focus point is a button
 * on the image that the arrow keys move by 1 % (with Shift, 10 %).
 */
function FramingDialog({
  url,
  size,
  initial,
  onApply,
  onClose,
}: {
  url: string
  size: { width: number; height: number } | undefined
  initial: { crop: Crop; hotspot: Hotspot }
  onApply(value: { crop: Crop; hotspot: Hotspot }): void
  onClose(): void
}) {
  const strings = useStrings()
  const t = translator(strings)
  const percent = (share: number) => strings.number(Math.round(share * 100) / 100, { style: 'percent' })
  const [crop, setCrop] = useState(initial.crop)
  const [hotspot, setHotspot] = useState(initial.hotspot)
  const [natural, setNatural] = useState(size)
  const stage = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const toPoint = (event: PointerEvent) => {
    const box = stage.current?.getBoundingClientRect()
    if (!box) return
    setHotspot({
      x: round(clamp((event.clientX - box.left) / box.width, crop.left, 1 - crop.right)),
      y: round(clamp((event.clientY - box.top) / box.height, crop.top, 1 - crop.bottom)),
    })
  }
  const nudge = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 0.1 : 0.01
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }
    const move = moves[event.key]
    if (!move) return
    event.preventDefault()
    setHotspot((spot) => ({
      x: round(clamp(spot.x + move[0], crop.left, 1 - crop.right)),
      y: round(clamp(spot.y + move[1], crop.top, 1 - crop.bottom)),
    }))
  }
  /** Sets the crop and keeps the focus point inside it. */
  const recrop = (next: Crop) => {
    setCrop(next)
    setHotspot((spot) => ({
      x: round(clamp(spot.x, next.left, 1 - next.right)),
      y: round(clamp(spot.y, next.top, 1 - next.bottom)),
    }))
  }
  const side = (name: keyof Crop, other: keyof Crop) => (percent: number | null) => {
    const share = clamp((percent ?? 0) / 100, 0, MAX_CUT - crop[other])
    recrop({ ...crop, [name]: round(share) })
  }
  /**
   * Drags one edge or corner of the crop. The pointer's place on the image
   * becomes that side's cut, short of the opposite side by at least 5 %.
   */
  const dragEdge = (edges: readonly (keyof Crop)[]) => (event: PointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    let current = crop
    const move = (moved: globalThis.PointerEvent) => {
      const box = stage.current?.getBoundingClientRect()
      if (!box) return
      const x = clamp((moved.clientX - box.left) / box.width, 0, 1)
      const y = clamp((moved.clientY - box.top) / box.height, 0, 1)
      const next = { ...current }
      for (const edge of edges) {
        if (edge === 'top') next.top = round(clamp(y, 0, MAX_CUT - next.bottom))
        if (edge === 'bottom') next.bottom = round(clamp(1 - y, 0, MAX_CUT - next.top))
        if (edge === 'left') next.left = round(clamp(x, 0, MAX_CUT - next.right))
        if (edge === 'right') next.right = round(clamp(1 - x, 0, MAX_CUT - next.left))
      }
      current = next
      recrop(next)
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
  const pct = (share: number) => `${Math.round(share * 100)}%`
  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={t('framing.title')}
      description={t('framing.description')}
      actions={
        <>
          <Button
            variant="quiet"
            onClick={() => {
              setCrop(NO_CROP)
              setHotspot(CENTRE)
            }}
          >
            {t('common.reset')}
          </Button>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" onClick={() => onApply({ crop, hotspot })}>
            {t('common.apply')}
          </Button>
        </>
      }
    >
      <div className="vs-framing">
        <div className="vs-framing-main">
          {/* biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut; the focus point button below is the keyboard route */}
          <div
            ref={stage}
            className="vs-framing-stage"
            onPointerDown={(event) => {
              dragging.current = true
              event.currentTarget.setPointerCapture(event.pointerId)
              toPoint(event)
            }}
            onPointerMove={(event) => dragging.current && toPoint(event)}
            onPointerUp={() => {
              dragging.current = false
            }}
          >
            <img
              src={url}
              alt=""
              draggable={false}
              onLoad={(event) =>
                setNatural({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                })
              }
            />
            <span
              className="vs-framing-crop"
              style={{
                top: pct(crop.top),
                bottom: pct(crop.bottom),
                left: pct(crop.left),
                right: pct(crop.right),
              }}
            >
              {/* Pointer only: the numbers beside the image are the keyboard's way to crop. */}
              {CROP_HANDLES.map(([name, edges]) => (
                <span
                  key={name}
                  className={`vs-framing-handle vs-framing-handle-${name}`}
                  aria-hidden="true"
                  onPointerDown={dragEdge(edges)}
                />
              ))}
            </span>
            <button
              type="button"
              className="vs-framing-spot"
              style={{ left: pct(hotspot.x), top: pct(hotspot.y) }}
              aria-label={t('framing.focus', { x: percent(hotspot.x), y: percent(hotspot.y) })}
              onKeyDown={nudge}
              onPointerDown={(event) => event.stopPropagation()}
            />
          </div>
          <div className="vs-framing-sides">
            {(
              [
                ['top', 'bottom', 'framing.cut.top'],
                ['bottom', 'top', 'framing.cut.bottom'],
                ['left', 'right', 'framing.cut.left'],
                ['right', 'left', 'framing.cut.right'],
              ] as const
            ).map(([name, other, label]) => (
              <Field key={name} label={t(label)} hint="%">
                <NumberInput
                  value={Math.round(crop[name] * 100)}
                  min={0}
                  max={95}
                  onChange={side(name, other)}
                />
              </Field>
            ))}
          </div>
        </div>
        {natural ? (
          <div className="vs-framing-previews">
            <p className="vs-field-label">{t('framing.previews')}</p>
            {PREVIEW_RATIOS.map(([label, ratio]) => {
              const at = frame(natural, ratio, crop, hotspot)
              return (
                <figure key={label} className="vs-framing-preview">
                  <span className="vs-framing-box" style={{ aspectRatio: String(ratio) }}>
                    <img
                      src={url}
                      alt=""
                      style={{
                        width: `${at.width * 100}%`,
                        height: `${at.height * 100}%`,
                        left: `${at.left * 100}%`,
                        top: `${at.top * 100}%`,
                      }}
                    />
                  </span>
                  <figcaption>{t(label)}</figcaption>
                </figure>
              )
            })}
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}

/**
 * An asset field: which asset, and the details of this one use of it (spec
 * section 03). Filled, it is the thumbnail and name, then Crop, a Replace
 * menu (choose from the library, upload) and More (open the asset,
 * remove). Empty, it is Choose and Upload. A file dropped on it replaces it.
 */
export function AssetInput(props: FieldInputProps & { bare?: boolean }) {
  const { field, path, value, doc, onChange, issues, readOnly, epoch, bare } = props
  const { assets, navigate } = useStudio()
  const strings = useStrings()
  const t = translator(strings)
  const [picking, setPicking] = useState(false)
  const [framing, setFraming] = useState(false)
  const id = refOf(value)
  const asset = useDocument(id)
  const use = (value ?? {}) as Record<string, unknown>
  const image = isImage(asset.data)
  const url = useAssetUrl(asset.data, framing)
  const extra: Record<string, FieldManifest> = { ...field.fields }
  for (const reserved of ['alt', 'crop', 'hotspot']) delete extra[reserved]
  // A new asset: alternative text and framing belong to the old one, so they are not carried over.
  const choose = (assetId: string) => onChange(setStep(doc, path, { _ref: assetId }))
  const upload = useUpload((ids) => {
    if (ids[0]) choose(ids[0])
  })
  const drop = useDropFiles((files) => void upload.run([...files].slice(0, 1)), !readOnly && assets)
  const chooser = useFileChooser((files) => void upload.run(files ? [...files].slice(0, 1) : []))
  const crop = readCrop(use.crop)
  const hotspot = readHotspot(use.hotspot)
  const framed = [
    crop ? t('asset.cropped') : '',
    hotspot
      ? t('asset.focusAt', {
          x: strings.number(Math.round(hotspot.x * 100) / 100, { style: 'percent' }),
          y: strings.number(Math.round(hotspot.y * 100) / 100, { style: 'percent' }),
        })
      : '',
  ]
    .filter(Boolean)
    .join(', ')
  const width = typeof asset.data?.width === 'number' ? asset.data.width : undefined
  const height = typeof asset.data?.height === 'number' ? asset.data.height : undefined
  return (
    <FieldShell props={props} group bare={bare === true}>
      <div
        className={cx('vs-ref', 'vs-asset', drop.over && 'vs-drop-over', !id && 'vs-ref-empty')}
        {...drop.handlers}
      >
        {chooser.input}
        {id ? (
          <>
            <AssetThumb asset={asset.data} full className="vs-asset-thumb" />
            <span className="vs-ref-main">
              <span className="vs-ref-title">
                {typeof asset.data?.filename === 'string' ? asset.data.filename : id}
              </span>
              <span className="vs-ref-meta">
                {upload.busy
                  ? t('upload.busy')
                  : [
                      formatSize(asset.data?.size, strings),
                      width && height ? `${width} × ${height}` : '',
                      framed,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
              </span>
            </span>
          </>
        ) : (
          <span className="vs-ref-main vs-ref-meta">
            {upload.busy ? t('upload.busy') : assets && !readOnly ? t('asset.none.drop') : t('asset.none')}
          </span>
        )}
        {readOnly ? null : id ? (
          <span className="vs-item-actions">
            {image ? (
              <Button size="sm" onClick={() => setFraming(true)}>
                {t('asset.crop')}
              </Button>
            ) : null}
            {assets ? (
              <Menu
                trigger={
                  <Button size="sm" iconEnd={icons.ChevronDown} disabled={upload.busy}>
                    {t('asset.replace')}
                  </Button>
                }
                items={[
                  { label: t('asset.chooseFromLibrary'), onSelect: () => setPicking(true) },
                  { label: t('asset.uploadFile'), onSelect: chooser.open },
                ]}
              />
            ) : (
              <Button size="sm" onClick={() => setPicking(true)}>
                {t('asset.replace')}
              </Button>
            )}
            <Menu
              trigger={<IconButton size="sm" icon={icons.More} label={t('asset.more')} />}
              items={[
                { label: t('asset.open'), onSelect: () => navigate(`/doc/${id}`) },
                ...(bare
                  ? []
                  : [
                      { kind: 'separator' as const },
                      {
                        label: t('common.remove'),
                        danger: true,
                        onSelect: () => onChange(setStep(doc, path, undefined)),
                      },
                    ]),
              ]}
            />
          </span>
        ) : (
          <span className="vs-item-actions">
            <Button size="sm" onClick={() => setPicking(true)}>
              {t('reference.choose')}
            </Button>
            {assets ? (
              <Button
                size="sm"
                icon={icons.Upload}
                busy={upload.busy}
                disabled={upload.busy}
                onClick={chooser.open}
              >
                {t('upload.label')}
              </Button>
            ) : null}
          </span>
        )}
      </div>
      {upload.problem ? <p className="vs-field-note vs-text-danger">{upload.problem}</p> : null}
      {id ? (
        <div className="vs-nested">
          <div className="vs-form-fields">
            <div className="vs-form-cell" data-field="alt">
              <Field
                label={t('asset.alt')}
                help={
                  typeof asset.data?.alt === 'string' && asset.data.alt
                    ? t('asset.alt.helpWithOwn', { alt: asset.data.alt })
                    : t('asset.alt.help')
                }
              >
                <TextInput
                  type="text"
                  value={typeof use.alt === 'string' ? use.alt : ''}
                  readOnly={readOnly}
                  onChange={(event) => onChange(setStep(doc, [...path, 'alt'], event.target.value))}
                />
              </Field>
            </div>
          </div>
          {Object.keys(extra).length ? (
            <FieldSet
              fields={extra}
              path={path}
              value={value}
              doc={doc}
              onChange={onChange}
              issues={issues}
              readOnly={readOnly}
              epoch={epoch}
            />
          ) : null}
        </div>
      ) : null}
      {picking ? (
        <DocumentPicker
          title={t('asset.pick')}
          types={[ASSET_TYPE]}
          onClose={() => setPicking(false)}
          onPick={(row) => {
            setPicking(false)
            choose(row._id)
          }}
        />
      ) : null}
      {framing && url.data ? (
        <FramingDialog
          url={url.data}
          size={width && height ? { width, height } : undefined}
          initial={{ crop: crop ?? NO_CROP, hotspot: hotspot ?? CENTRE }}
          onClose={() => setFraming(false)}
          onApply={(next) => {
            setFraming(false)
            const uncut = Object.values(next.crop).every((share) => share === 0)
            const centred = next.hotspot.x === CENTRE.x && next.hotspot.y === CENTRE.y
            onChange([
              ...setStep(doc, [...path, 'crop'], uncut ? undefined : next.crop),
              ...setStep(doc, [...path, 'hotspot'], centred && !hotspot ? undefined : next.hotspot),
            ])
          }}
        />
      ) : null}
    </FieldShell>
  )
}
