import { ArrowDown } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useState } from 'react'

import { ButtonLink } from '../components/Button'
import { AvatarStack, Reveal, SectionHeading } from '../components/Display'
import { HERO } from '../data'
import { DEMO_HERO_PHOTOS } from '../shared/demo'
import { cx, useDocumentTitle } from '../lib/hooks'
import { playNavigation, playWebsiteEnquiry } from '../lib/sound'

const ease = [0.22, 1, 0.36, 1] as const

export function Sparkle({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden>
      <path d="M20 2c2 9 6 13 16 15-10 2-14 6-16 16-2-10-6-14-16-16C14 15 18 11 20 2z" fill="var(--color-sun)" transform="rotate(12 20 20)" />
    </svg>
  )
}

/** Scalloped frame (two columns of three lobes) for the hero picture. */
export function BlobFrame({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cx('relative', className)} style={{ clipPath: 'url(#ff-blob)' }}>
      <svg width="0" height="0" className="absolute" aria-hidden>
        <clipPath id="ff-blob" clipPathUnits="objectBoundingBox">
          <circle cx=".27" cy=".19" r=".19" />
          <circle cx=".73" cy=".19" r=".19" />
          <circle cx=".25" cy=".5" r=".2" />
          <circle cx=".75" cy=".5" r=".2" />
          <circle cx=".27" cy=".81" r=".19" />
          <circle cx=".73" cy=".81" r=".19" />
          <rect x=".2" y=".08" width=".6" height=".84" rx=".12" />
        </clipPath>
      </svg>
      {children}
    </div>
  )
}

function Hero() {
  return (
    <section className="on-dark doodles relative overflow-hidden bg-forest text-white">
      <div className="container-page relative grid items-center gap-y-10 pt-8 pb-20 md:pt-14 lg:min-h-[760px] lg:grid-cols-[1.12fr_1fr_0.62fr] lg:gap-x-6 lg:pt-6 lg:pb-24">
        <div className="relative z-10">
          <motion.h1
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, ease }}
            className="text-[clamp(3.2rem,1.6rem+5.4vw,6rem)] leading-[1.02] font-bold tracking-[-0.03em]"
          >
            <span className="text-sun">{HERO.titleAccent}</span>{' '}
            {HERO.title}
          </motion.h1>
          <motion.p
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.12, ease }}
            className="mt-8 max-w-[470px] text-[16px] leading-[1.75] text-on-forest-muted"
          >
            {HERO.body}
          </motion.p>
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.22, ease }} className="mt-10 flex flex-wrap gap-3">
            <ButtonLink to="/#designs" size="lg" className="group">
              VIEW WEBSITE DEMOS
            </ButtonLink>
            <ButtonLink to="/#pricing" variant="outline-light" size="lg" className="group">
              VIEW PRICING
            </ButtonLink>
            <ButtonLink to="https://wa.me/254740413458" variant="outline-light" size="lg" className="group" onClick={() => playWebsiteEnquiry()}>
              {HERO.whatsappCta}
            </ButtonLink>
          </motion.div>
        </div>

        <div className="relative flex flex-col items-center lg:col-span-2">
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.3, duration: 0.6 }} className="flex flex-col items-center text-center">
            <AvatarStack count={4} />
            <p className="mt-3 text-[15px] text-on-forest-muted">{HERO.customers}</p>
          </motion.div>
        </div>

        <a
          href="#designs"
          aria-label="Scroll to offers"
          className="round absolute right-[clamp(16px,5vw,100px)] bottom-8 hidden size-12 items-center justify-center rounded-full border-[1.5px] border-white/70 text-white transition-colors hover:bg-white hover:text-forest md:flex"
        >
          <ArrowDown className="size-5 motion-safe:animate-bounce" aria-hidden />
        </a>
      </div>
    </section>
  )
}

