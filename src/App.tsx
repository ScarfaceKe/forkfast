import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { useEffect } from 'react'
import { BrowserRouter, Route, Routes, useLocation } from 'react-router'

import { AdminApp } from './admin/AdminApp'
import { CartDrawer, Footer, Nav } from './components/Layout'
import { ToastProvider } from './components/Overlay'
import { StoreProvider } from './lib/store'
import { About } from './pages/About'
import { CustomerPortal } from './pages/CustomerPortal'
import { Checkout } from './pages/Checkout'
import { DishPage } from './pages/Dish'
import { Home } from './pages/Home'
import { MenuPage } from './pages/Menu'
import { NotFound } from './pages/NotFound'
import { OffersPage } from './pages/Offers'
import { OrderTracking, Orders } from './pages/Orders'
import { ReviewsPage } from './pages/Reviews'
import { Styleguide } from './pages/Styleguide'

function ScrollToTop() {
  const { pathname, hash } = useLocation()
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const w = window as unknown as { __navLoadingClear?: () => void }
      if (typeof w.__navLoadingClear === 'function') w.__navLoadingClear()
    }
    if (hash) {
      const el = document.getElementById(hash.slice(1))
      if (el) {
        window.setTimeout(() => el.scrollIntoView(), 60)
        return
      }
    }
    window.scrollTo({ top: 0 })
  }, [pathname, hash])
  return null
}

/** Demo pages are server-rendered by the Worker. Force a full page load if the SPA reaches this path. */
function DemoRedirect() {
  useEffect(() => {
    window.location.replace(window.location.pathname + window.location.search)
  }, [])
  return null
}

function Pages() {
  const location = useLocation()
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.main
        id="main"
        key={location.pathname}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        className="min-h-[70vh]"
      >
        <Routes location={location}>
          <Route index element={<Home />} />
          <Route path="menu" element={<MenuPage />} />
          <Route path="menu/:slug" element={<DishPage />} />
          <Route path="offers" element={<OffersPage />} />
          <Route path="checkout" element={<Checkout />} />
          <Route path="orders" element={<Orders />} />
          <Route path="orders/:reference" element={<OrderTracking />} />
          <Route path="reviews" element={<ReviewsPage />} />
          <Route path="about" element={<About />} />
          <Route path="customer" element={<CustomerPortal />} />
          <Route path="demo/*" element={<DemoRedirect />} />
          <Route path="styleguide" element={<Styleguide />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </motion.main>
    </AnimatePresence>
  )
}

/**
 * The admin dashboard is a separate shell: it never renders the storefront
 * navigation, cart or footer. The storefront routes below are unchanged, and
 * /admin is not part of the public storefront's route table.
 */
function Shell() {
  const { pathname } = useLocation()
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return <AdminApp />
  return (
    <>
      <ScrollToTop />
      <Nav />
      <Pages />
      <Footer />
      <CartDrawer />
    </>
  )
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <StoreProvider>
          <ToastProvider>
            <Shell />
          </ToastProvider>
        </StoreProvider>
      </BrowserRouter>
    </MotionConfig>
  )
}
