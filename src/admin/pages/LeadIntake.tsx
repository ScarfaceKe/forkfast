import { ArrowLeft, Camera, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router'

import { Card, PageHeader } from '../components/ui'
import { ScreenshotIntakeForm } from '../components/ScreenshotIntake'

export function ScreenshotIntakePage({ canWrite }: { canWrite: boolean }) {
  return (
    <div className="space-y-5">
      <PageHeader
        title="Screenshot lead intake"
        description="Upload one or many screenshots from TikTok, Instagram, Facebook, Google Maps, websites or directories. My Restaurant stores each original, reads it with vision, creates one independent lead per phone number, inspects any website and prepares a personalised preview."
        actions={
          <Link to="/admin/leads" className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50">
            <ArrowLeft className="size-3.5" aria-hidden /> Leads
          </Link>
        }
      />
      <Card title="Submit screenshots" description="Pick from your phone gallery or computer. Remove wrong images before upload; retry failed files without losing the successful ones.">
        <ScreenshotIntakeForm canWrite={canWrite} />
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="What happens after upload">
          <ol className="list-decimal space-y-2 pl-5 text-[13px] leading-relaxed text-zinc-700">
            <li>Each image is checked by file content (JPG, PNG or WebP), stored privately and given a screenshot ID and processing status.</li>
            <li>A two-pass vision job reads the image: extraction, then verification against the same image. Unclear fields are flagged, not guessed.</li>
            <li>Every distinct phone number becomes its own contact lead. Branches share a parent brand but keep separate permissions, previews and conversations.</li>
            <li>Any discovered website is inspected page by page before the first sales introduction. Inaccessible sites are reported honestly, never called poor.</li>
            <li>A personalised preview and introduction are generated from verified facts. A WhatsApp draft is created only when that contact has recorded permission.</li>
          </ol>
        </Card>
        <Card title="Privacy and permission rules">
          <ul className="space-y-2 text-[13px] leading-relaxed text-zinc-700">
            <li className="flex gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-forest" aria-hidden /> Screenshots are stored in private storage and opened only through authenticated admin endpoints.</li>
            <li className="flex gap-2"><Camera className="mt-0.5 size-4 shrink-0 text-forest" aria-hidden /> Maximum 10 screenshots per upload request, 8 MB each. Add more to the same lead later.</li>
            <li className="flex gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-forest" aria-hidden /> A phone number visible in a screenshot or public website is never treated as marketing consent.</li>
            <li className="flex gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-forest" aria-hidden /> The existing maximum of two unanswered follow-ups stays in force, and stops on reply, rejection, opt-out or purchase.</li>
          </ul>
        </Card>
      </div>
    </div>
  )
}