function WhatWeBuild() {
  const items = [
    { title: 'Your own restaurant website', body: 'A personalised website for your business, with your restaurant name, logo, photographs, menu and contact details.' },
    { title: 'Online ordering system', body: 'Your customers can browse your menu, select products, customise their meals, add items to their cart and submit orders online.' },
    { title: 'Interactive food customisation', body: 'Customers can select toppings, ingredients, sauces, sides and extras according to the options you provide.' },
    { title: 'Online payments', body: 'Support the restaurant\'s own connected payment account, including supported M-Pesa payment options.' },
    { title: 'Restaurant management dashboard', body: 'Manage products, prices, photographs, availability, orders and restaurant settings.' },
    { title: 'Delivery and collection', body: 'Allow customers to choose available delivery or collection options.' },
    { title: 'Website editing', body: 'You can manage your own menu, products, prices and available website settings.' },
  ]
  return (
    <section className="container-page pt-24 md:pt-28" aria-labelledby="build">
      <SectionHeading align="center" title={<span id="build">WHAT WE BUILD FOR YOUR RESTAURANT</span>} />
      <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((it, i) => (
          <Reveal key={it.title} delay={(i % 3) * 0.06} className="rounded-[var(--radius-md)] bg-card p-6 shadow-[var(--shadow-card)]">
            <h3 className="text-[19px] font-semibold">{it.title}</h3>
            <p className="mt-3 text-[15px] leading-relaxed text-muted">{it.body}</p>
          </Reveal>
        ))}
      </div>
    </section>
  )
}

function ExploreDesigns() {
  const [loadingKey, setLoadingKey] = useState<string | null>(null)
  const designs = [
    { key: 'burger', name: 'Burger restaurant website', category: 'Burgers', description: 'A bold burger shop website with online ordering and meal customisation.' },
    { key: 'pizza', name: 'Pizza restaurant website', category: 'Pizza', description: 'A pizza website with sizes, toppings and collection or delivery.' },
    { key: 'shawarma', name: 'Shawarma and wraps website', category: 'Shawarma and wraps', description: 'A shawarma and wraps website with quick online ordering.' },
    { key: 'chicken', name: 'Chicken and fast food website', category: 'Chicken', description: 'A chicken and fast food website with combos and sides.' },
    { key: 'fish', name: 'Fish and samaki website', category: 'Fish and Samaki', description: 'A fish and samaki website with grilled and fried options.' },
    { key: 'nyama-choma', name: 'Nyama choma and BBQ website', category: 'Nyama Choma and BBQ', description: 'A nyama choma and BBQ website with grilled meat menus.' },
    { key: 'restaurant', name: 'Restaurant and takeaway website', category: 'Restaurants and takeaways', description: 'A general restaurant and takeaway website for everyday dining.' },
    { key: 'bakery', name: 'Bakery website', category: 'Bakeries', description: 'A bakery website with bread, pastries and cake displays.' },
    { key: 'cake-studio', name: 'Cake studio website', category: 'Cake studios', description: 'A cake studio website with custom cake requests.' },
    { key: 'pastry', name: 'Desserts website', category: 'Desserts', description: 'A desserts website for pastries, cupcakes and doughnuts.' },
    { key: 'cafe', name: 'Cafe website', category: 'Cafés', description: 'A cafe website for coffee, tea and light bites.' },
  ]
  return (
    <section className="container-page pt-24 md:pt-28" aria-labelledby="designs">
      <SectionHeading align="center" title={<span id="designs">EXPLORE OUR RESTAURANT WEBSITE DESIGNS</span>} body="Looking for a professional website for your restaurant? Explore our website demonstrations below and discover how your business could look online." />
      <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {designs.map((d, i) => (
          <Reveal key={d.key} delay={(i % 3) * 0.06} className="overflow-hidden rounded-[var(--radius-md)] bg-card shadow-[var(--shadow-card)]">
            <img src={DEMO_HERO_PHOTOS[d.key as keyof typeof DEMO_HERO_PHOTOS]} alt={`${d.name} demo preview`} className="aspect-[16/10] w-full object-cover" />
            <div className="p-6">
              <h3 className="text-[19px] font-semibold">{d.name}</h3>
              <p className="mt-1 text-[13px] font-medium text-leaf">{d.category}</p>
              <p className="mt-2 text-[14px] text-muted">{d.description}</p>
              <div className="mt-4">
                <ButtonLink to={`/demo/category/${d.key}`} reloadDocument variant="sun" size="sm" loading={loadingKey === d.key} onClick={() => { setLoadingKey(d.key); playNavigation() }}>View Demo</ButtonLink>
              </div>
            </div>
          </Reveal>
        ))}
      </div>
    </section>
  )
}

