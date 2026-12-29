import { ImagePlus, RotateCw, Trash2, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'

import { MAX_ATTACHMENT_BYTES, type LeadMetaResponse } from '../../shared/leads'
import { SCREENSHOT_SOURCES } from '../../shared/screenshot-intelligence'
import { adminGet, type ApiFailure, type ApiResult } from '../lib/api'
import { Button, Notice } from './ui'

const inputClass =
  'h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px] text-zinc-900 outline-none focus:border-forest focus:ring-2 focus:ring-forest/15'
const areaClass =
  'w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-2 text-[13px] text-zinc-900 outline-none focus:border-forest focus:ring-2 focus:ring-forest/15'
const ACCEPT = 'image/jpeg,image/png,image/webp'

const formatBytes = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`

function uploadWithProgress<T>(url: string, form: FormData, onProgress: (percent: number) => void): Promise<ApiResult<T>> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    xhr.withCredentials = true
    xhr.setRequestHeader('Accept', 'application/json')
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)))
    }
    xhr.onerror = () => resolve({ ok: false, status: 0, code: 'network_error', message: 'Could not reach the server. Check your connection and retry.' })
    xhr.onabort = () => resolve({ ok: false, status: 0, code: 'upload_aborted', message: 'The upload was stopped before it finished.' })
    xhr.onload = () => {
      let payload: unknown = null
      try {
        payload = JSON.parse(xhr.responseText)
      } catch {
        payload = null
      }
      const envelope = payload as { ok?: boolean; data?: T; error?: { code?: string; message?: string; details?: unknown } } | null
      if (xhr.status >= 200 && xhr.status < 300 && envelope?.ok === true) {
        onProgress(100)
        resolve({ ok: true, data: envelope.data as T })
        return
      }
      resolve({
        ok: false,
        status: xhr.status,
        code: envelope?.error?.code ?? 'http_error',
        message: envelope?.error?.message ?? `Upload failed with status ${xhr.status}.`,
        details: envelope?.error?.details,
      })
    }
    xhr.send(form)
  })
}

interface PickedFile {
  key: string
  file: File
  previewUrl: string
  status: 'ready' | 'uploading' | 'uploaded' | 'failed'
  progress: number
  error: string | null
}

function validateFile(file: File): string | null {
  const extensionOk = /\.(jpe?g|png|webp)$/i.test(file.name)
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) && !(file.type === '' && extensionOk)) {
    return 'Only JPG, PNG and WebP images are accepted.'
  }
  if (file.size === 0) return 'This file is empty.'
  if (file.size > MAX_ATTACHMENT_BYTES) return `This file is larger than ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB.`
  return null
}

function PickedFilesList({
  files,
  disabled,
  onRemove,
  onRetry,
  retrying,
}: {
  files: PickedFile[]
  disabled: boolean
  onRemove: (key: string) => void
  onRetry: (key: string) => void
  retrying: string | null
}) {
  if (!files.length) {
    return (
      <p className="flex items-center gap-2 rounded-lg bg-zinc-50 px-3 py-4 text-[12.5px] text-zinc-500">
        <ImagePlus className="size-4" aria-hidden /> No screenshots selected yet. Choose from your phone gallery or computer.
      </p>
    )
  }
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {files.map((entry) => (
        <li key={entry.key} className="flex gap-3 rounded-xl border border-zinc-200 bg-white p-2.5">
          <img src={entry.previewUrl} alt={`Preview of ${entry.file.name}`} className="size-20 shrink-0 rounded-lg object-cover ring-1 ring-zinc-200" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] font-medium text-zinc-900" title={entry.file.name}>{entry.file.name}</p>
            <p className="text-[11px] text-zinc-500">
              {(entry.file.type.replace('image/', '') || entry.file.name.split('.').pop() || 'image').toUpperCase()} · {formatBytes(entry.file.size)}
            </p>
            {(entry.status === 'uploading' || (entry.status === 'uploaded' && entry.progress < 100)) && (
              <div className="mt-2">
                <div className="h-1.5 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={entry.progress}>
                  <div className="h-full rounded-full bg-forest transition-all" style={{ width: `${entry.progress}%` }} />
                </div>
                <p className="mt-1 text-[11px] text-zinc-500">Storing and verifying… {entry.progress}%</p>
              </div>
            )}
            {entry.status === 'uploaded' && <p className="mt-1 text-[11px] font-medium text-emerald-700">Stored and verified</p>}
            {entry.error && <p className="mt-1 text-[11px] leading-snug text-red-600">{entry.error}</p>}
            {entry.status === 'failed' && (
              <button
                type="button"
                onClick={() => onRetry(entry.key)}
                disabled={disabled || retrying === entry.key}
                className="mt-1 inline-flex items-center gap-1 text-[11.5px] font-semibold text-forest hover:underline disabled:opacity-50"
              >
                <RotateCw className="size-3" aria-hidden /> {retrying === entry.key ? 'Retrying…' : 'Retry upload'}
              </button>
            )}
          </div>
          {entry.status !== 'uploading' && (
            <button
              type="button"
              onClick={() => onRemove(entry.key)}
              disabled={disabled}
              aria-label={`Remove ${entry.file.name}`}
              className="grid size-7 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-40"
            >
              <Trash2 className="size-3.5" aria-hidden />
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

function usePickedFiles() {
  const [files, setFiles] = useState<PickedFile[]>([])
  const filesRef = useRef<PickedFile[]>([])
  filesRef.current = files

  useEffect(() => () => {
    for (const entry of filesRef.current) URL.revokeObjectURL(entry.previewUrl)
  }, [])

  const addFiles = (incoming: FileList | File[]) => {
    const next: PickedFile[] = []
    for (const file of Array.from(incoming)) {
      const problem = validateFile(file)
      next.push({
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        status: problem ? 'failed' : 'ready',
        progress: 0,
        error: problem,
      })
    }
    setFiles((current) => [...current, ...next])
  }

  const patch = (key: string, value: Partial<PickedFile>) =>
    setFiles((current) => current.map((entry) => (entry.key === key ? { ...entry, ...value } : entry)))

  const remove = (key: string) =>
    setFiles((current) => {
      const target = current.find((entry) => entry.key === key)
      if (target) URL.revokeObjectURL(target.previewUrl)
      return current.filter((entry) => entry.key !== key)
    })

  const clear = () => {
    setFiles((current) => {
      for (const entry of current) URL.revokeObjectURL(entry.previewUrl)
      return []
    })
  }

  return { files, setFiles, addFiles, patch, remove, clear }
}

/** Screenshot-first lead submission with real upload progress, local previews and retry. */
export function ScreenshotIntakeForm({ canWrite, onUploaded }: { canWrite: boolean; onUploaded?: () => void }) {
  const picked = usePickedFiles()
  const [meta, setMeta] = useState<LeadMetaResponse | null>(null)
  const [source, setSource] = useState<string>('tiktok')
  const [sourceUrl, setSourceUrl] = useState('')
  const [fields, setFields] = useState({
    businessName: '',
    category: '',
    description: '',
    location: '',
    town: '',
    county: '',
    shoppingMall: '',
    branch: '',
    websiteUrl: '',
  })
  const [submitting, setSubmitting] = useState(false)
  const [progress, setProgress] = useState(0)
  const [createdLeadId, setCreatedLeadId] = useState<string | null>(null)
  const [uploadedCount, setUploadedCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [retrying, setRetrying] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    adminGet<LeadMetaResponse>('/api/admin/leads/meta').then((result) => {
      if (active && result.ok) setMeta(result.data)
    })
    return () => {
      active = false
    }
  }, [])

  const categories = useMemo(() => meta?.categories ?? [], [meta])
  const field = (key: keyof typeof fields) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setFields((current) => ({ ...current, [key]: event.target.value }))

  const appendFields = (form: FormData) => {
    if (source) form.set('source', source)
    if (sourceUrl.trim()) form.set('sourceUrl', sourceUrl.trim())
    for (const [key, value] of Object.entries(fields)) {
      if (value.trim()) form.set(key, value.trim())
    }
  }

  const submit = async () => {
    setError(null)
    setNotice(null)
    const valid = picked.files.filter((entry) => !entry.error && entry.status === 'ready')
    if (!valid.length) {
      setError('Choose at least one JPG, PNG or WebP screenshot first.')
      return
    }
    setSubmitting(true)
    setProgress(0)
    const uploading = new Set(valid.map((entry) => entry.key))
    picked.setFiles((current) => current.map((entry) => (uploading.has(entry.key) ? { ...entry, status: 'uploading', progress: 0, error: null } : entry)))
    const form = new FormData()
    for (const entry of valid) {
      form.append('files', entry.file)
      form.append('fileKeys', entry.key)
    }
    appendFields(form)
    // After a partial success, remaining files join the same lead instead of
    // creating a second staging submission.
    const target = createdLeadId ? `/api/admin/leads/${createdLeadId}/screenshots` : '/api/admin/leads/screenshot-intake'
    const result = await uploadWithProgress<{
      leadId?: string
      screenshots?: { id: string; originalFilename: string }[]
      errors?: { filename: string; message: string; key?: string }[]
      acceptedKeys?: string[]
    }>(target, form, (percent) => {
      setProgress(percent)
      picked.setFiles((current) => current.map((entry) => (uploading.has(entry.key) ? { ...entry, progress: percent } : entry)))
    })
    setSubmitting(false)
    if (!result.ok) {
      const failure = result as ApiFailure
      setError(failure.message)
      picked.setFiles((current) => current.map((entry) => (uploading.has(entry.key) ? { ...entry, status: 'failed', error: failure.message } : entry)))
      return
    }
    const data = result.data
    const accepted = new Set(data.acceptedKeys ?? [])
    const errorByKey = new Map<string, string>()
    const errorByName = new Map<string, string>()
    for (const entry of data.errors ?? []) {
      if (entry.key) errorByKey.set(entry.key, entry.message)
      errorByName.set(entry.filename, entry.message)
    }
    const storedNames = new Set((data.screenshots ?? []).map((entry) => entry.originalFilename))
    let acceptedCount = 0
    picked.setFiles((current) =>
      current.map((entry) => {
        if (!uploading.has(entry.key)) return entry
        const message = errorByKey.get(entry.key) ?? errorByName.get(entry.file.name)
        if (message && !accepted.has(entry.key)) return { ...entry, status: 'failed', error: message }
        if (accepted.has(entry.key) || storedNames.has(entry.file.name)) {
          acceptedCount += 1
          return { ...entry, status: 'uploaded', progress: 100, error: null }
        }
        return { ...entry, status: 'failed', error: 'The server did not confirm this file. Retry the upload.' }
      }),
    )
    const stored = data.screenshots?.length ?? acceptedCount
    if (data.leadId) setCreatedLeadId(data.leadId)
    setUploadedCount((count) => count + stored)
    setProgress(100)
    setNotice(`${stored} screenshot(s) stored and queued for extraction.${data.errors?.length ? ` ${data.errors.length} failed — retry below.` : ''}`)
    onUploaded?.()
  }

  const retry = async (key: string) => {
    const entry = picked.files.find((candidate) => candidate.key === key)
    if (!entry || entry.error?.startsWith('Only JPG') || entry.error?.includes('larger than') || entry.error === 'This file is empty.') return
    setRetrying(key)
    picked.patch(key, { status: 'uploading', progress: 0, error: null })
    const form = new FormData()
    form.append('files', entry.file)
    form.append('fileKeys', entry.key)
    appendFields(form)
    const target = createdLeadId ? `/api/admin/leads/${createdLeadId}/screenshots` : '/api/admin/leads/screenshot-intake'
    const result = await uploadWithProgress<{ screenshots?: { id: string }[]; leadId?: string; acceptedKeys?: string[]; errors?: { message: string; key?: string }[] }>(target, form, (percent) => picked.patch(key, { progress: percent }))
    setRetrying(null)
    if (!result.ok) {
      picked.patch(key, { status: 'failed', error: result.message })
      return
    }
    const serverError = (result.data.errors ?? [])[0]?.message
    if (serverError) {
      picked.patch(key, { status: 'failed', error: serverError })
      return
    }
    if (!createdLeadId && result.data.leadId) setCreatedLeadId(result.data.leadId)
    picked.patch(key, { status: 'uploaded', progress: 100, error: null })
    setUploadedCount((count) => count + 1)
    setNotice('Failed screenshot uploaded on retry.')
    onUploaded?.()
  }

  if (!canWrite) {
    return <Notice tone="warn" title="Read-only account">Only a writable administrator can upload screenshots.</Notice>
  }

  return (
    <div className="space-y-4">
      {notice && <Notice tone="info" title="Screenshots accepted">{notice}</Notice>}
      {error && <Notice tone="error" title="Upload issue">{error}</Notice>}

      <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-[12.5px] font-medium text-zinc-700">Screenshot source</span>
            <select value={source} onChange={(event) => setSource(event.target.value)} aria-label="Screenshot source" className={inputClass}>
              {SCREENSHOT_SOURCES.map((entry) => (
                <option key={entry.value} value={entry.value}>{entry.label}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[12.5px] font-medium text-zinc-700">Source profile or post URL (optional)</span>
            <input value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="https://www.tiktok.com/@restaurant/video/…" className={inputClass} />
          </label>
        </div>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            type="file"
            multiple
            accept={ACCEPT}
            onChange={(event) => {
              if (event.target.files?.length) picked.addFiles(event.target.files)
              event.target.value = ''
            }}
            aria-label="Choose screenshots"
            className="block w-full text-[12.5px] text-zinc-600 file:mr-3 file:h-9 file:rounded-lg file:border-0 file:bg-white file:px-3 file:text-[12.5px] file:font-semibold file:text-zinc-700 file:ring-1 file:ring-zinc-300"
          />
          <span className="shrink-0 text-[11.5px] text-zinc-500">JPG, PNG or WebP · up to {Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB each · 10 per upload</span>
        </div>
        <p className="mt-2 text-[11.5px] text-zinc-500">On Android, the chooser lets you pick from Gallery, Camera or Files. Every screenshot is stored privately before processing starts.</p>
      </div>

      <PickedFilesList
        files={picked.files}
        disabled={submitting}
        retrying={retrying}
        onRemove={(key) => picked.remove(key)}
        onRetry={(key) => void retry(key)}
      />

      {submitting && (
        <div>
          <div className="h-2 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
            <div className="h-full rounded-full bg-forest transition-all" style={{ width: `${progress}%` }} />
          </div>
          <p className="mt-1 text-[12px] text-zinc-500">Uploading and verifying screenshots… {progress}%</p>
        </div>
      )}

      <details className="rounded-xl border border-zinc-200 bg-white p-4" open>
        <summary className="cursor-pointer text-[13px] font-semibold text-zinc-900">Business information (optional — helps when text in a screenshot is unclear)</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-zinc-700">Business name</span>
            <input value={fields.businessName} onChange={field('businessName')} className={inputClass} placeholder="e.g. FirstClass Burger & Pizza" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-zinc-700">Category</span>
            <select value={fields.category} onChange={field('category')} className={inputClass}>
              <option value="">Detect from screenshots</option>
              {categories.map((entry) => (
                <option key={entry.slug} value={entry.slug}>{entry.label}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-zinc-700">Website URL</span>
            <input value={fields.websiteUrl} onChange={field('websiteUrl')} className={inputClass} placeholder="https://…" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-zinc-700">Branch name</span>
            <input value={fields.branch} onChange={field('branch')} className={inputClass} placeholder="e.g. Kitengela" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-zinc-700">Town</span>
            <input value={fields.town} onChange={field('town')} className={inputClass} placeholder="e.g. Kitengela" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-zinc-700">County</span>
            <input value={fields.county} onChange={field('county')} className={inputClass} placeholder="e.g. Kajiado" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-zinc-700">Shopping centre / estate</span>
            <input value={fields.shoppingMall} onChange={field('shoppingMall')} className={inputClass} />
          </label>
          <label className="block sm:col-span-2">
            <span className="mb-1 block text-[12px] font-medium text-zinc-700">Physical address or area</span>
            <input value={fields.location} onChange={field('location')} className={inputClass} placeholder="Street, estate or landmark" />
          </label>
          <label className="block sm:col-span-2 xl:col-span-3">
            <span className="mb-1 block text-[12px] font-medium text-zinc-700">Description / notes</span>
            <textarea value={fields.description} onChange={field('description')} rows={2} className={areaClass} />
          </label>
        </div>
      </details>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void submit()} loading={submitting} disabled={submitting || !picked.files.some((entry) => entry.status === 'ready' && !entry.error)}>
          <Upload className="size-3.5" aria-hidden /> {uploadedCount > 0 ? 'Upload remaining screenshots' : 'Upload and analyse screenshots'}
        </Button>
        {uploadedCount > 0 && (
          <>
            <Link to="/admin/leads" className="inline-flex h-9 items-center rounded-lg border border-zinc-300 bg-white px-3 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50">
              View leads
            </Link>
            {createdLeadId && (
              <Link to={`/admin/leads/${createdLeadId}/intelligence`} className="text-[13px] font-semibold text-forest hover:underline">
                Open extraction record
              </Link>
            )}
          </>
        )}
      </div>
    </div>
  )
}

/** Adds more screenshots to an existing lead. Existing files and extractions are preserved. */
export function ScreenshotUploader({ leadId, canWrite, onUploaded }: { leadId: string; canWrite: boolean; onUploaded: () => void }) {
  const picked = usePickedFiles()
  const [source, setSource] = useState('other')
  const [sourceUrl, setSourceUrl] = useState('')
  const [statement, setStatement] = useState('')
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [retrying, setRetrying] = useState<string | null>(null)

  if (!canWrite) return null

  const upload = async () => {
    const valid = picked.files.filter((entry) => !entry.error && entry.status === 'ready')
    if (!valid.length) {
      setError('Choose at least one JPG, PNG or WebP screenshot.')
      return
    }
    setError(null)
    setNotice(null)
    setUploading(true)
    setProgress(0)
    const keys = new Set(valid.map((entry) => entry.key))
    picked.setFiles((current) => current.map((entry) => (keys.has(entry.key) ? { ...entry, status: 'uploading', progress: 0, error: null } : entry)))
    const form = new FormData()
    for (const entry of valid) {
      form.append('files', entry.file)
      form.append('fileKeys', entry.key)
    }
    form.set('source', source)
    if (sourceUrl.trim()) form.set('sourceUrl', sourceUrl.trim())
    if (statement.trim()) form.set('description', statement.trim())
    const result = await uploadWithProgress<{
      screenshots: { id: string; originalFilename: string }[]
      errors?: { filename: string; message: string; key?: string }[]
      acceptedKeys?: string[]
    }>(`/api/admin/leads/${leadId}/screenshots`, form, (percent) => {
      setProgress(percent)
      picked.setFiles((current) => current.map((entry) => (keys.has(entry.key) ? { ...entry, progress: percent } : entry)))
    })
    setUploading(false)
    if (!result.ok) {
      setError(result.message)
      picked.setFiles((current) => current.map((entry) => (keys.has(entry.key) ? { ...entry, status: 'failed', error: result.message } : entry)))
      return
    }
    const accepted = new Set(result.data.acceptedKeys ?? [])
    const errorByKey = new Map<string, string>()
    for (const entry of result.data.errors ?? []) if (entry.key) errorByKey.set(entry.key, entry.message)
    picked.setFiles((current) =>
      current.map((entry) => {
        if (!keys.has(entry.key)) return entry
        const message = errorByKey.get(entry.key)
        if (message && !accepted.has(entry.key)) return { ...entry, status: 'failed', error: message }
        if (accepted.has(entry.key) || result.data.screenshots.some((shot) => shot.originalFilename === entry.file.name)) {
          return { ...entry, status: 'uploaded', progress: 100, error: null }
        }
        return { ...entry, status: 'failed', error: 'The server did not confirm this file. Retry the upload.' }
      }),
    )
    const failed = result.data.errors?.length ?? 0
    setNotice(`${result.data.screenshots.length} screenshot(s) added and queued. Existing extraction results were kept.${failed ? ` ${failed} failed — retry below.` : ''}`)
    onUploaded()
  }

  const retry = async (key: string) => {
    const entry = picked.files.find((candidate) => candidate.key === key)
    if (!entry) return
    if (entry.error?.startsWith('Only JPG') || entry.error?.includes('larger than') || entry.error === 'This file is empty.') return
    setRetrying(key)
    picked.patch(key, { status: 'uploading', progress: 0, error: null })
    const form = new FormData()
    form.append('files', entry.file)
    form.append('fileKeys', entry.key)
    form.set('source', source)
    if (sourceUrl.trim()) form.set('sourceUrl', sourceUrl.trim())
    const result = await uploadWithProgress<{ screenshots: { id: string }[]; errors?: { message: string }[] }>(`/api/admin/leads/${leadId}/screenshots`, form, (percent) => picked.patch(key, { progress: percent }))
    setRetrying(null)
    if (!result.ok) {
      picked.patch(key, { status: 'failed', error: result.message })
      return
    }
    picked.patch(key, { status: 'uploaded', progress: 100, error: null })
    setNotice('Failed screenshot uploaded on retry.')
    onUploaded()
  }

  return (
    <div className="space-y-3">
      {notice && <Notice tone="info" title="Screenshots added">{notice}</Notice>}
      {error && <Notice tone="error" title="Upload issue">{error}</Notice>}
      <div className="grid gap-2 sm:grid-cols-2">
        <select value={source} onChange={(event) => setSource(event.target.value)} aria-label="Screenshot source" className={inputClass}>
          {SCREENSHOT_SOURCES.map((entry) => (
            <option key={entry.value} value={entry.value}>{entry.label}</option>
          ))}
        </select>
        <input value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} aria-label="Source URL" placeholder="Source URL (optional)" className={inputClass} />
        <input value={statement} onChange={(event) => setStatement(event.target.value)} aria-label="Screenshot description" placeholder="Short description (optional)" className={`${inputClass} sm:col-span-2`} />
      </div>
      <input
        type="file"
        multiple
        accept={ACCEPT}
        onChange={(event) => {
          if (event.target.files?.length) picked.addFiles(event.target.files)
          event.target.value = ''
        }}
        aria-label="Add screenshots to this lead"
        className="block w-full text-[12.5px] text-zinc-600 file:mr-3 file:h-9 file:rounded-lg file:border-0 file:bg-white file:px-3 file:text-[12.5px] file:font-semibold file:text-zinc-700 file:ring-1 file:ring-zinc-300"
      />
      <PickedFilesList files={picked.files} disabled={uploading} onRemove={(key) => picked.remove(key)} onRetry={(key) => void retry(key)} retrying={retrying} />
      {uploading && (
        <div>
          <div className="h-2 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
            <div className="h-full rounded-full bg-forest transition-all" style={{ width: `${progress}%` }} />
          </div>
          <p className="mt-1 text-[12px] text-zinc-500">Uploading screenshots… {progress}%</p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => void upload()} loading={uploading} disabled={uploading || !picked.files.some((entry) => entry.status === 'ready' && !entry.error)}>
          <Upload className="size-3.5" aria-hidden /> Add screenshots
        </Button>
        <span className="text-[11.5px] text-zinc-500">JPG, PNG, WebP · {Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB max each</span>
      </div>
    </div>
  )
}
