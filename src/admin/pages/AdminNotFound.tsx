import { Link } from 'react-router'

import { Card, PageHeader } from '../components/ui'

export function AdminNotFound() {
  return (
    <div className="space-y-6">
      <PageHeader title="Not found" description="That admin page does not exist." />
      <Card>
        <Link to="/admin" className="text-[13px] font-semibold text-forest hover:underline">
          Back to the dashboard
        </Link>
      </Card>
    </div>
  )
}