function useBusinessWhatsapp() {
  const [number, setNumber] = useState<string | null>(null)
  useEffect(() => {
    fetch('/api/public/business-contact')
      .then((r) => r.json())
      .then((d: any) => setNumber(d?.data?.whatsapp ?? null))
      .catch(() => setNumber(null))
  }, [])
  return number
}

function waLink(number: string | null, message: string) {
  if (!number) return '#'
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`
}

function WhatsAppEnquiry() {
  const number = useBusinessWhatsapp()
  const message = 'Hello My Restaurant! I have viewed your website demonstrations and I am interested in getting a professional website with an online ordering system for my business. Please tell me how we can get started.'
  return (
    <section className="container-page pt-24 md:pt-28" aria-labelledby="enquiry">
      <div className="rounded-[var(--radius-xl)] bg-forest p-8 text-white md:p-12">
        <h2 id="enquiry" className="text-[clamp(1.9rem,1.2rem+1.8vw,2.6rem)] font-semibold">LIKE WHAT YOU SEE? LET'S BUILD ONE FOR YOUR BUSINESS!</h2>
        <p className="mt-4 max-w-[640px] text-[16px] leading-relaxed text-on-forest-muted">Whether you own a restaurant, burger shop, pizza business, café, bakery or any other food business, My Restaurant can build a professional website with an online ordering system tailored to your business.</p>
        <div className="mt-6">
          <a href={waLink(number, message)} target="_blank" rel="noreferrer" onClick={() => playWebsiteEnquiry()} className="inline-flex min-h-12 items-center justify-center rounded-full bg-sun px-6 py-3 font-semibold text-ink">GET MY RESTAURANT WEBSITE</a>
        </div>
      </div>
    </section>
  )
}

function Pricing() {
  const number = useBusinessWhatsapp()
  const monthlyMsg = 'Hello My Restaurant. I am interested in the monthly website package costing KSh 5,000 setup plus KSh 5,000 monthly. Please help me get started.'
  const lifetimeMsg = 'Hello My Restaurant. I am interested in the lifetime website package costing KSh 30,000 one-time. Please help me get started.'
  return (
    <section className="container-page pt-24 md:pt-28" aria-labelledby="pricing">
      <SectionHeading align="center" title={<span id="pricing">Pricing</span>} body="Transparent pricing. No hidden fees." />
      <div className="mt-10 grid gap-6 md:grid-cols-2">
        <div className="rounded-[var(--radius-md)] bg-card p-8 shadow-[var(--shadow-card)]">
          <h3 className="text-[22px] font-semibold">Monthly website package</h3>
          <ul className="mt-4 space-y-1 text-[15px] text-muted">
            <li>Website setup fee: KSh 5,000</li>
            <li>Monthly subscription: KSh 5,000</li>
            <li>Initial payment: KSh 10,000</li>
            <li>Subsequent monthly payments: KSh 5,000</li>
          </ul>
          <p className="mt-4 text-[14px] text-muted">The initial payment covers the KSh 5,000 setup fee and the first KSh 5,000 monthly subscription.</p>
          <ul className="mt-4 space-y-1 text-[14px] text-muted">
            <li>Professional restaurant website</li>
            <li>Online ordering system</li>
            <li>Menu and product display</li>
            <li>Mobile-responsive design</li>
            <li>Basic technical support and maintenance while the subscription is active</li>
          </ul>
          <div className="mt-6">
            <a href={waLink(number, monthlyMsg)} target="_blank" rel="noreferrer" onClick={() => playWebsiteEnquiry()} className="inline-flex min-h-12 items-center justify-center rounded-full bg-sun px-6 py-3 font-semibold text-ink">GET STARTED</a>
          </div>
        </div>
        <div className="rounded-[var(--radius-md)] bg-card p-8 shadow-[var(--shadow-card)]">
          <h3 className="text-[22px] font-semibold">Lifetime website package</h3>
          <ul className="mt-4 space-y-1 text-[15px] text-muted">
            <li>One-time payment: KSh 30,000</li>
            <li>No recurring My Restaurant monthly subscription</li>
          </ul>
          <ul className="mt-4 space-y-1 text-[14px] text-muted">
            <li>Professional restaurant website</li>
            <li>Online ordering system</li>
            <li>Menu and product display</li>
            <li>Mobile-responsive design</li>
            <li>Access to self-service menu and content updates</li>
          </ul>
          <p className="mt-4 text-[14px] text-muted">Lifetime means no recurring My Restaurant subscription. It does not mean free lifetime hosting, domain renewals or third-party services. Staff-assisted maintenance requests cost KSh 500 per approved request. Major redesigns, new features and custom integrations are separately quoted. Any third-party or domain-related costs are disclosed transparently.</p>
          <div className="mt-6">
            <a href={waLink(number, lifetimeMsg)} target="_blank" rel="noreferrer" onClick={() => playWebsiteEnquiry()} className="inline-flex min-h-12 items-center justify-center rounded-full bg-sun px-6 py-3 font-semibold text-ink">GET STARTED</a>
          </div>
        </div>
      </div>
    </section>
  )
}

function HowItWorks() {
  const steps = [
    { n: '1', title: 'Explore our designs', body: 'Browse the restaurant website demonstrations and find a style you like.' },
    { n: '2', title: 'Choose a package', body: 'Pick the monthly or lifetime package that suits your business.' },
    { n: '3', title: 'Contact us on WhatsApp', body: 'Send a message with your requirements and preferred package.' },
    { n: '4', title: 'We build your website', body: 'We create and launch your professional restaurant website with online ordering.' },
  ]
  return (
    <section className="container-page pt-24 md:pt-28" aria-labelledby="how">
      <SectionHeading align="center" title={<span id="how">HOW IT WORKS</span>} />
      <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {steps.map((s, i) => (
          <Reveal key={s.n} delay={(i % 4) * 0.06} className="rounded-[var(--radius-md)] bg-card p-6 shadow-[var(--shadow-card)]">
            <div className="text-[32px] font-bold text-leaf">{s.n}</div>
            <h3 className="mt-2 text-[19px] font-semibold">{s.title}</h3>
            <p className="mt-2 text-[14px] text-muted">{s.body}</p>
          </Reveal>
        ))}
      </div>
    </section>
  )
}

export function Home() {
  useDocumentTitle('')
  return (
    <>
      <Hero />
      <WhatWeBuild />
      <ExploreDesigns />
      <HowItWorks />
      <Pricing />
      <section className="container-page pt-24 md:pt-28" aria-labelledby="resources">
        <h2 id="resources" className="text-[clamp(1.9rem,1.2rem+1.8vw,2.4rem)] leading-[1.1] font-semibold">Learn more</h2>
        <p className="mt-3 max-w-[560px] text-[16px] leading-relaxed text-muted">Read about restaurant websites, online ordering, and pricing in Kenya.</p>
        <ul className="mt-6 flex flex-col gap-2">
          <li><a href="/restaurant-website-kenya/" className="text-forest underline hover:no-underline">Restaurant website in Kenya</a></li>
          <li><a href="/restaurant-website-cost-kenya/" className="text-forest underline hover:no-underline">Restaurant website cost in Kenya</a></li>
          <li><a href="/online-ordering-system-kenya/" className="text-forest underline hover:no-underline">Online ordering system for restaurants in Kenya</a></li>
          <li><a href="/blog/" className="text-forest underline hover:no-underline">Blog and guides</a></li>
        </ul>
      </section>
      <WhatsAppEnquiry />
    </>
  )
}

