import {
  Activity,
  BarChart3,
  Brain,
  Briefcase,
  Building2,
  CalendarClock,
  FileText,
  ImagePlus,
  Inbox,
  LayoutDashboard,
  Mail,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  TriangleAlert,
  Wallet,
  type LucideIcon,
} from 'lucide-react'

export interface AdminNavItem {
  to: string
  label: string
  icon: LucideIcon
  /** Stage in the approved roadmap that fills this section in. */
  stage?: number
}

export interface AdminNavGroup {
  label: string
  items: AdminNavItem[]
}

export const ADMIN_NAV: AdminNavGroup[] = [
  { label: 'Overview', items: [{ to: '/admin', label: 'Dashboard', icon: LayoutDashboard }] },
  {
    label: 'Sales',
    items: [
      { to: '/admin/intelligence', label: 'Intelligence engine', icon: Sparkles },
      { to: '/admin/leads', label: 'Leads', icon: Inbox },
      { to: '/admin/screenshot-intake', label: 'Screenshot intake', icon: ImagePlus },
      { to: '/admin/sales-journey', label: 'Sales journey', icon: Activity },
      { to: '/admin/research', label: 'Research', icon: Search },
      { to: '/admin/email', label: 'Email & conversations', icon: Mail },
      { to: '/admin/demo', label: 'Demo Studio', icon: Briefcase, stage: 7 },
      { to: '/admin/whatsapp', label: 'WhatsApp assistant', icon: Mail },
      { to: '/admin/email?tab=followups', label: 'Follow-ups', icon: CalendarClock },
    ],
  },
  {
    label: 'Delivery',
    items: [
      { to: '/admin/restaurants', label: 'Restaurants', icon: Building2, stage: 7 },
      { to: '/admin/customers', label: 'Customers', icon: Building2 },
    ],
  },
  {
    label: 'Revenue',
    items: [
      { to: '/admin/pricing', label: 'Pricing', icon: Wallet, stage: 8 },
      { to: '/admin/quotations', label: 'Quotations', icon: FileText, stage: 8 },
      { to: '/admin/orders', label: 'Orders', icon: ShoppingBag, stage: 8 },
      { to: '/admin/payments', label: 'Payments', icon: Wallet, stage: 8 },
      { to: '/admin/commercial', label: 'Commercial', icon: BarChart3 },
    ],
  },
  {
    label: 'System',
    items: [
      { to: '/admin/activity', label: 'Activity Log', icon: Activity },
      { to: '/admin/ai', label: 'AI providers', icon: Brain },
      { to: '/admin/jobs', label: 'Jobs & Failures', icon: TriangleAlert },
      { to: '/admin/system', label: 'System Health', icon: ShieldCheck },
      { to: '/admin/settings', label: 'Settings', icon: Settings },
    ],
  },
]

export interface RoadmapStage {
  stage: number
  title: string
  detail: string
}

export const ROADMAP: RoadmapStage[] = [
  { stage: 5, title: 'Message drafting & email', detail: 'AI drafts for human approval, email delivery and reply handling.' },
  { stage: 6, title: 'WhatsApp (Baileys)', detail: 'Unofficial WhatsApp Web protocol via a separate Baileys Node service; pairing, inbound automation, follow-ups and opt-outs.' },
  { stage: 7, title: 'Demo studio & tenants', detail: 'Per-restaurant demos on isolated hosts, plus onboarding.' },
  { stage: 8, title: 'Quotations, orders & payments', detail: 'Packages, quotations and M-Pesa/Daraja callbacks.' },
]

export const stageFor = (path: string): number | undefined =>
  ADMIN_NAV.flatMap((group) => group.items).find((item) => item.to === path)?.stage

export const labelFor = (path: string): string =>
  ADMIN_NAV.flatMap((group) => group.items).find((item) => item.to === path)?.label ?? 'Admin'
