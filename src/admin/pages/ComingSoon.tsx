import { Construction } from 'lucide-react'
import { Link } from 'react-router'

import { Badge, Card, PageHeader } from '../components/ui'

export function ComingSoon({
  title,
  description,
  stage,
  planned,
}: {
  title: string
  description: string
  stage: number
  planned: string[]
}) {
  return (
    <div className="space-y-6">
      <PageHeader title={title} description={description} badge={<Badge tone="amber">Stage {stage} · not built yet</Badge>} />

      <Card>
        <div className="flex items-start gap-4">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-700">
            <Construction className="size-5" aria-hidden />
          </span>
          <div>
            <p className="text-[14px] font-semibold text-zinc-900">This section is intentionally empty</p>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-zinc-600">
              Stage 2 built the foundation only: database, administrator access, audit trail, job queue and this shell. {title} is scheduled for
              Stage {stage} and will be built on top of it.
            </p>
            <ul className="mt-4 space-y-2 text-[13px] text-zinc-600">
              {planned.map((item) => (
                <li key={item} className="flex gap-2">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-zinc-300" aria-hidden />
                  {item}
                </li>
              ))}
            </ul>
            <Link to="/admin" className="mt-5 inline-block text-[13px] font-semibold text-forest hover:underline">
              Back to the dashboard
            </Link>
          </div>
        </div>
      </Card>
    </div>
  )
}
