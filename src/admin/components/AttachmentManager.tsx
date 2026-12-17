import { FileText, Image as ImageIcon, Paperclip, Trash2, Upload } from 'lucide-react'
import { useState } from 'react'

import { ATTACHMENT_CATEGORIES, MAX_ATTACHMENT_BYTES, type LeadAttachmentDto } from '../../shared/leads'
import { adminDelete, adminUpload, type ApiFailure } from '../lib/api'
import { Badge, Button } from './ui'

const inputClass = 'h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px] outline-none focus:border-forest focus:ring-2 focus:ring-forest/15'

const formatBytes = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)

export function AttachmentManager({
  leadId,
  attachments,
  canWrite,
  onChanged,
}: {
  leadId: string
  attachments: LeadAttachmentDto[]
  canWrite: boolean
  onChanged: () => void
}) {
  const [category, setCategory] = useState<string>('food')
  const [description, setDescription] = useState('')
  const [files, setFiles] = useState<FileList | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const upload = async () => {
    if (!files?.length) {
      setError('Choose at least one file.')
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    const form = new FormData()
    form.set('category', category)
    if (description.trim()) form.set('description', description.trim())
    for (const file of Array.from(files)) form.append('files', file)
    const result = await adminUpload<{ attachments: LeadAttachmentDto[] }>(`/api/admin/leads/${leadId}/attachments`, form)
    setBusy(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    setFiles(null)
    setDescription('')
    setNotice(`${result.data.attachments.length} file${result.data.attachments.length === 1 ? '' : 's'} uploaded.`)
    onChanged()
  }

  const remove = async (attachment: LeadAttachmentDto) => {
    setBusy(true)
    setError(null)
    const result = await adminDelete(`/api/admin/leads/${leadId}/attachments/${attachment.id}`)
    setBusy(false)
    if (!result.ok) {
      setError((result as ApiFailure).message)
      return
    }
    onChanged()
  }

  const canPreview = (file: LeadAttachmentDto) =>
    file.previewable && (file.contentType.startsWith('image/') || file.contentType === 'application/pdf')

  return (
    <div className="space-y-4">
      {canWrite && (
        <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 p-4">
          <div className="grid gap-2 sm:grid-cols-[1fr_1.2fr]">
            <select value={category} onChange={(event) => setCategory(event.target.value)} aria-label="Attachment category" className={inputClass}>
              {ATTACHMENT_CATEGORIES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
            <input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Optional description"
              aria-label="Attachment description"
              className={inputClass}
            />
          </div>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,application/pdf"
              onChange={(event) => setFiles(event.target.files)}
              aria-label="Choose files"
              className="block w-full text-[12.5px] text-zinc-600 file:mr-3 file:h-8 file:rounded-lg file:border-0 file:bg-white file:px-3 file:text-[12.5px] file:font-semibold file:text-zinc-700 file:ring-1 file:ring-zinc-300"
            />
            <Button onClick={() => void upload()} loading={busy} disabled={!files?.length}>
              <Upload className="size-3.5" aria-hidden /> Upload
            </Button>
          </div>
          <p className="mt-2 text-[11.5px] text-zinc-500">
            JPG, PNG, WebP or PDF, up to {Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB each. Files are checked by content and stored privately.
          </p>
        </div>
      )}

      {notice && <p className="text-[12.5px] text-emerald-700">{notice}</p>}
      {error && <p className="text-[12.5px] text-red-600">{error}</p>}

      {attachments.length === 0 ? (
        <p className="flex items-center gap-2 rounded-lg bg-zinc-50 px-3 py-4 text-[12.5px] text-zinc-500">
          <Paperclip className="size-4" aria-hidden /> No photographs or documents yet. Attachments are optional.
        </p>
      ) : (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200">
          {attachments.map((file) => (
            <li key={file.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-zinc-100 text-zinc-500">
                {file.contentType === 'application/pdf' ? <FileText className="size-4" aria-hidden /> : <ImageIcon className="size-4" aria-hidden />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-zinc-900">{file.originalFilename}</p>
                <p className="text-[11.5px] text-zinc-500">
                  {ATTACHMENT_CATEGORIES.find((entry) => entry.value === file.category)?.label ?? file.category} · {formatBytes(file.sizeBytes)}
                  {file.description ? ` · ${file.description}` : ''}
                </p>
              </div>
              <Badge tone="neutral">{file.contentType === 'application/pdf' ? 'PDF' : file.contentType.replace('image/', '').toUpperCase()}</Badge>
              {canPreview(file) && (
                <a
                  href={`/api/admin/leads/${leadId}/attachments/${file.id}/content`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[12px] font-semibold text-forest hover:underline"
                >
                  {file.previewable ? 'Preview' : 'Open'}
                </a>
              )}
              {canWrite && (
                <button
                  type="button"
                  onClick={() => void remove(file)}
                  aria-label={`Delete ${file.originalFilename}`}
                  className="grid size-7 place-items-center rounded-lg text-zinc-400 hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
