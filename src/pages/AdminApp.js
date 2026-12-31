import '../styles/admin.css';
import React, { lazy, Suspense, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  LayoutDashboard, Package, ShoppingCart, Tag, Gift, BarChart2,
  LogOut, Plus, Search, Edit, Trash2, Eye, Download, TrendingUp,
  AlertCircle, CheckCircle, Clock, Truck, XCircle, Bell, Users,
  Upload, Filter, RefreshCw, ChevronLeft, ChevronRight,
  ArrowUpRight, ArrowDownRight, Package2, Menu, X, MessageSquare,
  Flame, Phone, Smartphone, ClipboardList, Link2, CalendarDays, Hash,
  Palette, Volume2, VolumeX, Gamepad2,
} from 'lucide-react';
import { useStore } from '../store';
import { useAuth } from '../lib/auth';
import { paginate, sanitizeInput, validateProductForm, setPageMeta } from '../lib/security';
import { getColorSwatch } from '../lib/productColors.mjs';
import { EGYPT_GOVERNORATES } from '../lib/egyptCities';
import { effectivePrice, hasInvalidVariantConfig, orphanedVariantStock, declaredVariantStockTotal, uniqueDeclaredOptions, isSellableVariant } from '../lib/pricing';
import { orderBundleSummary } from '../lib/bundles';
import { sanitizeSizeRanges, sizeRangeProblems } from '../lib/fit';
import {
  computeSalesOverview,
  RANGE_OPTIONS,
  fmtEGP,
  classifyInventory,
  computeAnalyticsReport,
} from '../lib/analytics';
import AdminLogin from '../components/admin/AdminLogin';
import DateField from '../components/admin/DateField';
import ImageUploader, { storagePathFromUrl } from '../components/admin/ImageUploader';
import UsersPanel from '../components/admin/UsersPanel';
import PhotoLightbox from '../components/ui/PhotoLightbox';
import { api, deleteStorageFile } from '../lib/api';
import { formatDateLabel, inclusiveDays } from '../lib/calendar';
import { useAdminDialog } from '../components/admin/useAdminDialog';
import { cairoTodayKey, daysUntilCairoDate } from '../components/admin/cairoDate';
import { copyText } from '../components/admin/clipboard';
import { toCSV } from '../components/admin/csvExport';
import {
  getOrderSoundEnabled, setOrderSoundEnabled, playOrderChime, closeOrderChime,
} from '../components/admin/orderSound';
import { toast } from '../components/ui/BackToTop';
import StarRating from '../components/shop/StarRating';

// Charts and CSV parsing are only needed on two admin screens: keep them out of
// the initial bundle and out of Orders/Products/Discounts navigation.
const AdminCharts = lazy(() => import('../components/admin/AdminCharts'));
const CSVImport = lazy(() => import('../components/admin/CSVImport'));

const STATUS_COLORS = { Pending:'#f39c12', Confirmed:'#3498db', Processing:'#9b59b6', Shipped:'#c9a84c', Delivered:'#27ae60', Cancelled:'#e74c3c' };
const STATUS_FLOW = ['Pending','Confirmed','Processing','Shipped','Delivered'];
// Statuses that settle stock/coupon usage and must never apply on a stray click.
const FINAL_ORDER_STATUSES = ['Delivered', 'Cancelled'];
// Data KPIs use the brand palette; the coloured STATUS_COLORS above remain for
// order-status semantics only (and match the customer tracking timeline).
const KPI_TONES = { gold: 'var(--gold)', text: 'var(--text)', soft: 'var(--text2)', muted: 'var(--text3)' };
const KPI_TONE_BACKGROUNDS = {
  [KPI_TONES.gold]: 'rgba(201,168,76,0.1)',
  [KPI_TONES.text]: 'var(--bg4)',
  [KPI_TONES.soft]: 'var(--bg4)',
  [KPI_TONES.muted]: 'var(--bg4)',
};

function cleanupPathSummary(paths) {
  const unique = [...new Set(paths.filter(Boolean))];
  const shown = unique.slice(0, 3).join(', ');
  return unique.length > 3 ? `${shown} and ${unique.length - 3} more files` : shown;
}

// Build a customer tracking link on whatever host is actually serving the app,
// instead of a hard-coded deployment domain.
// SEC-16: a tracking link can only be produced by the server, because it needs
// the HMAC token (SESSION_SECRET). The admin order API returns `tracking_url`
// with every order, so there is no client-side fallback any more.

function StatusBadge({ status, small }) {
  const key = String(status || '').toLowerCase();
  const known = STATUS_COLORS[status];
  return (
    <span
      className={`status-pill ${known ? `status-${key}` : ''}`}
      style={small ? { fontSize: 9, padding: '2px 8px', letterSpacing: 0 } : undefined}
    >
      {status === 'Delivered' ? '✓ Delivered' : (status || 'Pending')}
    </span>
  );
}

function Card({ title, titleEn, actions, children, style }) {
  return (
    <div style={{ background:'var(--surface)', border:'1px solid var(--border)', borderRadius:10, padding:'16px', minWidth:0, ...style }}>
      {(title || actions) && (
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:14, gap:8, flexWrap:'wrap' }}>
          <div>
            {title && <h3 style={{ fontSize:13, fontWeight:600, color:'var(--text)' }}>{title}</h3>}
            {titleEn && <p style={{ fontSize:10, color:'var(--text3)', marginTop:1 }}>{titleEn}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </div>
  );
}

function DashEmpty({ icon:Icon, title, hint, action }) {
  return (
    <div style={{ textAlign:'center', padding:'30px 16px' }}>
      <div style={{ width:44, height:44, borderRadius:10, background:'var(--bg3)', border:'1px solid var(--border)', display:'flex', alignItems:'center', justifyContent:'center', margin:'0 auto 10px' }}>
        <Icon size={18} color="var(--text3)" />
      </div>
      <p style={{ fontSize:13, fontWeight:600, color:'var(--text2)' }}>{title}</p>
      {hint && <p style={{ fontSize:11, color:'var(--text3)', marginTop:4 }}>{hint}</p>}
      {action}
    </div>
  );
}

function KpiDelta({ pct }) {
  if (pct === null || pct === undefined) return null;
  const up = pct >= 0;
  return (
    <span style={{ display:'inline-flex', alignItems:'center', gap:3, fontSize:10, fontWeight:600, padding:'2px 7px', borderRadius:10, background: up ? 'rgba(201,168,76,0.12)' : 'rgba(145,138,125,0.12)', color: up ? 'var(--gold)' : 'var(--text3)' }}>
      {up ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
      {Math.abs(pct)}%
    </span>
  );
}
const SIDEBAR = [
  { id:'dashboard', label:'Dashboard', icon:LayoutDashboard, perm:'dashboard.read' },
  { id:'orders', label:'Orders', icon:ShoppingCart, perm:'orders.read', badge:'pending' },
  { id:'products', label:'Products', icon:Package, perm:'products.read' },
  { id:'discounts', label:'Discounts', icon:Tag, perm:'discounts.read' },
  { id:'bundles', label:'Bundles', icon:Gift, perm:'discounts.read' },
  { id:'game', label:'Game Discounts', icon:Gamepad2, perm:'discounts.read' },
  { id:'reviews', label:'Reviews', icon:MessageSquare, perm:'reviews.read', badge:'reviews' },
  { id:'analytics', label:'Analytics', icon:BarChart2, perm:'analytics.read' },
  { id:'users', label:'Users', icon:Users, perm:'users.read' },
];

// Defined at module scope so the 10-second summary refresh does not recreate
// (and remount) either sidebar on every store update — a remount loses focus in
// the mobile drawer and replays the entrance animation for no reason.
function SidebarContent({
  isMobile = false, collapsed, session, pages, activePage, pendingCount, pendingReviews,
  onNavigate, onToggleCollapse, onCloseMobile, onViewStore, onLogout,
}) {
  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', overflow:'hidden' }}>
      <div style={{ padding:'20px 14px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', justifyContent:'space-between', gap:10 }}>
        <div style={{ display:'flex', alignItems:'center', gap:10, cursor: isMobile ? 'default' : 'pointer' }} onClick={() => !isMobile && onToggleCollapse()}>
          <div style={{ width:36, height:36, background:'linear-gradient(135deg, var(--gold-dark), var(--gold))', borderRadius:8, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
            <span style={{ fontFamily:'var(--font-display)', fontSize:16, fontWeight:700, color:'var(--bg)' }}>Z</span>
          </div>
          {(!collapsed || isMobile) && <div>
            <span style={{ fontFamily:'var(--font-display)', fontSize:17, fontWeight:600, letterSpacing:3 }} className="lit-wordmark">ZASHM</span>
            <p style={{ fontSize:9, color:'var(--text3)', letterSpacing:1, textTransform:'uppercase' }}>Admin Console</p>
          </div>}
        </div>
        {isMobile && (
          <button type="button" onClick={onCloseMobile} aria-label="Close navigation menu" title="Close navigation menu"
            style={{ background:'none', border:'none', color:'var(--text2)', cursor:'pointer' }}>
            <X size={20} />
          </button>
        )}
      </div>

      {(!collapsed || isMobile) && (
        <div style={{ padding:'12px 14px', borderBottom:'1px solid var(--border)', background:'rgba(201,168,76,0.04)' }}>
          <div style={{ display:'flex', gap:8, alignItems:'center' }}>
            <div style={{ width:28, height:28, borderRadius:'50%', background:'linear-gradient(135deg, var(--gold-dark), var(--gold))', display:'flex', alignItems:'center', justifyContent:'center', fontSize:12, fontWeight:700, color:'var(--bg)', flexShrink:0 }}>
              {session.name?.[0] || 'A'}
            </div>
            <div style={{ minWidth:0 }}>
              <p style={{ fontSize:12, fontWeight:500, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{session.name}</p>
              <p style={{ fontSize:10, color:'var(--gold)', textTransform:'capitalize' }}>{session.role}</p>
            </div>
          </div>
        </div>
      )}

      <nav style={{ flex:1, padding:'10px 8px', overflowY:'auto' }} aria-label="Admin sections">
        {pages.map(({ id, label, icon:Icon, badge }) => {
          const active = activePage === id;
          const badgeCount = badge === 'pending' ? pendingCount : badge === 'reviews' ? pendingReviews : 0;
          const showText = !collapsed || isMobile;
          return (
            <motion.button key={id} type="button" onClick={() => { onNavigate(id); if (isMobile) onCloseMobile(); }}
              aria-label={label} title={label} aria-current={active ? 'page' : undefined}
              style={{ width:'100%', display:'flex', alignItems:'center', gap:10, padding: (!showText) ? '10px 14px' : '10px 12px', borderRadius:6, marginBottom:2, background: active ? 'rgba(201,168,76,0.12)' : 'transparent', color: active ? 'var(--gold)' : 'var(--text2)', border: `1px solid ${active ? 'rgba(201,168,76,0.2)' : 'transparent'}`, cursor:'pointer', transition:'all 0.15s', justifyContent: (!showText) ? 'center' : 'flex-start', position:'relative' }}
              whileHover={{ color:'var(--gold)', background:'rgba(201,168,76,0.07)' }}>
              <Icon size={17} style={{ flexShrink:0 }} />
              {showText && <span style={{ fontSize:13, fontWeight:500, whiteSpace:'nowrap' }}>{label}</span>}
              {showText && badgeCount > 0 && <span style={{ marginLeft:'auto', background:'var(--gold)', color:'var(--bg)', borderRadius:10, padding:'1px 7px', fontSize:10, fontWeight:700 }}>{badgeCount}</span>}
              {!showText && badgeCount > 0 && <span style={{ position:'absolute', top:6, right:6, width:8, height:8, background:'var(--gold)', borderRadius:'50%' }} />}
            </motion.button>
          );
        })}
      </nav>

      <div style={{ padding:'10px 8px', borderTop:'1px solid var(--border)' }}>
        <button type="button" onClick={() => { onViewStore(); if (isMobile) onCloseMobile(); }} aria-label="View store" title="View store" style={{ width:'100%', display:'flex', alignItems:'center', gap:10, padding: (!collapsed || isMobile) ? '10px 12px' : '10px 14px', borderRadius:6, color:'var(--text3)', background:'none', border:'none', cursor:'pointer', justifyContent: (!collapsed || isMobile) ? 'flex-start' : 'center' }}>
          <Package2 aria-hidden="true" size={17} />
          {(!collapsed || isMobile) && <span style={{ fontSize:13 }}>View Store</span>}
        </button>
        <button type="button" onClick={onLogout} aria-label="Sign out" title="Sign out" style={{ width:'100%', display:'flex', alignItems:'center', gap:10, padding: (!collapsed || isMobile) ? '10px 12px' : '10px 14px', borderRadius:6, color:'var(--text3)', background:'none', border:'none', cursor:'pointer', justifyContent: (!collapsed || isMobile) ? 'flex-start' : 'center' }}>
          <LogOut aria-hidden="true" size={17} />
          {(!collapsed || isMobile) && <span style={{ fontSize:13 }}>Sign Out</span>}
        </button>
      </div>
    </div>
  );
}

export default function AdminApp() {
  const { session, logout, canAccess, loading: authLoading } = useAuth();
  const {
    adminPage, setAdminPage, setPage, orders, unreadOrderCount, markNotificationsRead, getNotifications,
    newOrderNotification, refreshDiscounts, refreshAdminBundles,
    adminProducts, adminProductsLoadStatus, adminProductsError, refreshAdminProducts,
    discountsLoadStatus, discountsError,
    orderSummary, ordersLiveStatus, refreshOrderSummary,
  } = useStore();
  const [collapsed, setCollapsed] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuTriggerRef = useRef(null);
  const mobileMenuDialog = useAdminDialog({
    open: mobileMenuOpen,
    onClose: () => setMobileMenuOpen(false),
    openerRef: mobileMenuTriggerRef,
  });
  const [orderToOpen, setOrderToOpen] = useState(null);
  const [productFormOpen, setProductFormOpen] = useState(false);
  // Reviews waiting for moderation. The number comes straight from the database
  // (`product_reviews.status = 'pending'`), so a brand-new review raises it and
  // approving/rejecting lowers it. It is the owner's "something new arrived"
  // signal in the sidebar and the top bar.
  const [pendingReviews, setPendingReviews] = useState(0);
  const canReadReviews = Boolean(session && canAccess('reviews'));
  const navigateAdminPage = useCallback((page) => {
    if (page !== 'products') setProductFormOpen(false);
    setAdminPage(page);
  }, [setAdminPage]);
  const openNewProduct = useCallback(() => {
    setProductFormOpen(true);
    navigateAdminPage('products');
  }, [navigateAdminPage]);

  useEffect(() => { setPageMeta({ title: 'Admin Panel', description: 'ZASHM Admin Dashboard', robots: 'noindex, nofollow' }); }, []);

  // Reset to the dashboard whenever the signed-in identity changes, so a page
  // left open by a previous (more privileged) session is never shown.
  useEffect(() => { navigateAdminPage('dashboard'); }, [session?.userId, navigateAdminPage]);

  // Guard: never render a page the current role cannot access. Falls back to the
  // first page the role CAN see (so roles without dashboard.read still land
  // somewhere valid).
  useEffect(() => {
    if (!session) return;
    if (!canAccess(adminPage)) {
      const fallback = SIDEBAR.find((s) => canAccess(s.id));
      navigateAdminPage(fallback ? fallback.id : 'dashboard');
    }
  }, [session, adminPage, canAccess, navigateAdminPage]);

  // Audio is opt-out: one AudioContext is reused for all notifications and a
  // muted admin never creates one at all.
  const [soundEnabled, setSoundEnabled] = useState(() => getOrderSoundEnabled());
  useEffect(() => {
    if (!newOrderNotification || !soundEnabled) return;
    playOrderChime();
  }, [newOrderNotification, soundEnabled]);
  useEffect(() => () => closeOrderChime(), []);

  // Keep the lightweight summary + coupons fresh without a manual refresh. When
  // the summary sees a new order it merges a full snapshot into the store so the
  // Orders panel, dropdown and KPIs stay authoritative; the Refresh button
  // remains available for an explicit reload.
  useEffect(() => {
    if (!session) {
      useStore.setState({ discounts: [], bundles: [], adminBundles: [] });
      return undefined;
    }
    refreshDiscounts();
    refreshOrderSummary(false);
    const canReadBundles = canAccess('bundles');
    if (canReadBundles) refreshAdminBundles();
    const summaryId = setInterval(() => { refreshOrderSummary(true); }, 10000);
    const discountsId = setInterval(() => { refreshDiscounts(); }, 60000);
    const bundlesId = canReadBundles
      ? setInterval(() => { refreshAdminBundles(); }, 60000)
      : null;
    return () => {
      clearInterval(summaryId);
      clearInterval(discountsId);
      if (bundlesId) clearInterval(bundlesId);
    };
  }, [session, canAccess, refreshDiscounts, refreshAdminBundles, refreshOrderSummary]);

  // Pending reviews badge: refreshed on entry, after moderation (adminPage
  // change) and every minute, so the count is current without a manual reload.
  useEffect(() => {
    if (!canReadReviews) { setPendingReviews(0); return undefined; }
    let cancelled = false;
    const loadPendingReviews = async () => {
      try {
        const payload = await api.get('/admin/reviews?status=pending&limit=1');
        if (!cancelled) setPendingReviews(Number(payload && payload.counts && payload.counts.pending) || 0);
      } catch (err) {
        // The badge is best-effort; the Reviews page reports its own errors.
      }
    };
    loadPendingReviews();
    const timer = setInterval(loadPendingReviews, 60000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [canReadReviews, adminPage]);

  if (authLoading) return (
    <div style={{ height:'100vh', display:'flex', alignItems:'center', justifyContent:'center', background:'linear-gradient(172deg, #120f0b 0%, #0a0908 46%, #07070a 100%)' }}>
      <motion.div animate={{ rotate:360 }} transition={{ duration:1, repeat:Infinity, ease:'linear' }}
        style={{ width:32, height:32, border:'2px solid rgba(201,168,76,0.24)', borderTopColor:'var(--gold)', borderRadius:'50%' }} />
    </div>
  );

  if (!session) return (
    <AdminLogin
      onSuccess={() => {}}
    />
  );

  const accessiblePages = SIDEBAR.filter(s => canAccess(s.id));
  // Prefer the freshly polled summary count; fall back to the full snapshot
  // when the compact poll is degraded or has not returned yet.
  const pendingCount = orderSummary && ordersLiveStatus === 'ok'
    ? (Number(orderSummary.byStatus?.Pending) || 0)
    : orders.filter(o => o.status === 'Pending').length;
  const notifications = getNotifications().slice(0, 8);

  const sidebarProps = {
    collapsed, session,
    pages: accessiblePages,
    activePage: adminPage,
    pendingCount, pendingReviews,
    onNavigate: navigateAdminPage,
    onToggleCollapse: () => setCollapsed((value) => !value),
    onCloseMobile: () => setMobileMenuOpen(false),
    onViewStore: () => setPage('home'),
    onLogout: logout,
  };

  return (
    <div className="admin-container" style={{ display:'flex', minHeight:0, flexDirection: 'row' }}>
      <motion.aside
        animate={{ width: collapsed ? 64 : 230 }}
        className="hidden-mobile"
        style={{ background:'linear-gradient(180deg, #14110d 0%, #0e0c09 58%, #0a0908 100%)', borderRight:'1px solid rgba(201,168,76,0.14)', display:'flex', flexDirection:'column', position:'sticky', top:0, height:'100vh', overflow:'hidden', flexShrink:0 }}
      >
        <SidebarContent isMobile={false} {...sidebarProps} />
      </motion.aside>

      <AnimatePresence>
        {mobileMenuOpen && (
          <>
            <motion.div
              initial={{ opacity:0 }} animate={{ opacity:1 }} exit={{ opacity:0 }} onClick={() => setMobileMenuOpen(false)}
              style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.6)', zIndex:2999, backdropFilter:'blur(4px)' }}
            />
            <motion.div {...mobileMenuDialog.dialogProps} aria-label="Navigation menu"
              initial={{ x: '-100%' }} animate={{ x: 0 }} exit={{ x: '-100%' }}
              transition={{ type:'spring', damping:25, stiffness:200 }}
              style={{ position:'fixed', left:0, top:0, bottom:0, width:260, background:'linear-gradient(180deg, #14110d 0%, #0e0c09 58%, #0a0908 100%)', zIndex:3000, borderRight:'1px solid rgba(201,168,76,0.16)', boxShadow:'14px 0 40px rgba(0,0,0,0.55)' }}
            >
              <SidebarContent isMobile={true} {...sidebarProps} />
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <main className="admin-main" style={{ flex:1, overflow:'hidden', minWidth:0, minHeight:0, display:'flex', flexDirection:'column' }}>
        <div className="admin-topbar" style={{ position:'sticky', top:0, zIndex:100, background:'rgba(18,15,11,0.88)', backdropFilter:'blur(18px) saturate(140%)', WebkitBackdropFilter:'blur(18px) saturate(140%)', borderBottom:'1px solid rgba(201,168,76,0.16)', boxShadow:'0 10px 28px rgba(0,0,0,0.35)', padding:'14px 16px', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
          <div style={{ display:'flex', alignItems:'center', gap:12 }}>
            <button
              type="button" className="show-mobile-flex" ref={mobileMenuTriggerRef} onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu" title="Open navigation menu"
              style={{ background:'var(--bg3)', border:'1px solid var(--border)', color:'var(--text2)', width:36, height:36, borderRadius:8, alignItems:'center', justifyContent:'center', cursor:'pointer' }}
            >
              <Menu size={18} />
            </button>
            <h1 style={{ fontFamily:'var(--font-display)', fontSize:20, fontWeight:500, textTransform:'capitalize' }}>{adminPage}</h1>
          </div>

          <div style={{ display:'flex', gap:10, alignItems:'center' }}>
            <button type="button" onClick={() => { setSoundEnabled((value) => { setOrderSoundEnabled(!value); return !value; }); }}
              aria-label="New order sound" title={soundEnabled ? 'Mute new order sound' : 'Unmute new order sound'}
              aria-pressed={soundEnabled}
              style={{ width:34, height:34, borderRadius:8, background:'var(--bg3)', border:'1px solid var(--border)', color: soundEnabled ? 'var(--gold)' : 'var(--text3)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}>
              {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
            </button>
            {ordersLiveStatus === 'degraded' && (
              <span className="zshm-degraded-indicator" role="status" aria-label="Live summary delayed" title="The live order summary is temporarily unavailable. Refresh the page to retry." style={{ display:'inline-flex', alignItems:'center', gap:5, color:'var(--text2)', fontSize:11, padding:'4px 8px', border:'1px solid var(--border)', borderRadius:6, whiteSpace:'nowrap' }}>
                <AlertCircle aria-hidden="true" size={12} /> <span>Live summary delayed</span>
              </span>
            )}
            <AnimatePresence>
              {newOrderNotification && (
                <motion.button type="button" initial={{ opacity:0, scale:0.8, x:20 }} animate={{ opacity:1, scale:1, x:0 }} exit={{ opacity:0, scale:0.8, x:20 }}
                  aria-label={`View new order ${newOrderNotification.order?.id || ''}`}
                  style={{ background:'rgba(201,168,76,0.1)', border:'1px solid var(--border-gold)', borderRadius:6, padding:'6px 12px', display:'flex', alignItems:'center', gap:8, cursor:'pointer', color:'var(--gold)' }}
                  onClick={() => { navigateAdminPage('orders'); }}>
                  <motion.div animate={{ scale:[1,1.3,1] }} transition={{ repeat:2, duration:0.3 }} style={{ width:8, height:8, borderRadius:'50%', background:'var(--gold)' }} />
                  <span style={{ color:'var(--gold)', fontSize:12, fontWeight:600 }} className="hidden-mobile">New order: {newOrderNotification.order?.id}</span>
                </motion.button>
              )}
            </AnimatePresence>

            {pendingReviews > 0 && (
              <button
                type="button"
                onClick={() => navigateAdminPage('reviews')}
                title={`${pendingReviews} new review${pendingReviews === 1 ? '' : 's'} waiting for approval`}
                aria-label={`${pendingReviews} new review${pendingReviews === 1 ? '' : 's'} waiting for approval`}
                style={{ background:'rgba(201,168,76,0.1)', border:'1px solid var(--border-gold)', borderRadius:6, padding:'6px 10px', display:'flex', alignItems:'center', gap:6, cursor:'pointer', color:'var(--gold)' }}
              >
                <MessageSquare size={14} />
                <span style={{ fontSize:12, fontWeight:700 }}>{pendingReviews}</span>
              </button>
            )}

            <div style={{ position:'relative' }}>
              <motion.button type="button" onClick={() => { setNotifOpen(!notifOpen); markNotificationsRead(); }}
                aria-label={`Notifications${unreadOrderCount ? `, ${unreadOrderCount} unread` : ''}`} title="Notifications"
                aria-expanded={notifOpen}
                style={{ width:38, height:38, borderRadius:8, background:'var(--bg3)', border:'1px solid var(--border)', color:'var(--text2)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', position:'relative' }}
                whileHover={{ color:'var(--gold)' }}>
                <Bell size={16} />
                {unreadOrderCount > 0 && (
                  <motion.span initial={{ scale:0 }} animate={{ scale:1 }}
                    style={{ position:'absolute', top:-4, right:-4, width:18, height:18, borderRadius:'50%', background:'var(--gold)', color:'var(--bg)', fontSize:9, fontWeight:700, display:'flex', alignItems:'center', justifyContent:'center' }}>
                    {unreadOrderCount > 9 ? '9+' : unreadOrderCount}
                  </motion.span>
                )}
              </motion.button>
              <AnimatePresence>
                {notifOpen && (
                  <>
                    <div onClick={() => setNotifOpen(false)} style={{ position:'fixed', inset:0, zIndex:200 }} />
                    <motion.div initial={{ opacity:0, y:-10, scale:0.95 }} animate={{ opacity:1, y:0, scale:1 }} exit={{ opacity:0, y:-10, scale:0.95 }}
                      style={{ position:'absolute', top:'100%', right:0, marginTop:8, width:290, background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:8, boxShadow:'0 12px 40px rgba(0,0,0,0.5)', zIndex:300, overflow:'hidden' }}>
                      <div style={{ padding:'12px 16px', borderBottom:'1px solid var(--border)', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                        <span style={{ fontSize:13, fontWeight:600 }}>Notifications</span>
                        <span style={{ fontSize:11, color:'var(--text3)' }}>{notifications.length} recent</span>
                      </div>
                      <div style={{ maxHeight:320, overflowY:'auto' }}>
                        {notifications.length === 0 ? (
                          <p style={{ padding:20, textAlign:'center', color:'var(--text3)', fontSize:13 }}>No notifications</p>
                        ) : notifications.map(n => (
                          <button type="button" key={n.id} style={{ display:'block', width:'100%', textAlign:'left', padding:'12px 16px', border:'none', borderBottom:'1px solid var(--border)', cursor:'pointer', background:'transparent', color:'inherit' }}
                            onClick={() => { navigateAdminPage('orders'); setNotifOpen(false); }}
                            onMouseEnter={e => e.currentTarget.style.background = 'var(--bg3)'}
                            onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                            <div style={{ display:'flex', justifyContent:'space-between', marginBottom:2 }}>
                              <span style={{ fontSize:12, fontWeight:600, color:'var(--gold)' }}>New Order</span>
                              <span style={{ fontSize:10, color:'var(--text3)' }}>{new Date(n.timestamp).toLocaleTimeString()}</span>
                            </div>
                            <p style={{ fontSize:12, color:'var(--text2)' }}>{n.customer} — {n.total?.toLocaleString()} EGP</p>
                            <p style={{ fontSize:11, color:'var(--text3)' }}>{n.orderId}</p>
                          </button>
                        ))}
                      </div>
                    </motion.div>
                  </>
                )}
</AnimatePresence>
            </div>
          </div>
        </div>

        <div className="admin-main-content" style={{ flex:1, minHeight:0, overflowY:'auto', padding:'16px', WebkitOverflowScrolling:'touch' }}>
          <motion.div key={adminPage} initial={{ opacity:0, y:12 }} animate={{ opacity:1, y:0 }} transition={{ duration:0.25 }}>
            {adminPage === 'dashboard' && canAccess('dashboard') && <Dashboard setAdminPage={navigateAdminPage} canAccess={canAccess} onOpenOrder={(id) => { setOrderToOpen(id); navigateAdminPage('orders'); }} onAddProduct={openNewProduct} />}
            {adminPage === 'orders' && canAccess('orders') && <OrdersPanel canEdit={canAccess('orders.write')} preOpenOrderId={orderToOpen} onOrderOpened={() => setOrderToOpen(null)} />}
            {adminPage === 'products' && canAccess('products') && <ProductsPanel canEdit={canAccess('products.write')} showForm={productFormOpen} setShowForm={setProductFormOpen} />}
            {adminPage === 'discounts' && canAccess('discounts') && <DiscountsPanel canEdit={canAccess('discounts.write')} />}
            {adminPage === 'bundles' && canAccess('bundles') && <BundlesPanel canEdit={canAccess('discounts.write')} />}
            {adminPage === 'game' && canAccess('game') && <GameDiscountsPanel canEdit={canAccess('discounts.write')} />}
            {adminPage === 'reviews' && canAccess('reviews') && <ReviewsPanel canEdit={canAccess('reviews.write')} onCountsChange={setPendingReviews} />}
            {adminPage === 'analytics' && canAccess('analytics') && <AnalyticsPanel />}

            {adminPage === 'users' && canAccess('users') && <UsersPanel />}
          </motion.div>
        </div>
      </main>
    </div>
  );
}

// ─── DASHBOARD ────────────────────────────────────────────────────────────────
function SalesTooltip({ active, payload, label }) {
  if (!active || !payload || !payload.length) return null;
  return (
    <div style={{ background:'#0d0d0d', border:'1px solid var(--border)', borderRadius:6, padding:'8px 10px', fontSize:11, boxShadow:'0 8px 24px rgba(0,0,0,0.5)' }}>
      <p style={{ color:'var(--text3)', marginBottom:4 }}>{label}</p>
      {payload.map((p) => (
        <p key={String(p.dataKey)} style={{ color: p.color || 'var(--text)', display:'flex', justifyContent:'space-between', gap:14 }}>
          <span>{p.name}</span>
          <strong>{String(p.dataKey) === 'value' ? fmtEGP(p.value) : `${p.value} order${p.value === 1 ? '' : 's'}`}</strong>
        </p>
      ))}
    </div>
  );
}

function DashSkeleton() {
  return (
    <div>
      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(160px, 1fr))', gap:12, marginBottom:20 }}>
        {[...Array(8)].map((_, i) => (
          <div key={i} className="admin-skeleton" style={{ height:92, background:'var(--surface)', border:'1px solid var(--border)', borderRadius:10 }} />
        ))}
      </div>
      <div className="admin-skeleton" style={{ height:320, background:'var(--surface)', border:'1px solid var(--border)', borderRadius:10 }} />
    </div>
  );
}

function Dashboard({ setAdminPage, canAccess, onOpenOrder, onAddProduct }) {
  const {
    orders, products,
    adminProducts, adminProductsLoading, adminProductsLoadStatus, adminProductsError, refreshAdminProducts,
    refreshOrders, ordersLoading, ordersError,
  } = useStore();

  // Inventory must include inactive products, so admins read the full admin
  // snapshot with its own status/errors. Roles without products.read use the
  // public storefront list and its separate status fields.
  const canReadProducts = typeof canAccess === 'function' ? canAccess('products') : false;

  const [range, setRange] = useState('7d');

  useEffect(() => {
    if (!Array.isArray(orders) || orders.length === 0) refreshOrders();
    // run once on mount to hydrate the dashboard
  }, []);

  useEffect(() => {
    if (canReadProducts) refreshAdminProducts();
  }, [canReadProducts, refreshAdminProducts]);

  const overview = useMemo(() => computeSalesOverview(orders, range), [orders, range]);
  const inventoryProducts = canReadProducts ? adminProducts : products;
  const inventoryLoading = canReadProducts ? adminProductsLoading : false;
  const inventoryStatus = canReadProducts ? adminProductsLoadStatus : 'success';
  const inventoryError = canReadProducts ? adminProductsError : null;
  const inventory = useMemo(() => classifyInventory(inventoryProducts), [inventoryProducts]);

  const recentOrders = useMemo(() => {
    const list = Array.isArray(orders) ? [...orders] : [];
    return list.sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).slice(0, 6);
  }, [orders]);

  const attentionOrders = useMemo(() => (Array.isArray(orders) ? orders : []).filter(o => o.status === 'Pending').slice(0, 4), [orders]);

  const isEmpty = overview.orderCount === 0;
  const loading = ordersLoading && Array.isArray(orders) && orders.length === 0;

  const rangeLabel = RANGE_OPTIONS.find((r) => r.key === range);

  const kpis = [
    { key: 'totalValue', labelEn: 'Total Order Value', value: fmtEGP(overview.totalValue), sub: `${Math.max(0, overview.orderCount - overview.cancelledCount)} non-cancelled orders`, color: KPI_TONES.gold, icon: TrendingUp, delta: overview.totalDeltaPct },
    { key: 'delivered', labelEn: 'Delivered Sales', value: fmtEGP(overview.deliveredSales), sub: `${overview.deliveredCount} delivered`, color: KPI_TONES.soft, icon: CheckCircle },
    { key: 'pending', labelEn: 'Orders In Progress Value', value: fmtEGP(overview.pendingValue), sub: `${overview.pendingCount} in confirmation/processing`, color: KPI_TONES.gold, icon: Clock },
    { key: 'shipped', labelEn: 'Shipped Order Value', value: fmtEGP(overview.shippedValue), sub: `${overview.shippedCount} shipped`, color: KPI_TONES.muted, icon: Truck },
    { key: 'orders', labelEn: 'Total Orders', value: String(overview.orderCount), sub: 'all statuses', color: KPI_TONES.text, icon: ShoppingCart, delta: overview.orderDeltaPct },
    { key: 'deliveredCount', labelEn: 'Delivered Orders', value: String(overview.deliveredCount), sub: `of ${overview.orderCount} total`, color: KPI_TONES.soft, icon: Package2 },
    { key: 'aov', labelEn: 'Average Order Value', value: fmtEGP(overview.aov), sub: 'per eligible order', color: KPI_TONES.soft, icon: BarChart2 },
    { key: 'cancelled', labelEn: 'Cancelled Orders', value: String(overview.cancelledCount), sub: `${fmtEGP(overview.cancelledValue)} (excluded everywhere)`, color: KPI_TONES.muted, icon: XCircle },
  ];

  const hasSeriesData = !isEmpty && overview.series.some((p) => p.value > 0 || p.orders > 0);

  return (
    <div>
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-end', marginBottom:16, gap:10, flexWrap:'wrap' }}>
        <div>
          <h2 style={{ fontSize:18, fontWeight:600, marginBottom:2 }}>Overview</h2>
          <p style={{ fontSize:11, color:'var(--text3)' }}>
            Overview · {rangeLabel ? `${rangeLabel.labelEn}` : ''} — up to {overview.orderCount} orders
          </p>
        </div>
        <motion.button type="button" onClick={refreshOrders} whileTap={{ scale:0.95 }} disabled={ordersLoading}
          style={{ display:'flex', gap:6, alignItems:'center', padding:'8px 14px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:6, color:'var(--text2)', cursor:'pointer', fontSize:12, opacity: ordersLoading ? 0.7 : 1 }}>
          <motion.span animate={{ rotate: ordersLoading ? 360 : 0 }} transition={{ duration: 0.6, repeat: ordersLoading ? Infinity : 0, ease: 'linear' }} style={{ display:'flex' }}>
            <RefreshCw size={13} />
          </motion.span>
          {ordersLoading ? 'Loading…' : 'Refresh'}
        </motion.button>
      </div>

      {ordersError && !loading && (
        <div style={{ marginBottom:16, border:'1px solid rgba(231,76,60,0.35)', background:'rgba(231,76,60,0.07)', borderRadius:8, padding:'10px 14px', display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap' }}>
          <p style={{ fontSize:12, color:'#e74c3c', display:'flex', alignItems:'center', gap:6 }}>
            <AlertCircle size={14} /> Could not load orders — {ordersError}
          </p>
          <button type="button" onClick={refreshOrders} style={{ padding:'5px 12px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:11 }}>
            Retry
          </button>
        </div>
      )}

      {loading ? <DashSkeleton /> : (
        <>
          {/* ── KPIs ── */}
          <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(170px, 1fr))', gap:12, marginBottom:18 }}>
            {kpis.map(({ labelEn, value, sub, color, icon:Icon, delta }, i) => (
              <motion.div key={labelEn} initial={{ opacity:0, y:14 }} animate={{ opacity:1, y:0 }} transition={{ delay:i*0.04 }}
                style={{ background:'var(--surface)', border:'1px solid var(--border)', borderRadius:10, padding:'14px 14px 12px', display:'flex', flexDirection:'column' }}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:8 }}>
                  <div style={{ width:30, height:30, borderRadius:8, background: KPI_TONE_BACKGROUNDS[color] || 'var(--bg4)', display:'flex', alignItems:'center', justifyContent:'center' }}>
                    <Icon size={15} color={color === KPI_TONES.text ? KPI_TONES.soft : color} />
                  </div>
                  {delta !== undefined && <KpiDelta pct={delta} />}
                </div>
                <div dir="ltr" style={{ fontSize:19, fontWeight:600, fontFamily:'var(--font-display)', color, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{value}</div>
                <p style={{ fontSize:12, fontWeight:600, marginTop:3 }}>{labelEn}</p>
                <p style={{ fontSize:10, color:'var(--text3)', marginTop:1 }}>{sub}</p>
              </motion.div>
            ))}
          </div>

          {/* ── Quick actions ── */}
          <div style={{ display:'flex', gap:8, flexWrap:'wrap', marginBottom:18 }}>
            <button onClick={() => setAdminPage('orders')} style={quickActionStyle}><ShoppingCart size={14} /> View all orders</button>
            {canAccess('products.write') && <button onClick={() => onAddProduct()} style={quickActionStyle}><Plus size={14} /> Add product</button>}
            {canAccess('products.read') && <button onClick={() => setAdminPage('products')} style={quickActionStyle}><Package size={14} /> Manage inventory</button>}
            {canAccess('discounts.read') && <button onClick={() => setAdminPage('discounts')} style={quickActionStyle}><Tag size={14} /> Discount codes</button>}
          </div>

          {/* ── Sales performance ── */}
          <Card
            title={rangeLabel ? rangeLabel.labelEn : 'Sales performance'}
            titleEn="Sales Performance"
            style={{ marginBottom: 16 }}
            actions={
              <div className="zshm-admin-filter-scroll" style={{ display:'flex', gap:2, background:'var(--bg)', padding:2, borderRadius:6, border:'1px solid var(--border)', overflowX:'auto' }}>
                {RANGE_OPTIONS.map((r) => (
                  <button key={r.key} type="button" onClick={() => setRange(r.key)} aria-label={`Show ${r.labelEn}`}
                    style={{ padding:'4px 10px', borderRadius:4, fontSize:10, fontWeight:600, cursor:'pointer', border:'none', background: range === r.key ? 'var(--gold)' : 'transparent', color: range === r.key ? 'var(--bg)' : 'var(--text3)', whiteSpace:'nowrap' }}>
                    {r.labelEn}
                  </button>
                ))}
              </div>
            }
          >
            <div style={{ width:'100%', height:270 }}>
              {hasSeriesData ? (
                <React.Suspense fallback={<div role="status" style={{ color:'var(--text3)', fontSize:12, textAlign:'center', paddingTop:80 }}>Loading chart…</div>}>
                  <AdminCharts series={overview.series} />
                </React.Suspense>
              ) : (
                <DashEmpty icon={BarChart2} title="No orders in this period"
                  hint="Choose another date range above or wait for the first order."
                  action={canAccess('orders.read') ? <button onClick={() => setAdminPage('orders')} style={{ marginTop:10, padding:'6px 14px', background:'var(--bg3)', border:'1px solid var(--border)', color:'var(--gold)', borderRadius:6, cursor:'pointer', fontSize:11 }}>View orders</button> : null} />
              )}
            </div>

            <div style={{ display:'flex', gap:14, flexWrap:'wrap', marginTop:12, paddingTop:12, borderTop:'1px solid var(--border)', fontSize:11, color:'var(--text3)' }}>
              <span>Sales = Total Order Value (non-cancelled: pending/confirmed/processing/shipped/delivered). Cash on delivery (COD) — not counted as collected.</span>
              {overview.prevTotalValue === null ? (
                <span style={{ color:'var(--text2)' }}>— No previous period to compare {range === 'all' ? '(all-time)' : ''}</span>
              ) : (
                <span style={{ color:'var(--text2)', display:'inline-flex', alignItems:'center', gap:4 }}>
                  Compared with {overview.prevLabel}: <strong dir="ltr">{fmtEGP(overview.prevTotalValue)}</strong>
                  {overview.totalDeltaPct !== null && <KpiDelta pct={overview.totalDeltaPct} />}
                  {overview.totalDeltaPct === null && overview.prevTotalValue === 0 && <span>— Previous period had no orders</span>}
                </span>
              )}
            </div>
          </Card>

          {/* ── Recent orders + store health ── */}
          <div className="admin-dash-split" style={{ display:'grid', gridTemplateColumns:'minmax(0, 2fr) minmax(280px, 1fr)', gap:16, alignItems:'start' }}>
            <Card title="Recent Orders"
              actions={<button onClick={() => setAdminPage('orders')} style={linkActionStyle}>View all orders ←</button>}
              style={{ overflow:'hidden' }}>
              {recentOrders.length === 0 ? (
                <DashEmpty icon={ShoppingCart} title="No orders yet"
                  hint={canAccess('orders.read') ? 'The first order will appear here as soon as it arrives.' : null} />
              ) : (
                <div>
                  <div style={{ display:'none' }}>
                    {/* header kept hidden; compact rows below */}
                  </div>
                  {recentOrders.map((o) => (
                    <motion.div key={o.id} initial={{ opacity:0 }} animate={{ opacity:1 }}
                      style={{ display:'flex', alignItems:'center', gap:12, padding:'10px 4px', borderBottom:'1px solid var(--border)', flexWrap:'wrap' }}>
                      <div style={{ flex:1, minWidth:150 }}>
                        <p style={{ fontFamily:'monospace', fontSize:11, color:'var(--gold)', fontWeight:700 }}>{o.id}</p>
                        <p style={{ fontSize:11, color:'var(--text2)', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis', maxWidth:240 }}>{o.customer}</p>
                        <p style={{ fontSize:10, color:'var(--text3)' }}>{o.date}</p>
                      </div>
                      <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                        <strong dir="ltr" style={{ fontSize:12, color:'var(--text)' }}>{fmtEGP(o.total)}</strong>
                        <StatusBadge status={o.status} small />
                        <button type="button" onClick={() => onOpenOrder(o.id)} title="Open order" aria-label={`Open order ${o.id}`}
                          style={{ width:28, height:28, borderRadius:6, background:'var(--bg4)', border:'1px solid var(--border)', color:'var(--text2)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}>
                          <Eye size={12} />
                        </button>
                      </div>
                    </motion.div>
                  ))}
                </div>
              )}
            </Card>

            <div style={{ display:'flex', flexDirection:'column', gap:16 }}>
              <Card title="Store Health">
                {inventoryLoading || inventoryStatus === 'idle' ? (
                  <p role="status" style={{ color:'var(--text3)', fontSize:12, padding:'4px 0' }}>Loading product and stock data…</p>
                ) : inventoryStatus === 'error' ? (
                  <div role="alert" style={{ display:'flex', flexWrap:'wrap', alignItems:'center', justifyContent:'space-between', gap:8 }}>
                    <p style={{ color:'var(--red-light)', fontSize:12 }}>{`Could not load products${inventoryError ? ` — ${inventoryError}` : ''}`}</p>
                    <button type="button" onClick={canReadProducts ? refreshAdminProducts : undefined} style={{ padding:'5px 10px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:11 }}>Retry</button>
                  </div>
                ) : inventoryProducts.length === 0 ? (
                  <p style={{ color:'var(--text3)', fontSize:12, padding:'4px 0' }}>No products to show stock health for.</p>
                ) : inventory.outOfStock.length === 0 &&
                  inventory.lowStock.length === 0 &&
                  inventory.variantOutOfStock.length === 0 &&
                  inventory.variantLowStock.length === 0 ? (
                  <div style={{ display:'flex', alignItems:'center', gap:8, color:'var(--gold)', fontSize:12, padding:'4px 0' }}>
                    <CheckCircle size={15} /> All products and variations are well stocked
                  </div>
                ) : (
                  <div style={{ maxHeight:320, overflowY:'auto', paddingRight:2 }}>
                    {inventory.productStock.map(({ product, stock, variants }) => (
                      <div key={product.id} style={{ padding:'8px 0', borderBottom:'1px solid var(--border)' }}>
                        <div style={{ display:'flex', justifyContent:'space-between', gap:8, fontSize:11, marginBottom:variants.length ? 6 : 0 }}>
                          <span style={{ color:'var(--text2)', minWidth:0, overflowWrap:'anywhere' }}>{product.name}</span>
                          <strong style={{ flexShrink:0, color:stock <= 0 ? 'var(--red-light)' : stock <= 5 ? 'var(--gold)' : 'var(--text2)' }}>
                            Total: {stock}
                          </strong>
                        </div>
                        {variants.length > 0 && (
                          <div style={{ display:'flex', flexWrap:'wrap', gap:5 }}>
                            {variants.map((variant) => {
                              const color = variant.stock <= 0 ? 'var(--red-light)' : variant.stock <= 5 ? 'var(--gold)' : 'var(--text2)';
                              const status = variant.stock <= 0 ? 'Out of stock' : variant.stock <= 5 ? 'Low' : 'In stock';
                              return (
                                <span key={variant.key} style={{ color, border:`1px solid ${color}55`, background:`${color}12`, borderRadius:4, padding:'3px 6px', fontSize:10, whiteSpace:'nowrap' }}>
                                  {variant.size}{variant.color ? ` - ${variant.color}` : ''}: {status} ({variant.stock})
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div style={{ marginTop: 12, paddingTop: 12, borderTop:'1px solid var(--border)' }}>
                  <p style={{ fontSize:10, color:'var(--text3)', fontWeight:600, marginBottom:8, textTransform:'uppercase', letterSpacing:0.5 }}>Orders in progress</p>
                  {attentionOrders.length === 0 ? (
                    <p style={{ fontSize:12, color:'var(--gold)', display:'flex', alignItems:'center', gap:6 }}><CheckCircle size={14} /> No pending orders</p>
                  ) : attentionOrders.map((o) => (
                    <div key={o.id} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'5px 0', fontSize:11 }}>
                      <span style={{ color:'var(--text2)', fontFamily:'monospace' }}>{o.id}</span>
                      <strong dir="ltr" style={{ color:'var(--gold)' }}>{fmtEGP(o.total)}</strong>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const quickActionStyle = { display:'flex', gap:7, alignItems:'center', padding:'7px 13px', background:'var(--surface)', border:'1px solid var(--border)', borderRadius:8, color:'var(--text2)', cursor:'pointer', fontSize:12, transition:'all 0.15s' };
const linkActionStyle = { background:'none', border:'none', color:'var(--gold)', cursor:'pointer', fontSize:11, fontWeight:600, padding:0 };

// ─── ORDER EDIT MODAL ─────────────────────────────────────────────────────────
// Customer details are always editable; items only in Pending/Confirmed. The
// server reprices everything and reconciles stock by net difference, so this
// form sends identifiers/quantities — never a price or a total.
const EDITABLE_ITEM_STATUSES = ['Pending', 'Confirmed'];

function normalizeEditItem(item) {
  return {
    productId: Number(item && item.productId) || 0,
    qty: Number(item && item.qty) || 1,
    size: String((item && item.size) || ''),
    color: String((item && item.color) || ''),
  };
}

function editItemsKey(items) {
  return (Array.isArray(items) ? items : [])
    .map(normalizeEditItem)
    .map(i => `${i.productId}|${i.size}|${i.color}|${i.qty}`)
    .sort()
    .join(';');
}

function OrderEditModal({ order, products, onClose }) {
  const editOrder = useStore((s) => s.editOrder);
  const [saving, setSaving] = useState(false);
  const { dialogRef, dialogProps, titleProps } = useAdminDialog({ onClose, disabled: saving });
  const itemsLocked = !EDITABLE_ITEM_STATUSES.includes(order.status);
  const initialKey = useMemo(() => editItemsKey(order.items), [order.id]);
  const initialCode = useMemo(() => String(order.discountCode || '').trim().toUpperCase(), [order.id]);

  const [form, setForm] = useState(() => ({
    name: order.customer || '',
    phone: order.phone || '',
    phoneAlt: order.phoneAlt || '',
    email: order.email || '',
    address: order.address || '',
    city: order.city || '',
    notes: order.notes || '',
    couponCode: order.discountCode || '',
    items: (Array.isArray(order.items) ? order.items : []).map((item) => ({
      ...normalizeEditItem(item),
      name: item.name || 'Product',
      unitPrice: Number(item.unitPrice) || 0,
    })),
  }));
  const [newItem, setNewItem] = useState({ productId: '', size: '', color: '', qty: 1 });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState([]);

  const setField = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  const productList = Array.isArray(products) ? products : [];
  const selectedProduct = productList.find(p => String(p.id) === String(newItem.productId));
  const sizes = Array.isArray(selectedProduct?.sizes) ? selectedProduct.sizes : [];
  const colors = Array.isArray(selectedProduct?.colors) ? selectedProduct.colors : [];
  const newItemInvalid = !selectedProduct || hasInvalidVariantConfig(selectedProduct)
    || !isSellableVariant(selectedProduct, newItem.size, newItem.color);

  const chooseProduct = (id) => {
    const product = productList.find(p => String(p.id) === String(id));
    setNewItem({
      productId: id,
      size: Array.isArray(product?.sizes) && product.sizes.length ? product.sizes[0] : '',
      color: Array.isArray(product?.colors) && product.colors.length ? product.colors[0] : '',
      qty: 1,
    });
    setError('');
  };

  const addItem = () => {
    if (newItemInvalid) {
      setError('Choose a product, size and color that are currently sellable.');
      return;
    }
    const qty = Math.max(1, Math.min(20, Number(newItem.qty) || 1));
    setForm((current) => {
      const idx = current.items.findIndex(item =>
        Number(item.productId) === Number(selectedProduct.id)
        && item.size === newItem.size
        && item.color === newItem.color);
      if (idx >= 0) {
        const items = current.items.slice();
        items[idx] = { ...items[idx], qty: Math.min(20, items[idx].qty + qty) };
        return { ...current, items };
      }
      return {
        ...current,
        items: [
          ...current.items,
          {
            productId: Number(selectedProduct.id),
            qty,
            size: newItem.size,
            color: newItem.color,
            name: selectedProduct.name || 'Product',
            unitPrice: effectivePrice(selectedProduct) || 0,
          },
        ],
      };
    });
    setNewItem({ productId: '', size: '', color: '', qty: 1 });
    setError('');
  };

  const updateQty = (index, delta) => {
    setForm((current) => {
      const items = current.items.slice();
      const next = Math.max(1, Math.min(20, (Number(items[index].qty) || 1) + delta));
      items[index] = { ...items[index], qty: next };
      return { ...current, items };
    });
  };

  const removeItem = (index) => {
    setForm((current) => ({ ...current, items: current.items.filter((_, i) => i !== index) }));
  };

  const handleSave = async () => {
    setError('');
    setErrors([]);

    if (!itemsLocked && form.items.length === 0) {
      setErrors(['The order must contain at least one item.']);
      return;
    }

    const currentKey = editItemsKey(form.items);
    if (itemsLocked && currentKey !== initialKey) {
      setError('Items can only be edited while the order is Pending or Confirmed.');
      return;
    }

    const changes = {
      customer: {
        name: form.name,
        phone: form.phone,
        phoneAlt: form.phoneAlt,
        email: form.email,
        address: form.address,
        city: form.city,
        notes: form.notes,
      },
    };
    if (!itemsLocked && currentKey !== initialKey) {
      changes.items = form.items.map(normalizeEditItem);
    }
    const nextCode = String(form.couponCode || '').trim().toUpperCase();
    if (nextCode !== initialCode) changes.couponCode = nextCode;

    setSaving(true);
    let result;
    try {
      result = await editOrder(order.id, changes);
    } catch (err) {
      result = { success: false, error: err.message || 'Could not update the order.' };
    } finally {
      setSaving(false);
    }

    if (!result || result.success === false) {
      setErrors(Array.isArray(result && result.errors) ? result.errors : []);
      setError((result && result.error) || 'Could not update the order. Please try again.');
      return;
    }
    toast.success('Order updated');
    onClose();
  };

  const inputStyle = { width: '100%', fontSize: 12, padding: '8px 10px' };
  const labelStyle = { fontSize: 10, color: 'var(--text3)', letterSpacing: 1, textTransform: 'uppercase', marginBottom: 4, display: 'block' };

  return (
    <>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={saving ? undefined : onClose}
        style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.72)', zIndex: 2100, backdropFilter: 'blur(4px)' }} />
      <motion.div {...dialogProps} initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 24 }}
        aria-labelledby={titleProps.id}
        style={{ position: 'fixed', top: '4vh', left: '50%', transform: 'translateX(-50%)', width: '94%', maxWidth: 620, maxHeight: '92vh', overflowY: 'auto', background: 'var(--bg2)', border: '1px solid var(--border-gold)', borderRadius: 12, padding: 20, zIndex: 2101, boxShadow: '0 24px 60px rgba(0,0,0,0.6)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, borderBottom: '1px solid var(--border)', paddingBottom: 12, marginBottom: 16 }}>
          <div>
            <p style={{ fontSize: 10, color: 'var(--text3)', letterSpacing: 2, textTransform: 'uppercase', marginBottom: 2 }}>Edit order</p>
            <h3 {...titleProps} style={{ fontFamily: 'monospace', fontSize: 18, color: 'var(--gold)' }}>{order.id}</h3>
            <p style={{ fontSize: 11, color: 'var(--text3)', marginTop: 3 }}>Status: {order.status}</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close edit order"
            style={{ width: 30, height: 30, borderRadius: 6, background: 'var(--bg3)', border: '1px solid var(--border)', color: 'var(--text2)', cursor: saving ? 'not-allowed' : 'pointer' }}>✕</button>
        </div>

        {(error || errors.length > 0) && (
          <div style={{ background: 'rgba(231,76,60,0.1)', border: '1px solid rgba(231,76,60,0.4)', borderRadius: 6, padding: 10, marginBottom: 14 }}>
            {error && <p style={{ fontSize: 12, color: '#e74c3c' }}>{error}</p>}
            {errors.map((message) => <p key={message} style={{ fontSize: 12, color: '#e74c3c', marginTop: 2 }}>• {message}</p>)}
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 12, marginBottom: 16 }}>
          <div>
            <label style={labelStyle}>Name</label>
            <input value={form.name} onChange={e => setField('name', e.target.value)} style={inputStyle} />
          </div>
          <div>
            <label style={labelStyle}>Phone</label>
            <input value={form.phone} onChange={e => setField('phone', e.target.value)} style={inputStyle} inputMode="tel" />
          </div>
          <div>
            <label style={labelStyle}>Alternate phone</label>
            <input value={form.phoneAlt} onChange={e => setField('phoneAlt', e.target.value)} style={inputStyle} inputMode="tel" />
          </div>
          <div>
            <label style={labelStyle}>Email</label>
            <input value={form.email} onChange={e => setField('email', e.target.value)} style={inputStyle} inputMode="email" />
          </div>
          <div>
            <label style={labelStyle}>Governorate</label>
            <select value={form.city} onChange={e => setField('city', e.target.value)} style={inputStyle}>
              <option value="">Select governorate</option>
              {EGYPT_GOVERNORATES.map(city => <option key={city} value={city}>{city}</option>)}
            </select>
          </div>
          <div>
            <label style={labelStyle}>Discount code</label>
            <input value={form.couponCode} onChange={e => setField('couponCode', e.target.value.toUpperCase())} style={inputStyle} placeholder="None" />
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={labelStyle}>Address</label>
            <textarea value={form.address} onChange={e => setField('address', e.target.value)} rows={2} style={{ ...inputStyle, resize: 'vertical' }} />
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={labelStyle}>Notes</label>
            <textarea value={form.notes} onChange={e => setField('notes', e.target.value)} rows={2} style={{ ...inputStyle, resize: 'vertical' }} />
          </div>
        </div>

        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14, marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <p style={{ fontSize: 11, color: 'var(--text3)', letterSpacing: 1, textTransform: 'uppercase' }}>Items</p>
            <span style={{ fontSize: 10, color: 'var(--text3)' }}>Prices are recalculated by the server</span>
          </div>

          {itemsLocked && (
            <p style={{ fontSize: 11, color: '#f39c12', background: 'rgba(243,156,18,0.08)', border: '1px solid rgba(243,156,18,0.3)', borderRadius: 6, padding: 8, marginBottom: 10 }}>
              Items can only be edited while the order is Pending or Confirmed. Customer details can still be updated.
            </p>
          )}

          {!itemsLocked && form.items.length === 0 && (
            <p style={{ fontSize: 12, color: '#e74c3c', marginBottom: 10 }}>The order has no items. Add at least one.</p>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {form.items.map((item, index) => (
              <div key={`${item.productId}-${item.size}-${item.color}-${index}`}
                style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 10, background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: 6 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.name}</p>
                  <p style={{ fontSize: 10, color: 'var(--text3)', marginTop: 2 }}>
                    {item.size || '—'} / {item.color || '—'} · {Number(item.unitPrice || 0).toLocaleString()} EGP
                  </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button type="button" aria-label="Decrease quantity" onClick={() => updateQty(index, -1)} disabled={itemsLocked || saving}
                    style={{ width: 26, height: 26, borderRadius: 4, background: 'var(--bg4)', border: '1px solid var(--border)', color: 'var(--text1)', cursor: itemsLocked ? 'not-allowed' : 'pointer', opacity: itemsLocked ? 0.4 : 1 }}>−</button>
                  <span style={{ minWidth: 22, textAlign: 'center', fontSize: 12 }}>{item.qty}</span>
                  <button type="button" aria-label="Increase quantity" onClick={() => updateQty(index, 1)} disabled={itemsLocked || saving}
                    style={{ width: 26, height: 26, borderRadius: 4, background: 'var(--bg4)', border: '1px solid var(--border)', color: 'var(--text1)', cursor: itemsLocked ? 'not-allowed' : 'pointer', opacity: itemsLocked ? 0.4 : 1 }}>+</button>
                </div>
                <button type="button" onClick={() => removeItem(index)} disabled={itemsLocked || saving}
                  style={{ padding: '6px 8px', borderRadius: 4, background: 'rgba(231,76,60,0.12)', border: '1px solid rgba(231,76,60,0.35)', color: '#e74c3c', fontSize: 10, cursor: itemsLocked ? 'not-allowed' : 'pointer', opacity: itemsLocked ? 0.4 : 1 }}>
                  Remove
                </button>
              </div>
            ))}
          </div>

          {!itemsLocked && (
            <div style={{ marginTop: 12, padding: 10, background: 'rgba(201,168,76,0.05)', border: '1px dashed var(--border)', borderRadius: 6 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 130px), 1fr))', gap: 8 }}>
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={labelStyle}>Add product</label>
                  <select value={newItem.productId} onChange={e => chooseProduct(e.target.value)} style={inputStyle}>
                    <option value="">Select product</option>
                    {productList.map(product => (
                      <option key={product.id} value={product.id}>
                        {product.name}{hasInvalidVariantConfig(product) ? ' — unavailable configuration' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Size</label>
                  <select value={newItem.size} onChange={e => setNewItem(n => ({ ...n, size: e.target.value }))} disabled={!selectedProduct} style={inputStyle}>
                    {sizes.length === 0 && <option value="">—</option>}
                    {sizes.map(size => <option key={size} value={size}>{size}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Color</label>
                  <select value={newItem.color} onChange={e => setNewItem(n => ({ ...n, color: e.target.value }))} disabled={!selectedProduct} style={inputStyle}>
                    {colors.length === 0 && <option value="">—</option>}
                    {colors.map(color => <option key={color} value={color}>{color}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Qty</label>
                  <input type="number" min="1" max="20" value={newItem.qty}
                    onChange={e => setNewItem(n => ({ ...n, qty: e.target.value }))} style={inputStyle} />
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                  <button type="button" onClick={addItem} disabled={newItemInvalid || saving}
                    style={{ width: '100%', padding: '8px 10px', borderRadius: 4, background: newItemInvalid ? 'var(--bg4)' : 'var(--gold)', color: newItemInvalid ? 'var(--text3)' : 'var(--bg)', border: 'none', fontWeight: 700, fontSize: 11, cursor: newItemInvalid ? 'not-allowed' : 'pointer' }}>
                    Add item
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
          <button type="button" onClick={onClose} disabled={saving}
            style={{ padding: '9px 16px', borderRadius: 6, background: 'var(--bg3)', border: '1px solid var(--border)', color: 'var(--text2)', fontSize: 12, cursor: saving ? 'not-allowed' : 'pointer' }}>
            Cancel
          </button>
          <button type="button" onClick={handleSave} disabled={saving}
            style={{ padding: '9px 18px', borderRadius: 6, background: saving ? 'var(--bg4)' : 'var(--gold)', border: 'none', color: saving ? 'var(--text3)' : 'var(--bg)', fontSize: 12, fontWeight: 700, cursor: saving ? 'not-allowed' : 'pointer' }}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </motion.div>
    </>
  );
}

// ─── ORDERS PANEL ─────────────────────────────────────────────────────────────
function OrdersPanel({ canEdit, preOpenOrderId, onOrderOpened }) {
  const {
    orders, updateOrderStatus, products,
    refreshOrders, ordersLoading, ordersError, ordersLiveStatus,
  } = useStore();
  const [ordersAttempted, setOrdersAttempted] = useState(false);
  useEffect(() => {
    let cancelled = false;
    // The compact root poll is not a full snapshot: hydrate the table once so
    // an empty store never masquerades as "no orders" or stays "loading".
    Promise.resolve(refreshOrders()).catch(() => {}).finally(() => { if (!cancelled) setOrdersAttempted(true); });
    return () => { cancelled = true; };
  }, []);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [selected, setSelected] = useState(null);
  const [showEditModal, setShowEditModal] = useState(false);
  const [page, setPage] = useState(1);
  const PER_PAGE = 15;

  // 🎯 الحالات (States) الجديدة الخاصة بسجل العميل المتكرر الـ VIP
  const [selectedCustomerPhone, setSelectedCustomerPhone] = useState(null);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [copied, setCopied] = useState(false); // حالة لإشعار النسخ
  const [copying, setCopying] = useState(false);
  const copyTimerRef = useRef(null);
  const historyDialog = useAdminDialog({ open: showHistoryModal, onClose: () => setShowHistoryModal(false) });
  const detailsDialog = useAdminDialog({ open: Boolean(selected), onClose: () => setSelected(null) });
  const selectedBundleSummary = selected ? orderBundleSummary(selected) : null;
  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current); }, []);
  // `expectedStatus` is the status the admin saw when they opened the dialog.
  // It is captured here — NOT re-read from the store at confirmation time —
  // because the 10s poll (see AdminApp root) can move the row underneath us.
  const [statusConfirm, setStatusConfirm] = useState(null); // { order, status, expectedStatus }
  const [statusSaving, setStatusSaving] = useState(false);
  const statusKeepRef = useRef(null);
  const statusDialog = useAdminDialog({ open: Boolean(statusConfirm), onClose: () => { if (!statusSaving) setStatusConfirm(null); }, disabled: statusSaving, initialFocusRef: statusKeepRef });
  const statusDialogRef = statusDialog.dialogRef;

  // Explicit keyboard contract at the final-status call site; the shared hook
  // also traps focus, restores it and locks background scroll for this dialog.
  useEffect(() => {
    if (!statusConfirm) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (!statusSaving) setStatusConfirm(null);
        return;
      }
      if (e.key !== 'Tab') return;
      const root = statusDialogRef.current;
      if (!root) return;
      const focusable = root.querySelectorAll('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [statusConfirm, statusSaving]);

  const applyStatusChange = async (id, status, expectedStatus) => {
    const res = await updateOrderStatus(id, status, expectedStatus);
    if (res && res.success === false) {
      toast.error(`Order not updated. ${res.error || 'Please try again.'}`);
      return res;
    }
    toast.success(`Order moved to ${status}.`);
    return res;
  };

  // Delivered/Cancelled are terminal (they settle stock and coupon usage), so a
  // single stray click on the status dropdown must never apply them silently.
  const requestStatusChange = (order, status) => {
    if (!canEdit || !order || !status || status === order.status) return;
    if (FINAL_ORDER_STATUSES.includes(status)) {
      setStatusConfirm({ order, status, expectedStatus: order.status });
      return;
    }
    applyStatusChange(order.id, status, order.status)
      .catch((err) => {
        toast.error(`Order not updated. ${(err && err.message) || 'Please try again.'}`);
      });
  };

  // The background poll can change the row while the dialog is open. If the
  // decision is now stale, close it rather than applying an outdated cancel
  // (which would restore stock/coupon usage against obsolete state).
  useEffect(() => {
    if (!statusConfirm || statusSaving) return;
    const current = orders.find((o) => o.id === statusConfirm.order.id);
    if (current && current.status !== statusConfirm.expectedStatus) {
      setStatusConfirm(null);
      toast.error('Order status changed while this dialog was open. Please review it again.');
    }
  }, [orders, statusConfirm, statusSaving]);

  const confirmStatusChange = async () => {
    if (!statusConfirm || statusSaving) return;
    const { order, status, expectedStatus } = statusConfirm;
    const current = orders.find((o) => o.id === order.id);
    if (current && current.status !== expectedStatus) {
      setStatusConfirm(null);
      toast.error('Order status changed while this dialog was open. Please review it again.');
      return;
    }
    setStatusSaving(true);
    try {
      await applyStatusChange(order.id, status, expectedStatus);
    } finally {
      setStatusSaving(false);
      setStatusConfirm(null);
    }
  };

  useEffect(() => {
    if (!preOpenOrderId) return;
    const target = (orders || []).find(o => o.id === preOpenOrderId);
    if (target) setSelected(target);
    if (onOrderOpened) onOrderOpened();
  }, [preOpenOrderId, orders, onOrderOpened]);

  useEffect(() => {
    if (!selected) return;
    const updated = (orders || []).find(o => o.id === selected.id);
    if (updated) setSelected(updated);
  }, [orders, selected?.id]);

  // Never keep the edit form open for a different order.
  useEffect(() => { setShowEditModal(false); }, [selected?.id]);

  // 🎯 دوال فحص وتجميع طلبات العميل المتكرر بناءً على رقم التليفون
  const getCustomerOrderCount = useCallback((phone) => {
    if (!phone) return 1;
    return (orders || []).filter(o => o.phone === phone).length;
  }, [orders]);

  const getCustomerPreviousOrders = useCallback((phone) => {
    if (!phone) return [];
    return (orders || []).filter(o => o.phone === phone);
  }, [orders]);

  const handleShowCustomerHistory = (phone) => {
    setSelectedCustomerPhone(phone);
    setShowHistoryModal(true);
  };

  // دالة نسخ الرابط — never claim success before the write resolves.
  const handleCopyLink = async (url) => {
    if (!url || copying) return;
    setCopying(true);
    let ok = false;
    try {
      ok = await copyText(url);
    } catch (err) {
      ok = false;
    } finally {
      setCopying(false);
    }
    if (!ok) { toast.error('Could not copy the link. Copy it manually from the field.'); return; }
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
  };

  const filtered = useMemo(() => {
    let list = [...(orders || [])];
    if (statusFilter !== 'All') list = list.filter(o => o.status === statusFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(o => {
        return ((o.customer ?? '').toLowerCase().includes(q) || (o.id ?? '').toLowerCase().includes(q) || (o.phone ?? '').toString().includes(q) || (o.phoneAlt ?? '').toString().includes(q));
      });
    }
    return list;
  }, [orders, statusFilter, search]);

  const paginated = paginate(filtered, page, PER_PAGE);

  // An empty row is only truthful once a full snapshot has settled successfully.
  const ordersFailed = Boolean(ordersError) || ordersLiveStatus === 'unauthorized';
  const showOrderError = !ordersLoading && ordersFailed;
  const ordersReady = ordersAttempted && !ordersLoading && !ordersFailed;

  const exportCSV = () => {
    const rows = [['ID','Customer','Phone','Alternate Phone','Email','Items','Subtotal','Discount','Total','Status','Date','Address'],
      ...filtered.map(o => [o.id, o.customer, o.phone, o.phoneAlt||'', o.email||'', o.items.length, o.subtotal, o.discount||0, o.total, o.status, o.date, o.address])];
    const csv = toCSV(rows);
    const a = document.createElement('a'); a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv); a.download = `zashm-orders-${new Date().toISOString().split('T')[0]}.csv`; a.click();
  };

  return (
    <div>
      <div style={{ display:'flex', gap:10, marginBottom:16, flexWrap:'wrap', alignItems:'center' }}>
        <div style={{ position:'relative', flex:1, minWidth:200 }}>
          <Search size={13} style={{ position:'absolute', left:12, top:'50%', transform:'translateY(-50%)', color:'var(--text3)' }} />
          <input value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} placeholder="Search..." style={{ width:'100%', paddingLeft:34 }} />
        </div>
        <div className="zshm-admin-filter-scroll" style={{ display:'flex', gap:4, overflowX:'auto', paddingBottom:4, width:'100%', WebkitOverflowScrolling:'touch' }}>
          {['All','Pending','Confirmed','Processing','Shipped','Delivered','Cancelled'].map(s => (
            <button key={s} type="button" onClick={() => { setStatusFilter(s); setPage(1); }} aria-label={`Filter orders by ${s}`}
              style={{ padding:'6px 12px', borderRadius:4, fontSize:11, fontWeight:500, background: statusFilter === s ? (s === 'All' ? 'var(--gold)' : STATUS_COLORS[s]) : 'var(--bg3)', color: statusFilter === s ? (s === 'All' ? 'var(--bg)' : 'white') : 'var(--text2)', border:'none', cursor:'pointer', whiteSpace:'nowrap' }}>
              {s} {s !== 'All' && `(${orders.filter(o => o.status === s).length})`}
            </button>
          ))}
        </div>
        <button type="button" onClick={exportCSV}
          style={{ display:'flex', gap:6, alignItems:'center', padding:'8px 14px', background:'var(--bg3)', border:'1px solid var(--border)', color:'var(--text2)', borderRadius:6, cursor:'pointer', fontSize:12, marginLeft:'auto' }}>
          <Download size={13} /> Export CSV
        </button>
      </div>

      {showOrderError && (
        <div role="alert" style={{ marginBottom:16, border:'1px solid rgba(231,76,60,0.35)', background:'rgba(231,76,60,0.07)', borderRadius:8, padding:'10px 14px', display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap' }}>
          <p style={{ fontSize:12, color:'#e74c3c', display:'flex', alignItems:'center', gap:6 }}>
            <AlertCircle size={14} /> Could not load orders — {ordersError || 'This session cannot read orders.'}
          </p>
          <button type="button" onClick={refreshOrders} style={{ padding:'5px 12px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:11 }}>
            Retry
          </button>
        </div>
      )}

      {!ordersReady && !showOrderError && orders.length === 0 && (
        <p role="status" style={{ padding:16, textAlign:'center', color:'var(--text3)', fontSize:12 }}>Loading orders…</p>
      )}

      <div style={{ background:'var(--surface)', border:'1px solid var(--border)', borderRadius:8, overflow:'hidden' }}>
        <div className="zshm-admin-table-scroll" style={{ overflowX:'auto', WebkitOverflowScrolling:'touch' }}>
          <table style={{ width:'100%', minWidth:720, borderCollapse:'collapse' }}>
            <thead>
              <tr style={{ borderBottom:'1px solid var(--border)', background:'var(--bg3)' }}>
                {['Order ID','Customer','Items','Total','Status','Date','Actions'].map(h => (
                  <th key={h} style={{ padding:'11px 14px', textAlign:'left', fontSize:10, fontWeight:600, color:'var(--text3)', letterSpacing:1, textTransform:'uppercase', whiteSpace:'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {paginated.items.length === 0 && ordersReady && (
                <tr>
                  <td colSpan={7} style={{ padding: '8px' }}>
                    <DashEmpty
                      icon={ShoppingCart}
                      title={search.trim() || statusFilter !== 'All' ? 'No matching orders' : 'No orders yet'}
                      hint={search.trim() || statusFilter !== 'All' ? 'Try a different search term or filter.' : 'New orders will appear here automatically.'}
                    />
                  </td>
                </tr>
              )}
              {paginated.items.map(order => {
                const orderCount = getCustomerOrderCount(order.phone);
                return (
                  <motion.tr key={order.id} initial={{ opacity:0 }} animate={{ opacity:1 }}
                    style={{ borderBottom:'1px solid var(--border)', transition:'background 0.1s' }}
                    onMouseEnter={e => e.currentTarget.style.background = 'var(--bg3)'}
                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                    <td style={{ padding:'11px 14px', fontSize:12, color:'var(--gold)', fontWeight:700, fontFamily:'monospace', verticalAlign: 'top' }}>{order.id}</td>
                    <td style={{ padding:'11px 14px', verticalAlign: 'top', whiteSpace:'nowrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <p style={{ fontSize:12, fontWeight:500 }}>{order.customer}</p>

                        {/* 🎯 الـ Badge الذهبي للعميل المتكرر */}
                        {orderCount > 1 && (
                          <button
                            type="button"
                            onClick={() => handleShowCustomerHistory(order.phone)}
                            style={{
                              padding: '1px 6px',
                              background: 'rgba(212, 175, 55, 0.12)',
                              color: 'var(--gold)',
                              borderRadius: 10,
                              fontSize: 10,
                              fontWeight: 700,
                              cursor: 'pointer',
                              border: '1px solid rgba(201, 168, 76, 0.25)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 2,
                              userSelect: 'none'
                            }}
                            aria-label={`View ${orderCount} orders for this repeat customer`}
                            title="View order history and contact the customer"
                          >
                            <Flame aria-hidden="true" size={11} /> VIP ({orderCount})
                          </button>
                        )}
                      </div>
                      <p style={{ fontSize:10, color:'var(--text3)', marginTop: 4, display:'flex', alignItems:'center', gap:4 }}><Phone aria-hidden="true" size={11} /> {order.phone}</p>
                      {order.phoneAlt && <p style={{ fontSize:10, color:'var(--gold)', marginTop:2, display:'flex', alignItems:'center', gap:4 }}><Smartphone aria-hidden="true" size={11} /> {order.phoneAlt} (alt)</p>}
                    </td>

                    <td style={{ padding:'11px 14px', verticalAlign: 'top', minWidth: '220px' }}>
                      <div style={{ fontSize:11, color:'var(--gold)', fontWeight: 700, marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                        <Package aria-hidden="true" size={12} /> {order.items?.length || 0} item{order.items?.length > 1 ? 's' : ''}:
                      </div>
                      {order.items && order.items.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                          {order.items.map((item, idx) => {
                            const details = [];
                            if (item.size) details.push(item.size);
                            if (item.color) details.push(item.color);
                            const specsStr = details.length > 0 ? ` (${details.join(' / ')})` : '';

                            return (
                              <div key={idx} style={{ fontSize:11, lineHeight:'1.4', borderBottom: idx < order.items.length - 1 ? '1px dashed var(--border)' : 'none', paddingBottom: idx < order.items.length - 1 ? '4px' : '0' }}>
                                <span style={{ fontWeight:600, color:'var(--text1)' }}>• {item.name || item.title}</span>
                                <span style={{ color:'var(--text3)', fontSize:10, fontWeight:500 }}>{specsStr}</span>
                                <div style={{ color:'var(--text3)', fontSize:10, paddingLeft: 8, marginTop: 1 }}>
                                  {item.qty} × {(item.unitPrice || 0).toLocaleString()} EGP
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </td>

                    <td style={{ padding:'11px 14px', verticalAlign: 'top', whiteSpace:'nowrap' }}>
                      <p style={{ fontSize:12, fontWeight:600 }}>{order.total?.toLocaleString()} EGP</p>
                      {order.discount > 0 && <p style={{ fontSize:10, color:'#27ae60', marginTop: 2 }}>-{order.discount?.toLocaleString()} EGP</p>}
                    </td>
                    <td style={{ padding:'11px 14px', verticalAlign: 'top' }}>
                      {canEdit ? (
                        <select aria-label={`Status for order ${order.id}`} className="admin-order-status-select" value={order.status} onChange={e => { const next = e.target.value; e.target.value = order.status; requestStatusChange(order, next); }}
                          style={{ padding:'4px 8px', fontSize:11, background:'var(--bg3)', border:`1px solid ${STATUS_COLORS[order.status]}`, color:STATUS_COLORS[order.status], borderRadius:4, cursor:'pointer' }}>
                          {STATUS_FLOW.concat(['Cancelled']).map(s => <option key={s}>{s}</option>)}
                        </select>
                      ) : (
                        <StatusBadge status={order.status} />
                      )}
                    </td>
                    <td style={{ padding:'11px 14px', fontSize:11, color:'var(--text3)', verticalAlign: 'top', whiteSpace:'nowrap' }}>{order.date}</td>
                    <td style={{ padding:'11px 14px', verticalAlign: 'top' }}>
                      <button type="button" onClick={() => setSelected(order)} aria-label={`View details for order ${order.id}`} title="View order details"
                        style={{ width:28, height:28, borderRadius:4, background:'var(--bg4)', border:'1px solid var(--border)', color:'var(--text2)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}>
                        <Eye aria-hidden="true" size={12} />
                      </button>
                    </td>
                  </motion.tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {paginated.totalPages > 1 && (
          <div style={{ padding:'12px 16px', borderTop:'1px solid var(--border)', display:'flex', justifyContent:'space-between', alignItems:'center', flexWrap:'wrap', gap:10 }}>
            <p style={{ color:'var(--text3)', fontSize:12 }}>Showing {(paginated.page-1)*PER_PAGE+1}–{Math.min(paginated.page*PER_PAGE, paginated.total)} of {paginated.total}</p>
            <div style={{ display:'flex', gap:4 }}>
              <button type="button" onClick={() => setPage(p => Math.max(1,p-1))} disabled={!paginated.hasPrev} aria-label="Previous orders page"
                style={{ width:30, height:30, borderRadius:4, background:'var(--bg3)', border:'1px solid var(--border)', color:'var(--text2)', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', opacity: paginated.hasPrev ? 1 : 0.4 }}>
                <ChevronLeft aria-hidden="true" size={14} />
              </button>
              {(() => {
                const tp = paginated.totalPages;
                const win = 5;
                let start = Math.max(1, paginated.page - Math.floor(win / 2));
                const end = Math.min(tp, start + win - 1);
                start = Math.max(1, end - win + 1);
                const nums = [];
                for (let p = start; p <= end; p++) nums.push(p);
                return nums;
              })().map((p) => (
                <button key={p} type="button" onClick={() => setPage(p)} aria-label={`Orders page ${p}`} aria-current={paginated.page === p ? 'page' : undefined}
                  style={{ width:30, height:30, borderRadius:4, background: paginated.page === p ? 'var(--gold)' : 'var(--bg3)', border:'1px solid var(--border)', color: paginated.page === p ? 'var(--bg)' : 'var(--text2)', cursor:'pointer', fontSize:12 }}>{p}</button>
              ))}
              <button type="button" onClick={() => setPage(p => Math.min(paginated.totalPages,p+1))} disabled={!paginated.hasNext} aria-label="Next orders page"
                style={{ width:30, height:30, borderRadius:4, background:'var(--bg3)', border:'1px solid var(--border)', color:'var(--text2)', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', opacity: paginated.hasNext ? 1 : 0.4 }}>
                <ChevronRight aria-hidden="true" size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 🎯 النافذة المنبثقة (Modal) الذكية الجديدة لعرض الطلبات المتكررة تحت بعضها */}
      <AnimatePresence>
        {showHistoryModal && (
          <>
            <motion.div initial={{ opacity:0 }} animate={{ opacity:1 }} exit={{ opacity:0 }} onClick={() => setShowHistoryModal(false)}
              style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.7)', zIndex:2500, backdropFilter:'blur(4px)' }} />
            <motion.div {...historyDialog.dialogProps} aria-labelledby={historyDialog.titleProps.id}
              initial={{ opacity:0, scale:0.95, y: -20 }} animate={{ opacity:1, scale:1, y:0 }} exit={{ opacity:0, scale:0.95, y: -20 }}
              style={{ position:'fixed', top:'10%', left:'50%', transform:'translateX(-50%)', width:'92%', maxWidth:460, maxHeight:'80vh', overflowY:'auto', background:'var(--bg2)', border:'1px solid var(--border-gold)', borderRadius:12, padding:20, zIndex:2501, boxShadow:'0 20px 50px rgba(0,0,0,0.6)' }}>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', borderBottom:'1px solid var(--border)', paddingBottom:12, marginBottom:16 }}>
                <div>
                  <h3 {...historyDialog.titleProps} style={{ color:'var(--gold)', fontSize:16, fontWeight:600, display:'flex', alignItems:'center', gap:7 }}>
                    <ClipboardList aria-hidden="true" size={16} /> Repeat order history
                  </h3>
                  <p style={{ fontSize:11, color:'var(--text3)', marginTop:2 }}>Phone: {selectedCustomerPhone}</p>
                </div>
                <button type="button" onClick={() => setShowHistoryModal(false)} aria-label="Close repeat order history" style={{ background:'var(--bg3)', border:'1px solid var(--border)', color:'var(--text2)', width:28, height:28, borderRadius:6, cursor:'pointer', fontSize:12 }}>✕</button>
              </div>

              <div style={{ maxHeight: '280px', overflowY: 'auto', marginBottom: 20, paddingRight: 4 }} className="custom-scrollbar">
                {getCustomerPreviousOrders(selectedCustomerPhone).map((prevOrder) => (
                  <div key={prevOrder.id} style={{ background:'rgba(255,255,255,0.02)', padding:12, borderRadius:8, marginBottom:10, border:'1px solid var(--border)' }}>
                    <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:6 }}>
                      <span style={{ color:'var(--gold)', fontWeight:700, fontFamily:'monospace' }}>{prevOrder.id}</span>
                      <span style={{ color:'var(--text3)' }}>{prevOrder.date}</span>
                    </div>
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginTop:4 }}>
                      <span style={{ fontSize:11, padding:'2px 6px', borderRadius:4, background:`${STATUS_COLORS[prevOrder.status]}12`, color:STATUS_COLORS[prevOrder.status], fontWeight:600 }}>{prevOrder.status}</span>
                      <strong style={{ fontSize:12, color:'var(--text1)' }}>{prevOrder.total?.toLocaleString()} EGP</strong>
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ display:'flex', gap:10, direction: 'rtl' }}>
  <a
    href={`https://wa.me/${(() => {
      // 1. تنظيف الرقم من أي رموز أو مسافات
      let cleaned = String(selectedCustomerPhone).replace(/[^0-9]/g, '');

      // 2. لو الرقم مصري عادي بيبدأ بـ 01
      if (cleaned.startsWith('01') && cleaned.length === 11) {
        cleaned = '20' + cleaned.slice(1);
      }
      // 3. لو مكتوب بصفرين دوليين زيادة 0020
      else if (cleaned.startsWith('0020')) {
        cleaned = cleaned.slice(2);
      }
      // 4. لو مكتوب من غير الصفر الأولاني خالص 1xxxx
      else if (cleaned.startsWith('1') && cleaned.length === 10) {
        cleaned = '20' + cleaned;
      }

      return cleaned;
    })()}?text=${encodeURIComponent('شكرًا لثقتك في ZASHM 🎁\nبما إنك طلبت مننا أكتر من مرة، حابين نديك كود خصم خاص بيك تستخدمه على أي أوردر جاي.\nالكود صالح لمدة شهرين.')}`}
    target="_blank"
    rel="noreferrer"
    style={{ flex: 1, background: '#25D366', color: '#fff', textAlign: 'center', padding: '10px', borderRadius: 8, textDecoration: 'none', fontWeight: 600, fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
  >
    <MessageSquare size={15} /> Contact with the discount
  </a>
  <button type="button" onClick={() => setShowHistoryModal(false)} style={{ padding: '10px 16px', background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text1)', cursor: 'pointer', fontSize: 13 }}>Close</button>
</div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Final-status confirmation — Delivered/Cancelled never apply on one click */}
      <AnimatePresence>
        {statusConfirm && (
          <>
            <motion.div initial={{ opacity:0 }} animate={{ opacity:1 }} exit={{ opacity:0 }} onClick={() => { if (!statusSaving) setStatusConfirm(null); }}
              style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.7)', zIndex:2600, backdropFilter:'blur(4px)' }} />
            <motion.div ref={statusDialogRef} role="dialog" aria-modal="true" aria-labelledby="order-status-confirm-title" className="admin-status-confirm-dialog"
              initial={{ opacity:0, scale:0.95, y:'-50%', x:'-50%' }} animate={{ opacity:1, scale:1, y:'-50%', x:'-50%' }} exit={{ opacity:0, scale:0.95, y:'-50%', x:'-50%' }}
              style={{ position:'fixed', top:'50%', left:'50%', width:'92%', maxWidth:420, background:'var(--bg2)', border:'1px solid var(--border-gold)', borderRadius:12, padding:24, zIndex:2601, boxShadow:'0 20px 50px rgba(0,0,0,0.6)' }}>
              <h3 id="order-status-confirm-title" style={{ fontFamily:'var(--font-display)', fontSize:18, marginBottom:10 }}>
                Confirm status change
              </h3>
              <p style={{ fontSize:12, color:'var(--text2)', lineHeight:1.7, marginBottom:18 }}>
                Move <strong style={{ color:'var(--gold)', fontFamily:'monospace' }}>{statusConfirm.order.id}</strong> to{' '}
                <strong style={{ color: STATUS_COLORS[statusConfirm.status] }}>{statusConfirm.status}</strong>?
                {statusConfirm.status === 'Cancelled'
                  ? ' Stock and any coupon usage will be restored.'
                  : ' This is the final fulfilment status.'}
              </p>
              <div className="admin-status-confirm-actions" style={{ display:'flex', gap:10 }}>
                <button type="button" className="admin-status-confirm-yes" onClick={confirmStatusChange} disabled={statusSaving}
                  style={{ flex:1, padding:'10px 14px', borderRadius:6, border:'none', background: STATUS_COLORS[statusConfirm.status], color:'#ffffff', fontSize:12, fontWeight:700, cursor: statusSaving ? 'not-allowed' : 'pointer', opacity: statusSaving ? 0.7 : 1 }}>
                  {statusSaving ? 'Saving…' : `Yes, mark ${statusConfirm.status}`}
                </button>
                <button type="button" className="admin-status-confirm-no" ref={statusKeepRef} onClick={() => setStatusConfirm(null)} disabled={statusSaving}
                  style={{ flex:1, padding:'10px 14px', borderRadius:6, background:'var(--bg3)', border:'1px solid var(--border)', color:'var(--text2)', fontSize:12, cursor: statusSaving ? 'not-allowed' : 'pointer' }}>
                  Keep as is
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* ─── SIDEBAR DETAILED VIEW ─────────────────────────────────────────── */}
      <AnimatePresence>
        {selected && (
          <>
            <motion.div initial={{ opacity:0 }} animate={{ opacity:1 }} exit={{ opacity:0 }} onClick={() => setSelected(null)}
              style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.7)', zIndex:2000, backdropFilter:'blur(4px)' }} />
            <motion.div {...detailsDialog.dialogProps} aria-labelledby={detailsDialog.titleProps.id} className="admin-order-detail-drawer"
              initial={{ opacity:0, x:80 }} animate={{ opacity:1, x:0 }} exit={{ opacity:0, x:80 }}
              style={{ position:'fixed', right:0, top:0, bottom:0, width:'100%', maxWidth:440, background:'var(--bg2)', borderLeft:'1px solid var(--border)', zIndex:2001, overflow:'auto' }}>
              <div style={{ padding:'20px', borderBottom:'1px solid var(--border)', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                <div>
                  <p style={{ fontSize:10, color:'var(--text3)', letterSpacing:2, textTransform:'uppercase', marginBottom:2 }}>Order Details</p>
                  <h2 {...detailsDialog.titleProps} style={{ fontFamily:'var(--font-display)', fontSize:20, color:'var(--gold)' }}>{selected.id}</h2>
                </div>
                <button type="button" onClick={() => setSelected(null)} aria-label="Close order details" style={{ width:32, height:32, borderRadius:6, background:'var(--bg3)', border:'1px solid var(--border)', color:'var(--text2)', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>✕</button>
              </div>

              <div style={{ padding:16 }}>

                {/* 🎯 قـسـم تـتـبـع الـطـلـب الـجـديـد (Tracking Link) */}
                <div style={{ background: 'rgba(212, 175, 55, 0.05)', border: '1px solid rgba(212, 175, 55, 0.2)', borderRadius: 6, padding: 14, marginBottom: 16 }}>
                  <p style={{ fontSize: 11, color: 'var(--gold)', fontWeight: 600, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Link2 aria-hidden="true" size={13} /> Customer Tracking Link
                  </p>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="text"
                      readOnly
                      aria-label="Customer tracking link"
                      value={selected.tracking_url || ''}
                      style={{ flex: 1, padding: '8px 10px', fontSize: 11, background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--text2)', fontFamily: 'monospace' }}
                    />
                    <button
                      type="button" onClick={() => handleCopyLink(selected.tracking_url || '')} disabled={copying || !selected.tracking_url}
                      style={{ padding: '8px 12px', background: copied ? 'var(--gold-dark)' : 'var(--gold)', color: 'var(--bg)', border: 'none', borderRadius: 4, cursor: copying ? 'wait' : 'pointer', opacity: (copying || !selected.tracking_url) ? 0.6 : 1, fontSize: 11, fontWeight: 600, transition: 'all 0.2s', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 4 }}
                    >
                      {copying ? 'Copying…' : copied ? 'Copied!' : 'Copy Link'}
                    </button>
                  </div>
                </div>

                <div style={{ marginBottom:20, overflowX: 'auto', paddingBottom: 8 }}>
                  <p style={{ fontSize:11, color:'var(--text3)', letterSpacing:1, textTransform:'uppercase', marginBottom:12 }}>Status Timeline</p>
                  <div style={{ display:'flex', alignItems:'center', minWidth: 360 }}>
                    {STATUS_FLOW.map((s, i) => {
                      const reached = STATUS_FLOW.indexOf(selected.status) >= i;
                      return (
                        <React.Fragment key={s}>
                          <div style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:4 }}>
                            <div style={{ width:22, height:22, borderRadius:'50%', background: reached ? STATUS_COLORS[s] : 'var(--bg3)', border:`2px solid ${reached ? STATUS_COLORS[s] : 'var(--border)'}`, display:'flex', alignItems:'center', justifyContent:'center' }}>
                              {reached && <span style={{ fontSize:9, color:'white' }}>✓</span>}
                            </div>
                            <p style={{ fontSize:8, color: reached ? STATUS_COLORS[s] : 'var(--text3)', textAlign:'center', whiteSpace:'nowrap' }}>{s}</p>
                          </div>
                          {i < STATUS_FLOW.length-1 && (
                            <div style={{ flex:1, height:2, background: STATUS_FLOW.indexOf(selected.status) > i ? 'var(--gold)' : 'var(--border)', marginBottom:14 }} />
                          )}
                        </React.Fragment>
                      );
                    })}
                  </div>
                </div>

                <div style={{ background:'var(--bg3)', borderRadius:6, padding:12, marginBottom:16 }}>
                  <p style={{ fontSize:11, color:'var(--text3)', marginBottom:10, letterSpacing:1, textTransform:'uppercase' }}>Customer</p>
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap:10 }}>
                    {[
                      ['Name', selected.customer],
                      ['Phone', selected.phone],
                      ['Alternate Phone', selected.phoneAlt || '—'],
                      ['City', selected.city || '—'],
                      ['Email', selected.email||'—'],
                      ['Date', selected.date],
                      ['Address', selected.address]
                    ].map(([k,v]) => (
                      <div key={k} style={{ gridColumn: k === 'Address' ? '1 / -1' : 'auto' }}>
                        <p style={{ fontSize:10, color:'var(--text3)', marginBottom:2 }}>{k}</p>
                        <p style={{ fontSize: 12, color: 'var(--text1)', wordBreak:'break-word' }}>{v}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div style={{ marginBottom:16 }}>
                  <p style={{ fontSize:11, color:'var(--text3)', marginBottom:10, letterSpacing:1, textTransform:'uppercase' }}>Items</p>
                  {selected.items?.map((item, i) => (
                    <div key={i} style={{ display:'flex', gap:10, padding:'10px 0', borderBottom:'1px solid var(--border)' }}>
                      {item.image && <img src={item.image} alt={item.name} style={{ width:44, height:56, objectFit:'cover', borderRadius:3, flexShrink:0 }} />}
                      <div style={{ flex:1, minWidth:0 }}>
                        <p style={{ fontSize:12, fontWeight:500, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{item.name}</p>
                        <p style={{ fontSize:11, color:'var(--text3)' }}>{item.size} · {item.color} · Qty: {item.qty}</p>
                      </div>
                      <p style={{ color:'var(--gold)', fontSize:12, fontWeight:600, flexShrink:0 }}>{item.price?.toLocaleString()} EGP</p>
                    </div>
                  ))}
                </div>

                <div style={{ background:'var(--bg3)', borderRadius:6, padding:14 }}>
                  {selectedBundleSummary?.saving > 0 && (
                    <>
                      <div style={{ display:'flex', justifyContent:'space-between', marginBottom:6 }}>
                        <span style={{ color:'var(--text3)', fontSize:12 }}>Subtotal before bundle</span>
                        <span style={{ fontSize:12 }}>{selectedBundleSummary.originalSubtotal.toLocaleString()} EGP</span>
                      </div>
                      <div style={{ display:'flex', justifyContent:'space-between', marginBottom:6 }}>
                        <span style={{ color:'var(--gold)', fontSize:12 }}>
                          {`Bundle discount${selectedBundleSummary.names.length ? ` (${selectedBundleSummary.names.join(' + ')})` : ''}`}
                        </span>
                        <span style={{ color:'var(--gold)', fontSize:12 }}>−{selectedBundleSummary.saving.toLocaleString()} EGP</span>
                      </div>
                    </>
                  )}
                  <div style={{ display:'flex', justifyContent:'space-between', marginBottom:6 }}>
                    <span style={{ color:'var(--text3)', fontSize:12 }}>Subtotal</span>
                    <span style={{ fontSize:12 }}>{selected.subtotal?.toLocaleString()} EGP</span>
                  </div>
                  {selected.discount > 0 && (
                    <div style={{ display:'flex', justifyContent:'space-between', marginBottom:6 }}>
                      <span style={{ color:'#27ae60', fontSize:12 }}>Discount ({selected.discountCode})</span>
                      <span style={{ color:'#27ae60', fontSize:12 }}>-{selected.discount?.toLocaleString()} EGP</span>
                    </div>
                  )}
                  <div style={{ display:'flex', justifyContent:'space-between', borderTop:'1px solid var(--border)', paddingTop:8 }}>
                    <strong style={{ fontSize:13 }}>Total</strong>
                    <strong style={{ color:'var(--gold)', fontFamily:'var(--font-display)', fontSize:16 }}>{selected.total?.toLocaleString()} EGP</strong>
                  </div>
                </div>

                {canEdit && (
                  <div style={{ marginTop:16 }}>
                    <button type="button" onClick={() => setShowEditModal(true)}
                      style={{ width:'100%', display:'flex', alignItems:'center', justifyContent:'center', gap:7, padding:'10px 14px', marginBottom:16, borderRadius:6, background:'rgba(201,168,76,0.1)', border:'1px solid var(--border-gold)', color:'var(--gold)', cursor:'pointer', fontSize:12, fontWeight:700 }}>
                      <Edit size={13} /> Edit order details
                    </button>
                    <p style={{ fontSize:11, color:'var(--text3)', marginBottom:8, letterSpacing:1, textTransform:'uppercase' }}>Update Status</p>
                    <div className="admin-status-actions" style={{ display:'flex', gap:6, flexWrap:'wrap' }}>
                      {STATUS_FLOW.concat(['Cancelled']).filter(s => s !== selected.status).map(s => (
                        <button key={s} className="admin-status-action" onClick={() => requestStatusChange(selected, s)}
                          style={{ padding:'6px 10px', borderRadius:4, background:`${STATUS_COLORS[s]}1a`, border:`1px solid ${STATUS_COLORS[s]}`, color:STATUS_COLORS[s], cursor:'pointer', fontSize:11, fontWeight:600 }}>
                          → {s}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showEditModal && selected && (
          <OrderEditModal
            key={selected.id}
            order={selected}
            products={products}
            onClose={() => setShowEditModal(false)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── PRODUCTS PANEL ───────────────────────────────────────────────────────────
const PRODUCT_CATEGORIES = [
  'T-Shirts', 'Polo Shirts', 'Shirts', 'Henleys',
  'Pants', 'Jeans', 'Shorts', 'Joggers',
  'Sweatpants', 'Sweatshirts', 'Hoodies', 'Crewnecks',
  'Jackets', 'Coats', 'Blazers', 'Suits', 'Tracksuits',
  'Dresses', 'Skirts', 'Jumpsuits', 'Waistcoats',
  'Vests', 'Baselayers', 'Socks', 'Underwear',
];
const EMPTY_PRODUCT_FORM = {
  name:'', category:'', price:'', salePrice:'', stock:'', sizes:'S,M,L,XL', colors:'Black,White',
  label:'', tags:'', description:'', sku:'', images:[], active:true, variantStock:{}, sizeRanges:{}
};

// The four body windows the owner can publish per size. Order matters: it is
// the visual order of the inputs in the product form.
const SIZE_RANGE_FIELDS = [
  { key: 'minWeight', label: 'Min weight (kg)', min: 30, max: 250, placeholder: '60' },
  { key: 'maxWeight', label: 'Max weight (kg)', min: 30, max: 250, placeholder: '75' },
  { key: 'minHeight', label: 'Min height (cm)', min: 120, max: 230, placeholder: '165' },
  { key: 'maxHeight', label: 'Max height (cm)', min: 120, max: 230, placeholder: '180' },
];

// Parse the comma-separated size/colour inputs (or an already-parsed array).
function parseOptionList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.split(',');
  return [];
}

// Duplicate detection mirrors the API comparison (trim + collapsed whitespace +
// case) so what the form accepts is exactly what the server accepts. The first
// spelling is kept; a repeated size/colour is a validation error, never merged
// silently, because renaming options could orphan variantStock keys.
function normalizeOptionLabel(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function duplicateOptionLabels(values) {
  const seen = new Set();
  const duplicates = [];
  for (const raw of values) {
    const value = String(raw ?? '').trim();
    if (!value) continue;
    const key = normalizeOptionLabel(value);
    if (seen.has(key)) {
      if (!duplicates.includes(key)) duplicates.push(key);
    } else {
      seen.add(key);
    }
  }
  return duplicates;
}

function ProductsPanel({ canEdit, showForm, setShowForm }) {
  const {
    adminProducts, adminProductsLoading, adminProductsLoadStatus, adminProductsError,
    refreshAdminProducts, addProduct, updateProduct, deleteProduct, bulkDeleteProducts,
  } = useStore();
  const products = adminProducts;
  const [editing, setEditing] = useState(null);
  const [showImport, setShowImport] = useState(false);
  const [productToDelete, setProductToDelete] = useState(null);
  const [confirmBulk, setConfirmBulk] = useState(null);
  const [savingProduct, setSavingProduct] = useState(false);
  const [deletingProduct, setDeletingProduct] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [page, setPage] = useState(1);
  const formDialog = useAdminDialog({ open: showForm, onClose: () => handleCancel(), disabled: savingProduct });
  const importDialog = useAdminDialog({ open: showImport && !showForm, onClose: () => setShowImport(false) });
  const singleDeleteDialog = useAdminDialog({ open: Boolean(productToDelete), onClose: () => { if (!deletingProduct) setProductToDelete(null); }, disabled: deletingProduct });
  const bulkDeleteDialog = useAdminDialog({ open: confirmBulk !== null, onClose: () => { if (!deletingProduct) setConfirmBulk(null); }, disabled: deletingProduct });

  // تتبّع الصور المرفوعة خلال الجلسة الحالية فقط (مسارات داخل bucket products)
  // حتى يمكن حذف ملفاتها الفعلية من Storage عند الحذف/الإلغاء دون لمس صور محفوظة.
  const tempUploadsRef = useRef(new Set());
  const cancelInFlightRef = useRef(false);

  // H-01: the admin panel must read the full rows from /api/admin/products,
  // never the public view (which hides inactive rows and `tags`).
  useEffect(() => {
    refreshAdminProducts();
  }, [refreshAdminProducts]);

  const [form, setForm] = useState(EMPTY_PRODUCT_FORM);
  const [formErrors, setFormErrors] = useState({});
  // Re-adding a previously removed size/colour must not silently make its old
  // variantStock units sellable again. We remember which keys were orphaned when
  // the form opened and require an explicit confirmation before saving a set of
  // declared options that would revive any of them.
  const orphanBaselineRef = useRef([]);
  const [restoreAck, setRestoreAck] = useState('');
  const PER_PAGE = 16;

  const filtered = products.filter(p => !search || p.name.toLowerCase().includes(search.toLowerCase()) || p.sku?.includes(search) || p.category.toLowerCase().includes(search.toLowerCase()));
  const paginated = paginate(filtered, page, PER_PAGE);

  // تسجيل مسارات الصور الجديدة المرفوعة للسيرفر أثناء هذه الجلسة. لا نحذف أي
  // مسار من المجموعة عند إزالة الصورة من النموذج: يُترك ليتولّى الأب تنظيفه
  // (عند الإلغاء لكل ما رُفع في الجلسة، وعند الحفظ لما لم يعد مرجّحاً).
  const trackTempUploads = (prevImages, prevGuide, nextImages, nextGuide) => {
    (nextImages || []).forEach(u => {
      const ph = storagePathFromUrl(u);
      const alreadyKnown = (prevImages || []).includes(u) || (prevGuide && prevGuide === u);
      if (ph && !alreadyKnown) tempUploadsRef.current.add(ph);
    });
    if (nextGuide && nextGuide !== prevGuide) {
      const ph = storagePathFromUrl(nextGuide);
      if (ph) tempUploadsRef.current.add(ph);
    }
  };

  const update = (k, v) => {
    if ((k === 'images' || k === 'sizeGuide') && !showForm) return;
    setForm(f => {
      if (k === 'images') trackTempUploads(f.images, f.sizeGuide, v, f.sizeGuide);
      if (k === 'sizeGuide') trackTempUploads(f.images, f.sizeGuide, f.images, v);
      const next = { ...f, [k]: v };
      // Adding, removing or editing a size/colour changes the declared
      // combinations, so the stock total must follow immediately. This is what
      // keeps the saved payload from carrying a stale total after a deletion.
      if (k === 'sizes' || k === 'colors') {
        const sizes = uniqueDeclaredOptions(parseOptionList(next.sizes));
        const colors = uniqueDeclaredOptions(parseOptionList(next.colors));
        if (sizes.length > 0 && colors.length > 0) {
          next.stock = declaredVariantStockTotal(next.variantStock || {}, sizes, colors);
        }
      }
      return next;
    });
    setFormErrors(e => ({ ...e, [k]: null }));
  };

  // إلغاء فتح المنتج: يقفل الـ drawer بأمان وينظف أي صور مؤقتة من Storage
  // (أفضل مجهود — أي فشل يظهر تنبيه فقط ولا يكسر الواجهة أبداً).
  const handleCancel = async () => {
    // Escape, backdrop click or Cancel must not clear tempUploadsRef while a
    // save is in flight: that would delete images the product is about to
    // reference (or skip cleanup of images it will never reference).
    if (savingProduct || cancelInFlightRef.current) return;
    cancelInFlightRef.current = true;

    const pending = Array.from(tempUploadsRef.current);
    tempUploadsRef.current = new Set();

    setEditing(null);
    setShowForm(false);
    setForm({ ...EMPTY_PRODUCT_FORM });
    setFormErrors({});
    orphanBaselineRef.current = [];
    setRestoreAck('');

    try {
      if (pending.length) {
        const failedPaths = [];
        const sharedPaths = [];
        await Promise.all(pending.map(async (path) => {
          try {
            const result = await deleteStorageFile(path);
            failedPaths.push(...(result?.cleanup?.failed || []));
            sharedPaths.push(...(result?.cleanup?.shared || []));
          } catch (err) {
            console.error('Cancel cleanup delete failed:', err && err.message);
            const cleanup = err?.payload?.cleanup;
            failedPaths.push(...(cleanup?.failed || []));
            sharedPaths.push(...(cleanup?.shared || []));
            if (!cleanup?.failed?.length && !cleanup?.shared?.length) failedPaths.push(path);
          }
        }));
        if (failedPaths.length || sharedPaths.length) {
          const parts = [];
          if (failedPaths.length) parts.push(`Could not delete: ${cleanupPathSummary(failedPaths)}`);
          if (sharedPaths.length) parts.push(`Shared images kept: ${cleanupPathSummary(sharedPaths)}`);
          toast.error(`Editor closed. ${parts.join(' — ')}`);
        }
      }
    } finally {
      cancelInFlightRef.current = false;
    }
  };

  // حذف منتج واحد: يُغلق المودال أولاً ثم ينفذ الحذف، ويعرض نتيجة دقيقة
  // (ناجح بالكامل، أو ناجح مع فشل تنظيف بعض الصور).
  const confirmSingleDelete = async () => {
    const target = productToDelete;
    if (!target || !target.id || deletingProduct) return;
    setDeletingProduct(true);
    setProductToDelete(null);
    try {
      const payload = await deleteProduct(target.id);
      const failed = [
        ...((payload && payload.cleanup && payload.cleanup.failed) || []),
        ...((payload && payload.cleanup && payload.cleanup.reviewPhotosFailed) || []),
      ];
      const shared = (payload && payload.cleanup && payload.cleanup.shared) || [];
      if (failed.length) {
        toast.error(`Product deleted, but these images could not be cleaned up: ${cleanupPathSummary(failed)}. Try again later.`);
      } else if (shared.length) {
        toast.error(`Product deleted; shared images kept: ${cleanupPathSummary(shared)}.`);
      } else {
        toast.success('Product deleted.');
      }
    } catch (err) {
      console.error('confirmSingleDelete failed:', err && err.message);
      toast.error('Could not delete product. Please try again.');
    } finally {
      setDeletingProduct(false);
    }
  };

  // حذف جماعي: نفس القواعد، بنتيجة دقيقة لكل عملية.
  const confirmBulkDelete = async () => {
    const ids = [...selected];
    if (!ids.length || deletingProduct) return;
    setDeletingProduct(true);
    clearSelect();
    setConfirmBulk(null);
    try {
      const payload = await bulkDeleteProducts(ids);
      const failed = [
        ...((payload && payload.cleanup && payload.cleanup.failed) || []),
        ...((payload && payload.cleanup && payload.cleanup.reviewPhotosFailed) || []),
      ];
      const shared = (payload && payload.cleanup && payload.cleanup.shared) || [];
      if (failed.length) {
        toast.error(`Products deleted, but these images could not be cleaned up: ${cleanupPathSummary(failed)}. Try again later.`);
      } else if (shared.length) {
        toast.error(`Products deleted; shared images kept: ${cleanupPathSummary(shared)}.`);
      } else {
        toast.success('Products deleted.');
      }
    } catch (err) {
      console.error('confirmBulkDelete failed:', err && err.message);
      toast.error('Could not delete products. Please try again.');
    } finally {
      setDeletingProduct(false);
    }
  };

  const openNew = () => {
    setEditing(null);
    setForm({ ...EMPTY_PRODUCT_FORM });
    setFormErrors({});
    orphanBaselineRef.current = [];
    setRestoreAck('');
    tempUploadsRef.current = new Set();
    cancelInFlightRef.current = false;
    setShowForm(true);
  };

  const openEdit = (p) => {
    setEditing(p);
    const editSizes = Array.isArray(p.sizes) ? p.sizes : (p.sizes || '');
    const editColors = Array.isArray(p.colors) ? p.colors : (p.colors || '');
    const editVariantStock = p.variantStock || {};
    const editSizeList = uniqueDeclaredOptions(parseOptionList(editSizes));
    const editColorList = uniqueDeclaredOptions(parseOptionList(editColors));
    // Never show a stale global counter: for a variant product the declared
    // combinations are the stock. Opening the form does not write anything.
    const declaredTotal = editSizeList.length > 0 && editColorList.length > 0
      ? declaredVariantStockTotal(editVariantStock, editSizeList, editColorList)
      : null;
    // Snapshot the combinations that are historical/orphaned right now. If the
    // admin later re-adds one, those units only become sellable after consent.
    orphanBaselineRef.current = orphanedVariantStock({
      variantStock: editVariantStock,
      sizes: editSizeList,
      colors: editColorList,
    }).filter(o => Number(o.qty) > 0).map(o => o.key);
    setRestoreAck('');
    setForm({
      ...p,
      salePrice: p.salePrice || '',
      sizes: editSizes,
      colors: editColors,
      variantStock: editVariantStock,
      stock: declaredTotal === null ? p.stock : declaredTotal,

      label: p.label || '',
      tags: p.tags || '',
      sizeRanges: sanitizeSizeRanges(p.sizeRanges, editSizeList)
    });
    setFormErrors({});
    tempUploadsRef.current = new Set();
    cancelInFlightRef.current = false;
    setShowForm(true);
  };

  const handleSave = async () => {
    if (savingProduct) return;
    if (!form.name || form.name.trim() === '') {
      toast.error('⚠️ Please enter the product name before saving.');
      return;
    }

    if (!form.category || form.category.trim() === '') {
      toast.error('⚠️ Please choose or type a category first.');
      return;
    }

    const parsedPrice = parseFloat(form.price);
    if (!form.price || isNaN(parsedPrice) || parsedPrice <= 0) {
      toast.error('⚠️ Please enter a valid product price (greater than zero).');
      return;
    }

    if (!form.images || !Array.isArray(form.images) || form.images.length === 0 || form.images[0]?.trim() === '') {
      toast.error('⚠️ Please upload at least one product image before adding it.');
      return;
    }

    const rawSizes = parseOptionList(form.sizes).map(s => String(s ?? '').trim()).filter(Boolean);
    const rawColors = parseOptionList(form.colors).map(c => String(c ?? '').trim()).filter(Boolean);

    const duplicateSizes = duplicateOptionLabels(rawSizes);
    const duplicateColors = duplicateOptionLabels(rawColors);
    if (duplicateSizes.length > 0 || duplicateColors.length > 0) {
      const parts = [];
      if (duplicateSizes.length) parts.push(`size${duplicateSizes.length === 1 ? '' : 's'}: ${duplicateSizes.join(', ')}`);
      if (duplicateColors.length) parts.push(`colour${duplicateColors.length === 1 ? '' : 's'}: ${duplicateColors.join(', ')}`);
      toast.error(`⚠️ Duplicate ${parts.join(' · ')}. Each size and colour can appear only once.`);
      return;
    }

    // Duplicates are rejected above; the unique lists are what get saved.
    const cleanSizes = uniqueDeclaredOptions(rawSizes);
    const cleanColors = uniqueDeclaredOptions(rawColors);

    // Re-adding an old size/colour revives historical variantStock units. That
    // is a stock decision, not an automatic side effect: require the explicit
    // confirmation shown in the matrix before saving such a change.
    const revivedKeys = (orphanBaselineRef.current || []).filter((key) =>
      cleanSizes.some((size) => cleanColors.some((color) => `${size}-${color}` === key))
      && Number((form.variantStock || {})[key]) > 0
    );
    if (revivedKeys.length > 0 && restoreAck !== revivedKeys.join('|')) {
      toast.error(`⚠️ Re-adding these options revives ${revivedKeys.length} historical stock unit${revivedKeys.length === 1 ? '' : 's'}. Confirm in the stock matrix first.`);
      return;
    }

    const rawSalePrice = form.salePrice === '' || form.salePrice === null || form.salePrice === undefined ? null : parseFloat(form.salePrice);
    if (rawSalePrice !== null && Number.isFinite(rawSalePrice) && rawSalePrice >= parsedPrice) {
      toast.error('The sale price must be lower than the original price.');
      return;
    }

    // Size finder windows: an inverted pair is almost always a typo, so it is
    // blocked with a precise message instead of being silently swapped. Only
    // the sizes still declared are checked — a window kept for a removed size
    // has no field on screen, so it must never block the save.
    const rangeProblems = sizeRangeProblems(form.sizeRanges, cleanSizes);
    if (rangeProblems.length > 0) {
      toast.error(`⚠️ ${rangeProblems[0]}. Check the size finder windows.`);
      return;
    }

    // products.stock is the declared size × colour total. The API recomputes it
    // again, so this is only for an immediate, consistent payload.
    const declaredStock = cleanSizes.length > 0 && cleanColors.length > 0
      ? declaredVariantStockTotal(form.variantStock || {}, cleanSizes, cleanColors)
      : null;

    // Only windows for sizes that still exist are stored; a removed size must
    // not leave a stale range behind.
    const cleanRanges = sanitizeSizeRanges(form.sizeRanges, cleanSizes);
    const sizeRanges = Object.fromEntries(
      Object.entries(cleanRanges).filter(([size]) => cleanSizes.includes(size))
    );

    const productData = {
      name: form.name,
      category: form.category,
      price: parsedPrice,
      // Rule: 0 / empty / invalid sale price means "no discount" → store null.
      salePrice: rawSalePrice !== null && Number.isFinite(rawSalePrice) && rawSalePrice > 0 ? rawSalePrice : null,
      description: form.description,
      stock: declaredStock === null ? parseInt(form.stock || 0) : declaredStock,
      variantStock: form.variantStock || {},
      sku: form.sku || '',
      colors: cleanColors,
      sizes: cleanSizes,
      images: form.images,
      image: form.images[0] || '',
      sizeGuide: form.sizeGuide || null,
      sizeRanges,
      label: form.label || '',
      tags: form.tags || '',
      active: form.active !== undefined ? form.active : true
    };

    setSavingProduct(true);
    try {
      let saveResult;
      if (editing && editing.id) {
        saveResult = await updateProduct(editing.id, productData);
      } else {
        saveResult = await addProduct(productData);
      }

      const finalPaths = new Set();
      (productData.images || []).forEach(u => { const ph = storagePathFromUrl(u); if (ph) finalPaths.add(ph); });
      const guidePh = storagePathFromUrl(productData.sizeGuide || '');
      if (guidePh) finalPaths.add(guidePh);

      const orphanedUploads = [...tempUploadsRef.current].filter(path => !finalPaths.has(path));
      const tempCleanupFailedPaths = [];
      const tempCleanupSharedPaths = [];
      const tempCleanupResults = await Promise.all(orphanedUploads.map(async (path) => {
        try {
          return await deleteStorageFile(path);
        } catch (err) {
          console.error('Save cleanup delete failed:', err && err.message);
          const cleanup = err?.payload?.cleanup;
          if (cleanup?.failed?.length) tempCleanupFailedPaths.push(...cleanup.failed);
          if (cleanup?.shared?.length) tempCleanupSharedPaths.push(...cleanup.shared);
          if (!cleanup?.failed?.length && !cleanup?.shared?.length) tempCleanupFailedPaths.push(path);
          return null;
        }
      }));
      tempCleanupResults.forEach(result => {
        tempCleanupFailedPaths.push(...(result?.cleanup?.failed || []));
        tempCleanupSharedPaths.push(...(result?.cleanup?.shared || []));
      });

      const savedImageCleanup = saveResult?.cleanup || {};
      const failedImagePaths = [...(savedImageCleanup.failed || []), ...tempCleanupFailedPaths];
      const sharedImagePaths = [...(savedImageCleanup.shared || []), ...tempCleanupSharedPaths];
      if (saveResult?.warnings?.sizeRanges) {
        // Honest failure: the product saved, but the size windows did not,
        // because the database column is not migrated yet.
        toast.error('Product saved, but the size finder windows were not stored. Apply supabase/product_size_ranges.sql, then save again.');
      } else if (failedImagePaths.length) {
        toast.error(`Product saved, but these images could not be deleted: ${cleanupPathSummary(failedImagePaths)}. Check storage and try again later.`);
      } else if (sharedImagePaths.length) {
        toast.error(`Product saved; shared images kept: ${cleanupPathSummary(sharedImagePaths)}.`);
      } else if (editing && editing.id) {
        toast.success('Product updated and stock synced successfully! 🔄');
      } else {
        toast.success('New product added to the store successfully! 🚀');
      }

      tempUploadsRef.current = new Set();
      orphanBaselineRef.current = [];
      setRestoreAck('');
      if (form._isAddingNewCat) update('_isAddingNewCat', false);
      setShowForm(false);
    } catch (err) {
      console.error('[HandleSave Error]:', err);
      toast.error('Database connection error. Please try again.');
    } finally {
      setSavingProduct(false);
    }
  };

  const toggleSelect = (id) => {
    if (!canEdit) return;
    setSelected(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  };
  const selectAll = () => { if (canEdit) setSelected(new Set(paginated.items.map(p => p.id))); };
  const clearSelect = () => setSelected(new Set());

  return (
    <div>
      <div style={{ display:'flex', gap:10, marginBottom:16, flexWrap:'wrap', alignItems:'center' }}>
        <div style={{ position:'relative', flex:1, minWidth:200 }}>
          <Search size={13} style={{ position:'absolute', left:12, top:'50%', transform:'translateY(-50%)', color:'var(--text3)' }} />
          <input value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} placeholder="Search products..." style={{ width:'100%', paddingLeft:34 }} />
        </div>
        <div style={{ display:'flex', gap:6, width: '100%', justifyContent:'flex-end', flexWrap:'wrap' }}>
          {canEdit && selected.size > 0 && (
            <button
              type="button" onClick={() => setConfirmBulk(selected.size)}
              style={{ display:'flex', gap:6, alignItems:'center', padding:'8px 14px', background:'rgba(192,57,43,0.1)', border:'1px solid rgba(192,57,43,0.3)', color:'var(--red)', borderRadius:6, cursor:'pointer', fontSize:12, transition:'all 0.2s ease-in-out' }}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(192,57,43,0.2)'; e.currentTarget.style.borderColor = 'var(--red)'; e.currentTarget.style.color = '#f07171'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(192,57,43,0.1)'; e.currentTarget.style.borderColor = 'rgba(192,57,43,0.3)'; e.currentTarget.style.color = 'var(--red)'; }}
            >
              <Trash2 size={13} /> Delete {selected.size}
            </button>
          )}
          {canEdit && <>
            <button type="button" onClick={() => setShowImport(true)}
              style={{ display:'flex', gap:6, alignItems:'center', padding:'8px 14px', background:'var(--bg3)', border:'1px solid var(--border)', color:'var(--text2)', borderRadius:6, cursor:'pointer', fontSize:12 }}>
              <Upload aria-hidden="true" size={13} /> Import
            </button>
            <button type="button" className="gold-btn" style={{ display:'flex', alignItems:'center', gap:8, padding:'8px 16px' }} onClick={openNew}>
              <Plus size={14} /> Add Product
            </button>
          </>}
        </div>
      </div>

      {adminProductsLoadStatus === 'error' && (
        <div style={{ marginBottom:16, border:'1px solid rgba(231,76,60,0.35)', background:'rgba(231,76,60,0.07)', borderRadius:8, padding:'10px 14px', display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap' }}>
          <p style={{ fontSize:12, color:'#e74c3c', display:'flex', alignItems:'center', gap:6 }}>
            <AlertCircle size={14} /> Could not load products — {adminProductsError}
          </p>
          <button type="button" onClick={refreshAdminProducts} style={{ padding:'5px 12px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:11 }}>
            Retry
          </button>
        </div>
      )}

      {adminProductsLoading && products.length === 0 && (
        <p style={{ fontSize:12, color:'var(--text3)', marginBottom:12 }}>Loading products…</p>
      )}

      {paginated.items.length > 0 && (
        <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:12 }}>
          <label style={{ display:'flex', gap:6, alignItems:'center', cursor:'pointer', fontSize:12, color:'var(--text3)' }}>
            <input type="checkbox" checked={selected.size === paginated.items.length && paginated.items.length > 0}
              onChange={e => e.target.checked ? selectAll() : clearSelect()} disabled={!canEdit}
              aria-label="Select all products on this page" style={{ accentColor:'var(--gold)' }} />
            Select all
          </label>
          <span style={{ color:'var(--text3)', fontSize:12 }}>{filtered.length} total</span>
        </div>
      )}

      {paginated.items.length === 0 && adminProductsLoadStatus !== 'error' && !adminProductsLoading && (
        <div style={{ background:'var(--surface)', border:'1px solid var(--border)', borderRadius:10 }}>
          <DashEmpty
            icon={Package}
            title={search ? 'No matching products' : 'No products yet'}
            hint={search ? 'Try another search term.' : 'Start by adding your first product.'}
            action={(!search && canEdit) ? (
              <button className="gold-btn" style={{ marginTop:12, display:'inline-flex', alignItems:'center', gap:8, padding:'8px 16px' }} onClick={openNew}>
                <Plus size={14} /> Add product
              </button>
            ) : null}
          />
        </div>
      )}

      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(140px, 1fr))', gap:12 }}>
        {paginated.items.map(p => (
          <motion.div key={p.id} initial={{ opacity:0, scale:0.97 }} animate={{ opacity:1, scale:1 }}
            className={`admin-product-card${selected.has(p.id) ? ' is-selected' : ''}`}
            onClick={() => toggleSelect(p.id)}
            style={{ background:'var(--surface)', border:`2px solid ${selected.has(p.id) ? 'var(--gold)' : 'var(--border)'}`, borderRadius:6, overflow:'hidden', transition:'border-color 0.15s', position:'relative' }}>
            <div style={{ position:'absolute', top:8, left:8, zIndex:3 }} onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggleSelect(p.id)} disabled={!canEdit}
                aria-label={`Select ${p.name}`}
                style={{ accentColor:'var(--gold)', width:16, height:16, cursor:'pointer' }} />
            </div>

            <div style={{ position:'relative', aspectRatio:'3/4', overflow:'hidden' }} className="product-card-img-wrapper">
              <img src={p.images?.[0]} alt={p.name} loading="lazy" style={{ width:'100%', height:'100%', objectFit:'cover' }} />
              {p.stock <= 5 && (
                <div style={{ position:'absolute', top:8, right:8, background: p.stock === 0 ? 'var(--red)' : '#f39c12', color:'white', fontSize:9, fontWeight:700, padding:'2px 6px', borderRadius:2 }}>
                  {p.stock === 0 ? 'OUT' : `${p.stock} left`}
                </div>
              )}
              {p.active === false && (
                <div style={{ position:'absolute', top: p.stock <= 5 ? 34 : 8, right:8, background:'rgba(80,80,80,0.92)', color:'white', fontSize:9, fontWeight:700, padding:'2px 6px', borderRadius:2 }}>
                  INACTIVE
                </div>
              )}

              {canEdit && (
                <div className="admin-product-actions">
                  <button type="button" aria-label={`Edit ${p.name}`} onClick={(e) => { e.stopPropagation(); openEdit(p); }} style={{ width:32, height:32, borderRadius:'50%', background:'var(--gold)', border:'none', color:'#000000', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}><Edit size={12} /></button>
                  <button
                    type="button"
                    aria-label={`Delete ${p.name}`}
                    onClick={(e) => { e.stopPropagation(); setProductToDelete(p); }}
                    style={{ width:32, height:32, borderRadius:'50%', background:'#111111', border:'1px solid #333333', color:'#ffffff', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', transition:'all 0.2s' }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(192,57,43,0.2)'; e.currentTarget.style.borderColor = 'var(--red)'; e.currentTarget.style.color = '#f07171'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = '#111111'; e.currentTarget.style.borderColor = '#333333'; e.currentTarget.style.color = '#ffffff'; }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              )}
            </div>
            <div style={{ padding:'10px' }}>
              <p style={{ fontSize:10, color:'var(--text3)', marginBottom:2, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{p.category}</p>
              <p style={{ fontSize:12, fontWeight:600, marginBottom:4, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{p.name}</p>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', flexWrap:'wrap' }}>
                <span style={{ color:'var(--gold)', fontSize:11, fontWeight:600 }}>{effectivePrice(p).toLocaleString()} EGP</span>
                <span style={{ fontSize:9, color: p.stock > 5 ? '#27ae60' : p.stock > 0 ? '#f39c12' : 'var(--red)', fontWeight:500 }}>Qty: {p.stock}</span>
              </div>
            </div>
          </motion.div>
        ))}
      </div>

      {paginated.totalPages > 1 && (
        <div style={{ display:'flex', justifyContent:'center', gap:8, marginTop:24 }}>
          <button type="button" onClick={() => setPage(p => Math.max(1,p-1))} disabled={!paginated.hasPrev} aria-label="Previous products page"
            style={{ padding:'6px 12px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:12, opacity: paginated.hasPrev ? 1 : 0.4 }}>← Prev</button>
          <span style={{ padding:'6px 8px', fontSize:12, color:'var(--text2)' }}>{page} / {paginated.totalPages}</span>
          <button type="button" onClick={() => setPage(p => Math.min(paginated.totalPages,p+1))} disabled={!paginated.hasNext} aria-label="Next products page"
            style={{ padding:'6px 12px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:12, opacity: paginated.hasNext ? 1 : 0.4 }}>Next →</button>
        </div>
      )}

      {showForm && (
          <>
            <div onClick={() => { if (!savingProduct) handleCancel(); }}
              style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.7)', zIndex:2000 }} />
            <div {...formDialog.dialogProps} aria-labelledby={formDialog.titleProps.id}
              style={{ position:'fixed', right:0, top:0, bottom:0, width:'100%', maxWidth:520, background:'var(--bg2)', borderLeft:'1px solid var(--border)', zIndex:2001, display:'flex', flexDirection:'column', overflow:'hidden' }}>
              <div style={{ padding:'16px 20px', borderBottom:'1px solid var(--border)', display:'flex', justifyContent:'space-between', alignItems:'center', flexShrink:0 }}>
                <h2 {...formDialog.titleProps} style={{ fontFamily:'var(--font-display)', fontSize:20 }}>{editing ? 'Edit Product' : 'New Product'}</h2>
                <button type="button" onClick={handleCancel} disabled={savingProduct} aria-label="Close product editor" style={{ color:'var(--text3)', background:'none', border:'none', cursor:savingProduct ? 'default' : 'pointer', fontSize:20 }}>✕</button>
              </div>
              <div style={{ flex:1, overflowY:'auto', padding:'16px' }}>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 12, marginBottom: 12 }}>
                  <div>
                    <label style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, letterSpacing: 1, textTransform: 'uppercase' }}>Product Name *</label>
                    <input type="text" required value={form.name || ''} onChange={e => update('name', e.target.value)} placeholder="e.g., Basic T-Shirt" style={{ width: '100%', padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, letterSpacing: 1, textTransform: 'uppercase' }}>SKU / Code</label>
                    <input type="text" value={form.sku || ''} onChange={e => update('sku', e.target.value)} placeholder="TSH-BSC-01" style={{ width: '100%', padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }} />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 12, marginBottom: 12 }}>
                  <div>
                    <label style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, letterSpacing: 1, textTransform: 'uppercase' }}>Category *</label>
                    {form._isAddingNewCat ? (
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input
                          type="text" required value={form.category || ''} onChange={e => update('category', e.target.value)} placeholder="Write new category name..."
                          style={{ flex: 1, padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}
                        />
                        <button
                          type="button" onClick={() => { update('_isAddingNewCat', false); update('category', ''); }}
                          style={{ padding: '0 12px', background: 'none', border: '1px solid var(--border)', color: 'var(--text3)', borderRadius: 4, cursor: 'pointer', fontSize: 11 }}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <select
                        required value={form.category || ''}
                        onChange={e => {
                          if (e.target.value === '___NEW_CAT___') {
                            update('_isAddingNewCat', true); update('category', '');
                          } else {
                            update('category', e.target.value);
                          }
                        }}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: form.category ? 'var(--text)' : 'var(--text3)', cursor: 'pointer', height: '37px' }}
                      >
                        <option value="">Select a category</option>
                        {(() => {
                          const existing = Array.isArray(products) ? [...new Set(products.map(p => p.category).filter(Boolean))] : [];
                          const all = [...new Set([...PRODUCT_CATEGORIES, ...existing])];
                          return all.map(cat => <option key={cat} value={cat}>{cat}</option>);
                        })()}
                        <option value="___NEW_CAT___" style={{ color: 'var(--gold)', fontWeight: '600' }}>+ Add New Category</option>
                      </select>
                    )}
                  </div>

                  <div>
                    <label style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, letterSpacing: 1, textTransform: 'uppercase' }}>Tags / Collection</label>
                    <input type="text" value={form.tags || ''} onChange={e => update('tags', e.target.value)} placeholder="Summer26, Cotton" style={{ width: '100%', padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: 10, color: 'var(--text3)', display:'flex', alignItems:'center', gap:5, marginBottom: 5, letterSpacing: 1, textTransform: 'uppercase' }}><Tag aria-hidden="true" size={11} /> Product Label (Filter)</label>
                    <select
                      value={form.label || ''} onChange={e => update('label', e.target.value)}
                      style={{ width: '100%', padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: form.label ? 'var(--gold)' : 'var(--text)', cursor: 'pointer', height: '37px' }}
                    >
                      <option value="">None (Standard)</option>
                      <option value="New Arrival">New Arrival</option>
                      <option value="Best Seller">Best Seller</option>
                      <option value="Featured">Featured</option>
                      <option value="Limited Edition">Limited Edition</option>
                    </select>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: form.salePrice && form.price && Number(form.salePrice) >= Number(form.price) ? 6 : 12 }}>
                  <div>
                    <label style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, letterSpacing: 1, textTransform: 'uppercase' }}>Price (EGP) *</label>
                    <input type="number" required min="0" value={form.price || ''} onChange={e => update('price', Number(e.target.value) || 0)} placeholder="700" style={{ width: '100%', padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, letterSpacing: 1, textTransform: 'uppercase' }}>Sale Price</label>
                    <input type="number" min="0" value={form.salePrice ?? ''} onChange={e => update('salePrice', e.target.value === '' ? null : Number(e.target.value))} placeholder="500" style={{ width: '100%', padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }} />
                  </div>
                </div>

                {form.salePrice && form.price && Number(form.salePrice) >= Number(form.price) && (
                  <p style={{ color: '#ef4444', fontSize: 11, marginTop: 0, marginBottom: 12 }}>* The sale price cannot be higher than the original price.</p>
                )}

                <div style={{ display:'grid', gridTemplateColumns:'1fr', gap:12, marginTop:12 }}>
                  <div>
                    <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, letterSpacing:1, textTransform:'uppercase' }}>Sizes (comma-separated)</label>
                    <input value={form.sizes||''} onChange={e => update('sizes', e.target.value)} placeholder="S,M,L,XL" style={{ width:'100%', padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }} />
                    {duplicateOptionLabels(parseOptionList(form.sizes)).length > 0 && (
                      <p role="alert" style={{ color:'var(--red)', fontSize:11, margin:'6px 0 0' }}>
                        Duplicate size: {duplicateOptionLabels(parseOptionList(form.sizes)).join(', ')} — each size can appear only once.
                      </p>
                    )}
                  </div>
                  <div>
                    <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, letterSpacing:1, textTransform:'uppercase' }}>Colors (comma-separated)</label>
                    <input value={form.colors||''} onChange={e => update('colors', e.target.value)} placeholder="Black,White" style={{ width:'100%', padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }} />
                    {duplicateOptionLabels(parseOptionList(form.colors)).length > 0 && (
                      <p role="alert" style={{ color:'var(--red)', fontSize:11, margin:'6px 0 0' }}>
                        Duplicate colour: {duplicateOptionLabels(parseOptionList(form.colors)).join(', ')} — each colour can appear only once.
                      </p>
                    )}
                    <div aria-label="Color previews" style={{ display:'flex', flexWrap:'wrap', gap:10, marginTop:9 }}>
                      {uniqueDeclaredOptions(parseOptionList(form.colors))
                        .map((color, index) => (
                          <span key={`${color}-${index}`} style={{ display:'inline-flex', alignItems:'center', gap:6, color:'var(--text2)', fontSize:11 }}>
                            <span aria-hidden="true" style={{ width:16, height:16, borderRadius:'50%', background:getColorSwatch(color), border:'1px solid rgba(255,255,255,0.35)', display:'inline-block' }} />
                            {color}
                          </span>
                        ))}
                    </div>
                  </div>
                </div>

                <div style={{ marginTop:16, padding:12, background:'var(--bg3)', borderRadius:6, border:'1px solid var(--border)' }}>
                  <label style={{ fontSize:11, color:'var(--gold)', display:'block', marginBottom:6, letterSpacing:1, textTransform:'uppercase', fontWeight:600 }}>📏 Size finder windows</label>
                  <p style={{ fontSize:11, color:'var(--text3)', margin:'0 0 12px', lineHeight:1.6 }}>
                    The height and weight each size is made for. The storefront picks the nearest size for the customer. Leave a field blank to ignore it.
                  </p>
                  {(() => {
                    const rangeSizes = uniqueDeclaredOptions(parseOptionList(form.sizes));
                    if (rangeSizes.length === 0) {
                      return <p style={{ fontSize:11, color:'var(--text3)', margin:0 }}>Add sizes above first.</p>;
                    }
                    const ranges = form.sizeRanges || {};
                    const missing = rangeSizes.filter(size => {
                      const range = ranges[size];
                      return !range || !['minWeight','maxWeight','minHeight','maxHeight'].some(key => range[key] !== null && range[key] !== undefined && range[key] !== '');
                    });
                    const setField = (size, key, raw) => {
                      const current = ranges[size] || {};
                      const next = { ...ranges, [size]: { ...current, [key]: raw === '' ? null : Number(raw) } };
                      update('sizeRanges', next);
                    };
                    const clearSize = (size) => {
                      const next = { ...ranges };
                      delete next[size];
                      update('sizeRanges', next);
                    };
                    return (
                      <>
                        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(200px, 1fr))', gap:10 }}>
                          {rangeSizes.map(size => {
                            const range = ranges[size] || {};
                            const hasValues = ['minWeight','maxWeight','minHeight','maxHeight'].some(key => range[key] !== null && range[key] !== undefined && range[key] !== '');
                            return (
                              <div key={size} style={{ padding:10, border:'1px solid var(--border)', borderRadius:6, background:'var(--surface)' }}>
                                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:8 }}>
                                  <span style={{ fontSize:12, fontWeight:700, color:'var(--text)', letterSpacing:1 }}>{size}</span>
                                  {hasValues && (
                                    <button type="button" onClick={() => clearSize(size)} style={{ padding:'2px 8px', minHeight:28, background:'none', border:'1px solid var(--border)', borderRadius:4, color:'var(--text3)', fontSize:10, letterSpacing:1, textTransform:'uppercase', cursor:'pointer' }}>
                                      Clear
                                    </button>
                                  )}
                                </div>
                                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8 }}>
                                  {SIZE_RANGE_FIELDS.map(field => (
                                    <label key={field.key} style={{ display:'grid', gap:4, fontSize:10, color:'var(--text3)', letterSpacing:0.5 }}>
                                      {field.label}
                                      <input
                                        type="number"
                                        inputMode="numeric"
                                        min={field.min}
                                        max={field.max}
                                        step={1}
                                        aria-label={`${size} ${field.label}`}
                                        placeholder={field.placeholder}
                                        value={range[field.key] ?? ''}
                                        onChange={e => setField(size, field.key, e.target.value)}
                                        style={{ width:'100%', boxSizing:'border-box', padding:'7px 9px', minHeight:38, borderRadius:4, border:'1px solid var(--border)', background:'var(--bg2)', color:'var(--text)' }}
                                      />
                                    </label>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {missing.length > 0 && missing.length < rangeSizes.length && (
                          <p role="status" style={{ fontSize:11, color:'var(--text3)', margin:'10px 0 0', lineHeight:1.6 }}>
                            The size finder ignores {missing.join(', ')} until a window is added.
                          </p>
                        )}
                        {missing.length === rangeSizes.length && (
                          <p role="status" style={{ fontSize:11, color:'var(--text3)', margin:'10px 0 0', lineHeight:1.6 }}>
                            No windows yet — the size finder uses the standard size chart for this product.
                          </p>
                        )}
                      </>
                    );
                  })()}
                </div>

                <div style={{ marginTop:16, padding:12, background:'var(--bg3)', borderRadius:6, border:'1px solid var(--border)' }}>
                  <label style={{ fontSize:11, color:'var(--gold)', display:'flex', alignItems:'center', gap:5, marginBottom:12, letterSpacing:1, textTransform:'uppercase', fontWeight:600 }}><Palette aria-hidden="true" size={12} /> Size &amp; Color Stock Matrix *</label>
                  <div style={{ display:'grid', gap:8 }}>
                    {(() => {
                      const currentSizes = uniqueDeclaredOptions(parseOptionList(form.sizes));
                      const currentColors = uniqueDeclaredOptions(parseOptionList(form.colors));

                      if (currentSizes.length === 0 || currentColors.length === 0) {
                        const invalidVariantConfig = hasInvalidVariantConfig({
                          variantStock: form.variantStock || {},
                          sizes: currentSizes,
                          colors: currentColors,
                        });
                        return (
                          <div>
                            {invalidVariantConfig && (
                              <p role="alert" style={{ fontSize:10, color:'var(--red)', textAlign:'center', padding:'4px 6px', margin:'0 0 6px', border:'1px solid var(--red)', borderRadius:4, lineHeight:1.4 }}>
                                ⚠ Variant stock exists but no sizes/colours defined — not sellable. Add sizes/colours or clear variant stock.
                              </p>
                            )}
                            <p style={{ fontSize:11, color:'var(--text3)', textAlign:'center', padding:'4px 0' }}>{invalidVariantConfig ? 'Global stock (not sellable while variant stock exists)' : 'No sizes or colors defined — this product sells without variants.'}</p>
                            <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, letterSpacing:1, textTransform:'uppercase' }}>Stock (units)</label>
                            <input
                              type="number"
                              min="0"
                              value={form.stock ?? 0}
                              onChange={e => update('stock', Math.max(0, parseInt(e.target.value) || 0))}
                              style={{ width:120, padding:'8px 12px', borderRadius:4, border:'1px solid var(--border)', background:'var(--surface)', color:'var(--text)' }}
                            />
                          </div>
                        );
                      }

                      // Sum only the declared size × color keys. Parsing keys with
                      // split('-') breaks for hyphenated colors ("Off-White"), and
                      // orphaned keys must not leak into the total. Duplicate
                      // declared labels are de-duplicated by the shared helper.
                      const totalFor = (matrix) => declaredVariantStockTotal(matrix, currentSizes, currentColors);

                      const commitVariantStock = (matrixKey, qty) => {
                        const safeQty = Math.max(0, Number.isFinite(Number(qty)) ? Number(qty) : 0);
                        const updatedMatrix = { ...(form.variantStock || {}), [matrixKey]: safeQty };
                        update('variantStock', updatedMatrix);
                        update('stock', totalFor(updatedMatrix));
                      };

                      const orphaned = orphanedVariantStock({
                        variantStock: form.variantStock || {},
                        sizes: currentSizes,
                        colors: currentColors,
                      });

                      const rows = [];
                      // Units that were orphaned when the form opened and whose
                      // combination is declared again now. They stay excluded
                      // until the admin explicitly confirms the restore.
                      const revivedOrphans = (orphanBaselineRef.current || [])
                        .filter((key) => currentSizes.some((size) => currentColors.some((color) => `${size}-${color}` === key)))
                        .map((key) => ({ key, qty: Number((form.variantStock || {})[key]) || 0 }))
                        .filter((entry) => entry.qty > 0);
                      const revivedSignature = revivedOrphans.map((entry) => entry.key).join('|');
                      if (revivedOrphans.length > 0) {
                        const revivedUnits = revivedOrphans.reduce((sum, entry) => sum + entry.qty, 0);
                        rows.push(
                          <div key="__revived__" role="alert" style={{ padding:'10px 12px', background:'rgba(201,168,76,0.08)', border:'1px solid var(--gold)', borderRadius:4, marginBottom:8 }}>
                            <p style={{ fontSize:11, color:'var(--gold)', fontWeight:600, margin:'0 0 6px' }}>
                              ⚠ Re-adding this option would make {revivedUnits} historical unit{revivedUnits === 1 ? '' : 's'} sellable again
                            </p>
                            <ul style={{ margin:'0 0 8px', paddingLeft:16, fontSize:11, color:'var(--text2)' }}>
                              {revivedOrphans.map((entry) => <li key={entry.key}>{entry.key}: {entry.qty}</li>)}
                            </ul>
                            {restoreAck === revivedSignature ? (
                              <p role="status" style={{ fontSize:11, color:'var(--green)', margin:0 }}>
                                <CheckCircle aria-hidden="true" size={12} /> Restore confirmed — these units become sellable when you save.
                              </p>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setRestoreAck(revivedSignature)}
                                style={{ padding:'7px 12px', borderRadius:4, border:'1px solid var(--gold)', background:'var(--gold)', color:'var(--bg)', fontSize:11, fontWeight:600, cursor:'pointer' }}
                              >
                                Confirm restoring these units
                              </button>
                            )}
                          </div>
                        );
                      }
                      if (orphaned.length > 0) {
                        const orphanUnits = orphaned.reduce((sum, o) => sum + (Number(o.qty) || 0), 0);
                        // Collapsed by default: one quiet line, with the full
                        // explanation and the per-combination list behind it.
                        rows.push(
                          <div key="__orphaned__" role="status" style={{ padding:'6px 10px', background:'rgba(243,156,18,0.06)', border:'1px solid rgba(243,156,18,0.45)', borderRadius:4, marginBottom:8 }}>
                            <details>
                              <summary style={{ cursor:'pointer', padding:'2px 0', fontSize:10.5, lineHeight:1.5, color:'#f39c12', fontWeight:600, letterSpacing:0.2 }}>
                                {orphaned.length} undeclared combination{orphaned.length === 1 ? '' : 's'} · {orphanUnits} unit{orphanUnits === 1 ? '' : 's'} excluded from stock
                              </summary>
                              <p style={{ fontSize:10.5, lineHeight:1.5, color:'var(--text2)', margin:'6px 0' }}>
                                These size/colour pairs are no longer declared, so they are excluded from the stock
                                total, the storefront and checkout. Nothing is deleted and no quantity is changed —
                                re-adding the size or colour makes the units sellable again.
                              </p>
                              <ul style={{ margin:'0 0 6px', paddingLeft:16, fontSize:10.5, lineHeight:1.5, color:'var(--text2)' }}>
                                {orphaned.map(o => <li key={o.key}>{o.key}: {o.qty}</li>)}
                              </ul>
                              <p style={{ fontSize:10.5, lineHeight:1.5, color:'var(--text3)', margin:0 }}>
                                Saved stock = declared combinations only ({totalFor(form.variantStock || {})} units).
                              </p>
                            </details>
                          </div>
                        );
                      }

                      currentSizes.forEach(size => {
                        currentColors.forEach(color => {
                          const matrixKey = `${size}-${color}`;
                          const currentStock = form.variantStock ? (form.variantStock[matrixKey] || 0) : 0;

                          rows.push(
                            <div key={matrixKey} style={{ display:'flex', alignItems:'center', justifyContent:'space-between', flexWrap:'wrap', gap:8, background:'var(--surface)', padding:'8px 12px', borderRadius:4, border:'1px solid var(--border)' }}>
                              <div style={{ display:'flex', gap:8, alignItems:'center' }}>
                                <span style={{ fontSize:11, fontWeight:600, color:'var(--text)', background:'var(--bg)', padding:'2px 6px', borderRadius:4 }}>{size}</span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                  <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: getColorSwatch(color), border: '1px solid #888' }} />
                                  <span style={{ fontSize: 11, color: 'var(--text2)', textTransform: 'capitalize' }}>{color}</span>
                                </div>
                              </div>
                              <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                                <button type="button" onClick={() => commitVariantStock(matrixKey, currentStock - 1)} aria-label={`Decrease ${size} ${color} stock`} style={{ width:32, height:32, flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center', background:'var(--bg)', color:'var(--text2)', border:'1px solid var(--border)', borderRadius:4, cursor:'pointer', fontSize:18, lineHeight:1, padding:0, WebkitTapHighlightColor:'transparent', touchAction:'manipulation' }}>-</button>
                                <input type="number" min="0" value={currentStock} onChange={e => commitVariantStock(matrixKey, parseInt(e.target.value) || 0)} style={{ width:55, padding:'4px', textAlign:'center', borderRadius:4, border:'1px solid var(--border)', background:'var(--bg)', color:'var(--text)', fontSize:12 }} />
                                <button type="button" onClick={() => commitVariantStock(matrixKey, currentStock + 1)} aria-label={`Increase ${size} ${color} stock`} style={{ width:32, height:32, flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center', background:'var(--gold)', color:'var(--bg)', border:'none', borderRadius:4, cursor:'pointer', fontSize:18, lineHeight:1, padding:0, WebkitTapHighlightColor:'transparent', touchAction:'manipulation' }}>+</button>
                              </div>
                            </div>
                          );
                        });
                      });
                      return rows;
                    })()}
                  </div>
                  <div style={{ marginTop:12, textAlign:'right', fontSize:12, color:'var(--text2)' }}>
                    Total Stock:{' '}
                    <strong style={{ color:'var(--gold)' }}>
                      {(() => {
                        const sizes = uniqueDeclaredOptions(parseOptionList(form.sizes));
                        const colors = uniqueDeclaredOptions(parseOptionList(form.colors));
                        return sizes.length > 0 && colors.length > 0
                          ? declaredVariantStockTotal(form.variantStock || {}, sizes, colors)
                          : (form.stock || 0);
                      })()}
                    </strong>{' '}pcs
                  </div>
                </div>

                <div style={{ marginTop:12 }}>
                  <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, letterSpacing:1, textTransform:'uppercase' }}>Description</label>
                  <textarea value={form.description||''} onChange={e => update('description', e.target.value)} rows={3} style={{ width:'100%', padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }} />
                </div>

                <div style={{ marginTop:14, border:'1px dashed var(--border)', padding:12, borderRadius:4 }}>
                  <label style={{ fontSize:10, color:'var(--gold)', display:'block', marginBottom:8, textTransform:'uppercase', fontWeight:600 }}>Size Guide Chart Image</label>
                  <ImageUploader maxImages={1} prepareOptions={{ profile: 'chart' }} images={form.sizeGuide ? [form.sizeGuide] : []} onChange={imgs => update('sizeGuide', imgs[0] || null)} />
                </div>



                <div style={{ marginTop:14 }}>
                  <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:10, textTransform:'uppercase' }}>Product Images</label>
                  <ImageUploader images={form.images||[]} onChange={imgs => update('images', imgs)} />
                </div>

                <div style={{ marginTop:14, display:'flex', alignItems:'center', gap:8 }}>
                  <input type="checkbox" id="active-toggle" checked={form.active} onChange={e => update('active', e.target.checked)} style={{ accentColor:'var(--gold)' }} />
                  <label htmlFor="active-toggle" style={{ fontSize:12, color:'var(--text2)', cursor:'pointer' }}>Active (visible in store)</label>
                </div>
              </div>
              <div style={{ padding:'12px 20px', borderTop:'1px solid var(--border)', display:'flex', gap:8, flexShrink:0 }}>
                <button
                  type="button"
                  className="gold-btn"
                  disabled={savingProduct || Boolean(form.salePrice && form.price && Number(form.salePrice) >= Number(form.price))}
                  style={{ flex:1, opacity: (savingProduct || (form.salePrice && form.price && Number(form.salePrice) >= Number(form.price))) ? 0.4 : 1, cursor: savingProduct ? 'default' : 'pointer' }}
                  onClick={() => {
                    if (savingProduct) return;
                    if (form.salePrice && form.price && Number(form.salePrice) >= Number(form.price)) {
                      toast.error('The sale price cannot be higher than the original price.'); return;
                    }
                    handleSave();
                  }}
                >
                  {savingProduct ? 'Saving…' : editing ? 'Save' : 'Create'}
                </button>
                <button type="button" className="outline-btn" onClick={handleCancel} disabled={savingProduct}>Cancel</button>
              </div>
            </div>
          </>
        )}

      <AnimatePresence>
        {showForm === false && showImport && (
          <>
            <motion.div initial={{ opacity:0 }} animate={{ opacity:1 }} exit={{ opacity:0 }} onClick={() => setShowImport(false)} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.7)', zIndex:2000 }} />
            <motion.div {...importDialog.dialogProps} aria-labelledby={importDialog.titleProps.id}
              initial={{ opacity:0, scale:0.95 }} animate={{ opacity:1, scale:1 }} exit={{ opacity:0, scale:0.95 }} style={{ position:'fixed', top:'50%', left:'50%', transform:'translate(-50%,-50%)', width:540, maxWidth:'92vw', background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:8, padding:20, zIndex:2001, maxHeight:'85vh', overflowY:'auto' }}>
              <h2 {...importDialog.titleProps} className="sr-only">Import products from CSV</h2>
              <React.Suspense fallback={<p role="status" style={{ color:'var(--text3)', fontSize:12 }}>Loading CSV importer…</p>}>
                <CSVImport onClose={() => setShowImport(false)} />
              </React.Suspense>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {productToDelete && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setProductToDelete(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0, 0, 0, 0.85)', zIndex: 3000, backdropFilter: 'blur(10px)' }} />
            <motion.div {...singleDeleteDialog.dialogProps} aria-labelledby={singleDeleteDialog.titleProps.id}
              initial={{ opacity: 0, scale: 0.9, y: "-50%", x: "-50%" }} animate={{ opacity: 1, scale: 1, y: "-50%", x: "-50%" }} exit={{ opacity: 0, scale: 0.9, y: "-50%", x: "-50%" }}
              transition={{ type: "spring", damping: 20, stiffness: 300 }}
              style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: '90%', maxWidth: 420, background: 'var(--bg2)', border: '1px solid rgba(192, 57, 43, 0.35)', borderRadius: 12, padding: '30px 20px', zIndex: 3001, textAlign: 'center' }}
            >
              <div style={{ width: 64, height: 64, borderRadius: '50%', background: 'rgba(192, 57, 43, 0.1)', border: '1px solid rgba(192, 57, 43, 0.28)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
                <Trash2 size={28} style={{ color: 'var(--red-light)' }} />
              </div>
              <h3 {...singleDeleteDialog.titleProps} style={{ color: 'var(--text)', fontSize: 18, fontWeight: 500, marginBottom: 12, fontFamily: 'var(--font-display)', letterSpacing: 1 }}>Confirm permanent deletion</h3>
              <p style={{ color: '#aaaaaa', fontSize: 13, marginBottom: 24, lineHeight: '1.6' }}>Are you sure you want to delete <strong style={{ color: '#ffffff' }}>"{productToDelete.name}"</strong>? This will remove it permanently.</p>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
                <button
                  type="button" onClick={confirmSingleDelete} disabled={deletingProduct}
                  style={{ flex: 1, padding: '10px 0', background: 'var(--red)', border: '1px solid var(--red-light)', color: 'var(--white)', borderRadius: 6, fontWeight: 600, cursor: deletingProduct ? 'wait' : 'pointer', opacity: deletingProduct ? 0.6 : 1, fontSize: 13 }}
                >
                  {deletingProduct ? 'Deleting…' : 'Delete'}
                </button>
                <button type="button" onClick={() => setProductToDelete(null)} disabled={deletingProduct} style={{ flex: 1, padding: '10px 0', background: 'transparent', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 6, cursor: deletingProduct ? 'wait' : 'pointer', fontSize: 13 }}>Cancel</button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {confirmBulk !== null && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setConfirmBulk(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0, 0, 0, 0.85)', zIndex: 3000, backdropFilter: 'blur(10px)' }} />
            <motion.div {...bulkDeleteDialog.dialogProps} aria-labelledby={bulkDeleteDialog.titleProps.id}
              initial={{ opacity: 0, scale: 0.9, y: "-50%", x: "-50%" }} animate={{ opacity: 1, scale: 1, y: "-50%", x: "-50%" }} exit={{ opacity: 0, scale: 0.9, y: "-50%", x: "-50%" }}
              transition={{ type: "spring", damping: 20, stiffness: 300 }}
              style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: '90%', maxWidth: 420, background: 'var(--bg2)', border: '1px solid rgba(192, 57, 43, 0.35)', borderRadius: 12, padding: '30px 20px', zIndex: 3001, textAlign: 'center' }}
            >
              <div style={{ width: 64, height: 64, borderRadius: '50%', background: 'rgba(192, 57, 43, 0.1)', border: '1px solid rgba(192, 57, 43, 0.28)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
                <Trash2 size={28} style={{ color: 'var(--red-light)' }} />
              </div>
              <h3 {...bulkDeleteDialog.titleProps} style={{ color: 'var(--text)', fontSize: 18, fontWeight: 500, marginBottom: 12, fontFamily: 'var(--font-display)', letterSpacing: 1 }}>{confirmBulk === 1 ? 'Confirm deletion' : 'Confirm bulk deletion'}</h3>
              <p style={{ color: '#dddddd', fontSize: 13, marginBottom: 24, lineHeight: '1.6' }}>
                {confirmBulk === 1
                  ? 'Delete this product?'
                  : 'Delete the selected products?'}
              </p>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
                <button
                  type="button" onClick={confirmBulkDelete} disabled={deletingProduct}
                  style={{ flex: 1, padding: '10px 0', background: 'var(--red)', border: '1px solid var(--red-light)', color: 'var(--white)', borderRadius: 6, fontWeight: 600, cursor: deletingProduct ? 'wait' : 'pointer', opacity: deletingProduct ? 0.6 : 1, fontSize: 13 }}
                >
                  {deletingProduct ? 'Deleting…' : 'Yes'}
                </button>
                <button type="button" onClick={() => setConfirmBulk(null)} disabled={deletingProduct} style={{ flex: 1, padding: '10px 0', background: 'transparent', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 6, cursor: deletingProduct ? 'wait' : 'pointer', fontSize: 13 }}>No</button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── DISCOUNTS PANEL ──────────────────────────────────────────────────────────
function DiscountsPanel({ canEdit }) {
  const {
    discounts, discountsLoadStatus, discountsError, refreshDiscounts,
    addDiscount, deleteDiscount, updateDiscount,
  } = useStore();
  const [showForm, setShowForm] = useState(false);
  const [discountToDelete, setDiscountToDelete] = useState(null);
  const [updatingDiscountId, setUpdatingDiscountId] = useState(null);
  const [savingDiscount, setSavingDiscount] = useState(false);
  const [deletingDiscount, setDeletingDiscount] = useState(false);
  const [form, setForm] = useState({ code:'', type:'percentage', value:'', startDate:'', endDate:'', usageLimit:100, minOrderAmount:'', maxDiscount:'', description:'', active:true });
  const update = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const formDialog = useAdminDialog({ open: showForm, onClose: () => { if (!savingDiscount) setShowForm(false); }, disabled: savingDiscount });
  const deleteDialog = useAdminDialog({ open: Boolean(discountToDelete), onClose: () => { if (!deletingDiscount) setDiscountToDelete(null); }, disabled: deletingDiscount });

  // Coupon windows are Egypt calendar dates; a browser in another timezone must
  // not flip a code's status a day early or late.
  const today = cairoTodayKey();

  const handleAdd = async () => {
    if (savingDiscount) return;
    const code = (form.code || '').trim().toUpperCase();
    if (!code) { toast.error('Please enter a discount code.'); return; }
    if (!/^[A-Za-z0-9_-]{3,30}$/.test(code)) { toast.error('The discount code must be 3-30 characters and contain only letters, numbers, _ or -.'); return; }
    const value = Number(form.value);
    if (form.value === '' || form.value === null || form.value === undefined || !Number.isFinite(value) || value <= 0) { toast.error('Please enter a valid discount value greater than zero.'); return; }
    if (form.type === 'percentage' && value > 100) { toast.error('The discount percentage cannot exceed 100%.'); return; }
    if (form.type !== 'percentage' && form.type !== 'fixed') { toast.error('Invalid discount type.'); return; }
    if (!form.startDate || !form.endDate) { toast.error('Please select start and end dates.'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(form.endDate)) { toast.error('Invalid date format.'); return; }
    if (form.endDate < form.startDate) { toast.error('The end date must be after the start date.'); return; }
    if (form.usageLimit === '' || form.usageLimit === null || form.usageLimit === undefined) { toast.error('Please enter a usage limit.'); return; }
    const usageLimit = Number(form.usageLimit);
    if (!Number.isFinite(usageLimit) || !Number.isInteger(usageLimit) || usageLimit < 1 || usageLimit > 1000000) { toast.error('Please enter a usage limit of at least 1.'); return; }

    const minOrderAmount = form.minOrderAmount === '' ? 0 : Number(form.minOrderAmount);
    if (!Number.isFinite(minOrderAmount) || minOrderAmount < 0 || minOrderAmount > 10000000) { toast.error('Please enter a valid minimum order amount.'); return; }
    const maxDiscount = form.maxDiscount === '' ? null : Number(form.maxDiscount);
    if (maxDiscount !== null && (!Number.isFinite(maxDiscount) || maxDiscount < 0 || maxDiscount > 10000000)) { toast.error('Please enter a valid maximum discount.'); return; }

    setSavingDiscount(true);
    try {
      await addDiscount({
        ...form,
        type: form.type === 'fixed' ? 'fixed' : 'percentage',
        value,
        usageLimit,
        minOrderAmount,
        maxDiscount: maxDiscount && maxDiscount > 0 ? maxDiscount : null,
        usageCount: 0,
        code,
        startDate: form.startDate,
        endDate: form.endDate,
        description: form.description || '',
        active: form.active === undefined ? true : Boolean(form.active)
      });
      setShowForm(false);
      setForm({ code:'', type:'percentage', value:'', startDate:'', endDate:'', usageLimit:100, minOrderAmount:'', maxDiscount:'', description:'', active:true });
      toast.success('Discount code created.');
    } catch (err) {
      const msg = err && err.message ? err.message : 'Could not create the discount code. Check the details and try again.';
      toast.error(msg);
    } finally {
      setSavingDiscount(false);
    }
  };

  const handleDelete = (d) => setDiscountToDelete(d);

  const handleToggle = async (discount) => {
    if (updatingDiscountId === discount.id) return;
    setUpdatingDiscountId(discount.id);
    try {
      await updateDiscount(discount.id, { active: !discount.active });
      toast.success(discount.active ? 'Discount code paused.' : 'Discount code activated.');
    } catch (err) {
      console.error('Failed to update discount status:', err);
      toast.error('Could not update the discount code. Check your connection and try again.');
    } finally {
      setUpdatingDiscountId(null);
    }
  };

  const confirmDelete = async () => {
    if (!discountToDelete || deletingDiscount) return;
    const target = discountToDelete;
    setDeletingDiscount(true);
    setDiscountToDelete(null);
    try {
      await deleteDiscount(target.id);
      toast.success('Discount code deleted.');
    } catch (e) {
      // A coupon still used by open orders answers 409 with the real reason.
      // Surfacing it lets the owner act instead of retrying blindly.
      const msg = e && typeof e.message === 'string' && e.message
        ? e.message
        : 'Could not delete discount code. Please try again.';
      toast.error(msg);
    } finally {
      setDeletingDiscount(false);
    }
  };

  const loading = discountsLoadStatus === 'loading' || discountsLoadStatus === 'idle';
  const failed = discountsLoadStatus === 'error';

  return (
    <div>
      {failed && (
        <div role="alert" style={{ marginBottom:16, border:'1px solid rgba(192,57,43,0.35)', background:'rgba(192,57,43,0.07)', borderRadius:8, padding:'10px 14px', display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap' }}>
          <p style={{ fontSize:12, color:'var(--red-light)', display:'flex', alignItems:'center', gap:6 }}>
            <AlertCircle size={14} /> Could not load discounts{discountsError ? ` — ${discountsError}` : ''}
          </p>
          <button type="button" onClick={refreshDiscounts} style={{ padding:'5px 12px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:11 }}>Retry</button>
        </div>
      )}
      {canEdit && (
        <div style={{ display:'flex', justifyContent:'flex-end', marginBottom:16 }}>
          <button type="button" className="gold-btn" style={{ display:'flex', alignItems:'center', gap:8, padding:'8px 16px' }} onClick={() => setShowForm(true)}>
            <Plus aria-hidden="true" size={14} /> Create Discount
          </button>
        </div>
      )}
      <div style={{ display:'grid', gap:12 }}>
        {loading && (
          <p role="status" style={{ fontSize:12, color:'var(--text3)', padding:'8px 0' }}>Loading discount codes...</p>
        )}
        {!loading && !failed && discounts.length === 0 && (
          <div style={{ background:'var(--surface)', border:'1px solid var(--border)', borderRadius:10 }}>
            <DashEmpty
              icon={Tag}
              title="No discount codes yet"
              hint="Create a discount code to attract more orders."
              action={canEdit ? (
                <button type="button" className="gold-btn" style={{ marginTop:12, display:'inline-flex', alignItems:'center', gap:8, padding:'8px 16px' }} onClick={() => setShowForm(true)}>
                  <Plus size={14} /> Create discount code
                </button>
              ) : null}
            />
          </div>
        )}
        {discounts.map(d => {
          const startDays = daysUntilCairoDate(d.startDate, today);
          const endDays = daysUntilCairoDate(d.endDate, today);
          const inWindow = startDays !== null && endDays !== null && startDays <= 0 && endDays >= 0;
          const currentUsage = Math.max(0, Number(d.usageCount) || 0);
          const usageLimit = Math.max(0, Number(d.usageLimit) || 0);
          // The API treats `usageLimit = 0` as no redemptions, not unlimited.
          const exhausted = usageLimit === 0 || currentUsage >= usageLimit;
          const isActive = Boolean(d.active) && inWindow && !exhausted;
          const isUpcoming = Boolean(d.active) && startDays !== null && startDays > 0;
          const hasExpired = Boolean(d.active) && endDays !== null && endDays < 0;
          const isExhausted = Boolean(d.active) && inWindow && exhausted;
          const pct = usageLimit === 0 ? 100 : Math.min(100, Math.round((currentUsage / usageLimit) * 100));
          // `discountValue` is the legacy alias; both columns are kept in sync by
          // the admin API but old rows may only have one.
          const discountValue = Number(d.value ?? d.discountValue ?? 0);
          const minOrderAmount = Number(d.minOrderAmount) || 0;
          const maxDiscount = Number(d.maxDiscount) || 0;

          const isExpiring = isActive && endDays !== null && endDays <= 7;
          return (
            <motion.div key={d.id} initial={{ opacity:0, y:10 }} animate={{ opacity:1, y:0 }}
              style={{ background:'var(--surface)', border:`1px solid ${isActive ? 'var(--gold)' : 'var(--border)'}`, borderRadius:8, padding:'16px' }}>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', flexWrap:'wrap', gap:12 }}>
                <div style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap' }}>
                  <code style={{ fontFamily:'monospace', fontSize:18, fontWeight:700, color: isActive ? 'var(--gold)' : 'var(--text3)', letterSpacing:2 }}>{d.code}</code>
                  <span style={{ padding:'2px 8px', borderRadius:10, fontSize:10, fontWeight:600, background: isActive ? 'rgba(201,168,76,0.12)' : 'rgba(100,100,100,0.1)', color: isActive ? 'var(--gold)' : 'var(--text3)' }}>
                    {isActive ? 'Active' : isUpcoming ? 'Upcoming' : hasExpired ? 'Expired' : isExhausted ? 'Exhausted' : 'Inactive'}
                  </span>
                  {isExpiring && <span style={{ display:'inline-flex', alignItems:'center', gap:4, padding:'2px 6px', borderRadius:10, fontSize:9, background:'rgba(201,168,76,0.15)', color:'var(--gold)' }}><Clock aria-hidden="true" size={10} /> Expiring</span>}
                </div>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <span style={{ background:'rgba(201,168,76,0.1)', color:'var(--gold)', padding:'4px 10px', borderRadius:4, fontSize:12, fontWeight:700 }}>
                    {d.type === 'percentage' ? `${discountValue}% OFF` : `${discountValue} EGP`}
                  </span>
                  {canEdit && (
                    <>
                      <button
                        type="button" className="admin-discount-toggle" onClick={() => handleToggle(d)}
                        disabled={updatingDiscountId === d.id}
                        style={{ padding:'4px 8px', background:'var(--bg4)', border:'1px solid var(--border)', color:'var(--text2)', borderRadius:4, cursor:updatingDiscountId === d.id ? 'wait' : 'pointer', fontSize:11, opacity:updatingDiscountId === d.id ? 0.6 : 1 }}>
                        {updatingDiscountId === d.id ? 'Saving…' : d.active ? 'Deactivate' : 'Activate'}
                      </button>
                      <button
                        type="button" onClick={() => handleDelete(d)} aria-label={`Delete discount ${d.code}`}
                        style={{ width:28, height:28, borderRadius:4, background:'rgba(192,57,43,0.1)', border:'1px solid rgba(192,57,43,0.2)', color:'var(--red)', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', transition:'all 0.2s ease-in-out' }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(192,57,43,0.2)'; e.currentTarget.style.borderColor = 'var(--red)'; e.currentTarget.style.color = '#f07171'; }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(192,57,43,0.1)'; e.currentTarget.style.borderColor = 'rgba(192,57,43,0.2)'; e.currentTarget.style.color = 'var(--red)'; }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </>
                  )}
                </div>
              </div>
              {d.description && <p style={{ color:'var(--text3)', fontSize:12, marginTop:8 }}>{d.description}</p>}
              <div style={{ display:'flex', gap:16, marginTop:12, flexWrap:'wrap' }}>
                <span style={{ display:'inline-flex', alignItems:'center', gap:4, color:'var(--text3)', fontSize:11 }}><CalendarDays aria-hidden="true" size={11} /> {formatDateLabel(d.startDate)} → {formatDateLabel(d.endDate)}</span>
                <span style={{ display:'inline-flex', alignItems:'center', gap:4, color: exhausted ? 'var(--red-light)' : 'var(--text3)', fontSize:11 }}>
                  <Hash aria-hidden="true" size={11} /> {usageLimit === 0 ? 'No uses available (limit 0)' : `${currentUsage}/${usageLimit} used`}
                </span>
                {minOrderAmount > 0 && <span style={{ color:'var(--text3)', fontSize:11 }}>Min order: {minOrderAmount} EGP</span>}
                {maxDiscount > 0 && <span style={{ color:'var(--text3)', fontSize:11 }}>Max discount: {maxDiscount} EGP</span>}
              </div>
              <div style={{ marginTop:10, height:4, background:'var(--border)', borderRadius:3, overflow:'hidden' }}>
                <motion.div initial={{ width:0 }} animate={{ width:`${pct}%` }} transition={{ delay:0.2, duration:0.8 }}
                  style={{ height:'100%', background: exhausted ? 'var(--red-light)' : 'linear-gradient(to right, var(--gold-dark), var(--gold))', borderRadius:3 }} />
              </div>
            </motion.div>
          );
        })}
      </div>

      <AnimatePresence>
        {showForm && (
          <>
            <motion.div initial={{ opacity:0 }} animate={{ opacity:1 }} exit={{ opacity:0 }} onClick={() => { if (!savingDiscount) setShowForm(false); }} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.7)', zIndex:2000 }} />
            <motion.div {...formDialog.dialogProps} aria-labelledby={formDialog.titleProps.id}
              initial={{ x: '100%' }} animate={{ x: 0 }} exit={{ x: '100%' }} transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              style={{ position:'fixed', right:0, top:0, bottom:0, width:'100%', maxWidth:500, overflowY:'auto', background:'var(--bg2)', borderLeft:'1px solid var(--border)', padding:20, zIndex:2001, boxSizing:'border-box' }}
            >
              <h2 {...formDialog.titleProps} style={{ fontFamily:'var(--font-display)', fontSize:20, marginBottom:16 }}>Create Discount Code</h2>
              <div style={{ display:'grid', gap:12 }}>
                <div>
                  <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, textTransform:'uppercase' }}>Code *</label>
                  <input value={form.code} onChange={e => update('code', e.target.value.toUpperCase())} placeholder="SUMMER25" style={{ width:'100%', fontFamily:'monospace', letterSpacing:1 }} />
                </div>
                <div style={{ display:'grid', gridTemplateColumns:'1fr', gap:12 }}>
                  <div>
                    <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, textTransform:'uppercase' }}>Discount Type</label>
                    <select value={form.type} onChange={e => update('type', e.target.value)} style={{ width:'100%' }}>
                      <option value="percentage">Percentage (%)</option>
                      <option value="fixed">Fixed Amount (EGP)</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, textTransform:'uppercase' }}>Value *</label>
                    <input type="number" value={form.value} onChange={e => update('value', e.target.value)} style={{ width:'100%' }} placeholder="10" />
                  </div>
                  <div className="admin-date-range">
                    <div>
                      <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, textTransform:'uppercase' }}>Start</label>
                      <DateField
                        value={form.startDate}
                        onChange={(value) => update('startDate', value)}
                        ariaLabel="Start date"
                        rangeStart={form.startDate}
                        rangeEnd={form.endDate}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, textTransform:'uppercase' }}>End</label>
                      <DateField
                        value={form.endDate}
                        onChange={(value) => update('endDate', value)}
                        ariaLabel="End date"
                        minDate={form.startDate}
                        rangeStart={form.startDate}
                        rangeEnd={form.endDate}
                        align="right"
                      />
                    </div>
                  </div>
                  {form.startDate && form.endDate && (
                    form.endDate < form.startDate ? (
                      <p className="admin-date-hint is-error" role="alert">
                        The end date must be after the start date.
                      </p>
                    ) : (
                      <p className="admin-date-hint">
                        <span className="admin-date-days">{inclusiveDays(form.startDate, form.endDate)} days</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatDateLabel(form.startDate)} → {formatDateLabel(form.endDate)}</span>
                      </p>
                    )
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, textTransform:'uppercase' }}>Min Order (EGP)</label>
                    <input type="number" min="0" value={form.minOrderAmount} onChange={e => update('minOrderAmount', e.target.value)} style={{ width:'100%' }} placeholder="0 = none" />
                  </div>
                  <div>
                    <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, textTransform:'uppercase' }}>Max Discount (EGP)</label>
                    <input type="number" min="0" value={form.maxDiscount} onChange={e => update('maxDiscount', e.target.value)} style={{ width:'100%' }} placeholder="0 = no cap" />
                  </div>
                </div>
                <div>
                  <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, textTransform:'uppercase' }}>Usage Limit</label>
                  <input type="number" min="1" value={form.usageLimit} onChange={e => update('usageLimit', e.target.value)} style={{ width:'100%' }} />
                  {Number(form.usageLimit) === 0 && <p role="alert" style={{ fontSize:10, color:'var(--red-light)', marginTop:4 }}>A limit of 0 makes this code unusable. Enter the number of allowed redemptions.</p>}
                </div>
                <div>
                  <label style={{ fontSize:10, color:'var(--text3)', display:'block', marginBottom:5, textTransform:'uppercase' }}>Description</label>
                  <input value={form.description} onChange={e => update('description', e.target.value)} placeholder="Internal note" style={{ width:'100%' }} />
                </div>
              </div>
              <div style={{ display:'flex', gap:10, marginTop:20 }}>
                <button type="button" className="gold-btn" style={{ flex:1 }} onClick={handleAdd} disabled={savingDiscount}>{savingDiscount ? 'Creating...' : 'Create'}</button>
                <button type="button" className="outline-btn" onClick={() => setShowForm(false)} disabled={savingDiscount}>Cancel</button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {discountToDelete && (
          <>
            <motion.div initial={{ opacity:0 }} animate={{ opacity:1 }} exit={{ opacity:0 }} onClick={() => { if (!deletingDiscount) setDiscountToDelete(null); }} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.85)', zIndex:3000, backdropFilter:'blur(10px)' }} />
            <motion.div {...deleteDialog.dialogProps} aria-labelledby={deleteDialog.titleProps.id}
              initial={{ opacity:0, scale:0.9, y:'-50%', x:'-50%' }} animate={{ opacity:1, scale:1, y:'-50%', x:'-50%' }} exit={{ opacity:0, scale:0.9, y:'-50%', x:'-50%' }}
              transition={{ type:'spring', damping:20, stiffness:300 }}
              style={{ position:'fixed', top:'50%', left:'50%', transform:'translate(-50%, -50%)', width:'90%', maxWidth:420, background:'var(--bg2)', border:'1px solid rgba(192, 57, 43, 0.35)', borderRadius:12, padding:'30px 20px', zIndex:3001, textAlign:'center' }}
            >
              <div style={{ width:64, height:64, borderRadius:'50%', background:'rgba(192, 57, 43, 0.1)', border:'1px solid rgba(192, 57, 43, 0.28)', display:'flex', alignItems:'center', justifyContent:'center', margin:'0 auto 16px' }}>
                <Trash2 size={28} style={{ color:'var(--red-light)' }} />
              </div>
              <h3 {...deleteDialog.titleProps} style={{ color:'var(--text)', fontSize:18, fontWeight:500, marginBottom:12, fontFamily:'var(--font-display)', letterSpacing:1 }}>Confirm discount deletion</h3>
              <p style={{ color:'#aaaaaa', fontSize:13, marginBottom:24, lineHeight:'1.6' }}>Are you sure you want to delete the discount code <strong style={{ color:'#ffffff' }}>"{discountToDelete.code}"</strong>? This cannot be undone.</p>
              <div style={{ display:'flex', gap:10, justifyContent:'center' }}>
                <button type="button" onClick={confirmDelete} disabled={deletingDiscount} style={{ flex:1, padding:'10px 0', background:'var(--red)', border:'1px solid var(--red-light)', color:'var(--white)', borderRadius:6, fontWeight:600, cursor:deletingDiscount ? 'wait' : 'pointer', opacity:deletingDiscount ? 0.6 : 1, fontSize:13 }}>{deletingDiscount ? 'Deleting...' : 'Delete'}</button>
                <button type="button" onClick={() => setDiscountToDelete(null)} disabled={deletingDiscount} style={{ flex:1, padding:'10px 0', background:'transparent', border:'1px solid var(--border)', color:'var(--text)', borderRadius:6, cursor:deletingDiscount ? 'wait' : 'pointer', fontSize:13 }}>Cancel</button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── BUNDLES PANEL ────────────────────────────────────────────────────────────
function BundlesPanel({ canEdit }) {
  const {
    adminBundles, adminBundlesLoadStatus, adminBundlesError, refreshAdminBundles,
    addBundle, updateBundle, deleteBundle,
    adminProducts, adminProductsLoadStatus, refreshAdminProducts,
  } = useStore();
  const [showForm, setShowForm] = useState(false);
  const [bundleToDelete, setBundleToDelete] = useState(null);
  const [updatingId, setUpdatingId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const emptyItem = () => ({ productId: '', qty: 1 });
  const [form, setForm] = useState({
    name: '', bundlePrice: '', active: true, startDate: '', endDate: '',
    items: [emptyItem(), emptyItem()],
  });
  const formDialog = useAdminDialog({ open: showForm, onClose: () => { if (!saving) setShowForm(false); }, disabled: saving });
  const deleteDialog = useAdminDialog({ open: Boolean(bundleToDelete), onClose: () => { if (!deleting) setBundleToDelete(null); }, disabled: deleting });
  const today = cairoTodayKey();

  useEffect(() => {
    if (adminProductsLoadStatus === 'idle') refreshAdminProducts();
  }, [adminProductsLoadStatus, refreshAdminProducts]);

  const selectableProducts = (Array.isArray(adminProducts) ? adminProducts : [])
    .filter(p => p.active !== false);
  const productById = new Map(selectableProducts.map(p => [String(p.id), p]));

  const setItem = (index, key, value) => setForm(f => ({
    ...f,
    items: f.items.map((item, i) => (i === index ? { ...item, [key]: value } : item)),
  }));

  const selectedLines = form.items.map(item => {
    const product = productById.get(String(item.productId));
    const qty = Number(item.qty);
    return product && Number.isFinite(qty) && qty > 0
      ? { product, qty, price: effectivePrice(product) * qty }
      : null;
  }).filter(Boolean);
  const normalTotal = selectedLines.reduce((sum, line) => sum + line.price, 0);

  const handleAdd = async () => {
    if (saving) return;
    const name = (form.name || '').trim();
    if (name.length < 2 || name.length > 120) { toast.error('Please enter a bundle name (2-120 characters).'); return; }
    const bundlePrice = Number(form.bundlePrice);
    if (form.bundlePrice === '' || !Number.isFinite(bundlePrice) || bundlePrice <= 0 || bundlePrice > 10000000) {
      toast.error('Please enter a valid bundle price greater than zero.'); return;
    }
    if (form.items.length < 2 || form.items.length > 10) { toast.error('A bundle needs between 2 and 10 products.'); return; }
    const seen = new Set();
    for (const item of form.items) {
      const id = String(item.productId || '').trim();
      const qty = Number(item.qty);
      if (!id || !productById.has(id)) { toast.error('Choose a product for every bundle item.'); return; }
      if (seen.has(id)) { toast.error('Add each product only once per bundle.'); return; }
      seen.add(id);
      if (!Number.isInteger(qty) || qty < 1 || qty > 20) { toast.error('Quantity must be between 1 and 20.'); return; }
    }
    if (selectedLines.length !== form.items.length) { toast.error('Every bundle item needs an active product.'); return; }
    if (bundlePrice >= normalTotal) {
      toast.error('The bundle price must be lower than the normal total of its items.'); return;
    }
    if (form.startDate && !/^\d{4}-\d{2}-\d{2}$/.test(form.startDate)) { toast.error('Invalid start date.'); return; }
    if (form.endDate && !/^\d{4}-\d{2}-\d{2}$/.test(form.endDate)) { toast.error('Invalid end date.'); return; }
    if (form.startDate && form.endDate && form.endDate < form.startDate) { toast.error('The end date must be after the start date.'); return; }

    setSaving(true);
    try {
      await addBundle({
        name,
        bundlePrice,
        active: form.active !== false,
        startDate: form.startDate || null,
        endDate: form.endDate || null,
        items: form.items.map(item => ({ productId: Number(item.productId), qty: Number(item.qty) })),
      });
      setShowForm(false);
      setForm({ name: '', bundlePrice: '', active: true, startDate: '', endDate: '', items: [emptyItem(), emptyItem()] });
      toast.success('Bundle offer created.');
    } catch (err) {
      toast.error((err && err.message) || 'Could not create the bundle offer.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (bundle) => {
    if (updatingId === bundle.id) return;
    setUpdatingId(bundle.id);
    try {
      await updateBundle(bundle.id, { active: !bundle.active });
      toast.success(bundle.active ? 'Bundle paused.' : 'Bundle activated.');
    } catch (err) {
      toast.error((err && err.message) || 'Could not update the bundle.');
    } finally {
      setUpdatingId(null);
    }
  };

  const confirmDelete = async () => {
    if (!bundleToDelete || deleting) return;
    const target = bundleToDelete;
    setDeleting(true);
    setBundleToDelete(null);
    try {
      await deleteBundle(target.id);
      toast.success('Bundle offer deleted.');
    } catch (err) {
      toast.error((err && err.message) || 'Could not delete the bundle offer.');
    } finally {
      setDeleting(false);
    }
  };

  const loading = adminBundlesLoadStatus === 'idle' || adminBundlesLoadStatus === 'loading';
  const failed = adminBundlesLoadStatus === 'error';
  const inputStyle = { width:'100%', padding:'9px 10px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:5, color:'var(--text)', fontSize:12 };

  return (
    <div>
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, marginBottom:16, flexWrap:'wrap' }}>
        <p style={{ fontSize:12, color:'var(--text3)' }}>
          Automatic fixed-price offers. Eligible bundles apply at checkout; the server recalculates every price.
        </p>
        <div style={{ display:'flex', gap:8 }}>
          <button type="button" onClick={refreshAdminBundles} style={{ display:'flex', alignItems:'center', gap:6, padding:'7px 12px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:5, color:'var(--text2)', cursor:'pointer', fontSize:11 }}>
            <RefreshCw size={13} /> Refresh
          </button>
          {canEdit && (
            <button type="button" className="gold-btn" style={{ display:'flex', alignItems:'center', gap:8, padding:'8px 16px' }} onClick={() => setShowForm(true)}>
              <Plus size={14} /> Create Bundle
            </button>
          )}
        </div>
      </div>

      {failed && (
        <div role="alert" style={{ marginBottom:16, border:'1px solid rgba(192,57,43,0.35)', background:'rgba(192,57,43,0.07)', borderRadius:8, padding:'10px 14px', display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap' }}>
          <p style={{ fontSize:12, color:'var(--red-light)', display:'flex', alignItems:'center', gap:6 }}>
            <AlertCircle size={14} /> Could not load bundles{adminBundlesError ? ` — ${adminBundlesError}` : ''}
          </p>
          <button type="button" onClick={refreshAdminBundles} style={{ padding:'5px 12px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:11 }}>Retry</button>
        </div>
      )}

      <div style={{ display:'grid', gap:12 }}>
        {loading && <p role="status" style={{ fontSize:12, color:'var(--text3)', padding:'8px 0' }}>Loading bundle offers...</p>}
        {!loading && !failed && adminBundles.length === 0 && (
          <div style={{ background:'var(--surface)', border:'1px solid var(--border)', borderRadius:10 }}>
            <DashEmpty icon={Gift} title="No bundle offers yet" hint="Create a fixed-price offer for two or more products." action={canEdit ? (
              <button type="button" className="gold-btn" style={{ marginTop:12, display:'inline-flex', alignItems:'center', gap:8, padding:'8px 16px' }} onClick={() => setShowForm(true)}>
                <Plus size={14} /> Create bundle
              </button>
            ) : null} />
          </div>
        )}
        {adminBundles.map((bundle) => {
          const startDays = daysUntilCairoDate(bundle.startDate, today);
          const endDays = daysUntilCairoDate(bundle.endDate, today);
          const inWindow = (startDays === null || startDays <= 0) && (endDays === null || endDays >= 0);
          const isActive = Boolean(bundle.active) && inWindow;
          return (
            <motion.div key={bundle.id} initial={{ opacity:0, y:10 }} animate={{ opacity:1, y:0 }}
              style={{ background:'var(--surface)', border:`1px solid ${isActive ? 'var(--gold)' : 'var(--border)'}`, borderRadius:8, padding:'16px' }}>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', gap:12, flexWrap:'wrap' }}>
                <div style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap' }}>
                  <strong style={{ fontSize:14, color:'var(--text)' }}>{bundle.name}</strong>
                  <span style={{ padding:'2px 8px', borderRadius:10, fontSize:10, background:isActive ? 'rgba(201,168,76,0.12)' : 'rgba(100,100,100,0.1)', color:isActive ? 'var(--gold)' : 'var(--text3)' }}>
                    {isActive ? 'Active' : bundle.active ? 'Scheduled' : 'Inactive'}
                  </span>
                </div>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <span style={{ background:'rgba(201,168,76,0.1)', color:'var(--gold)', padding:'4px 10px', borderRadius:4, fontSize:12, fontWeight:700 }}>
                    {Number(bundle.bundlePrice || 0).toLocaleString()} EGP
                  </span>
                  {canEdit && (
                    <>
                      <button type="button" onClick={() => handleToggle(bundle)} disabled={updatingId === bundle.id}
                        style={{ padding:'4px 8px', background:'var(--bg4)', border:'1px solid var(--border)', color:'var(--text2)', borderRadius:4, cursor:updatingId === bundle.id ? 'wait' : 'pointer', fontSize:11, opacity:updatingId === bundle.id ? 0.6 : 1 }}>
                        {updatingId === bundle.id ? 'Saving…' : bundle.active ? 'Pause' : 'Activate'}
                      </button>
                      <button type="button" onClick={() => setBundleToDelete(bundle)} aria-label={`Delete bundle ${bundle.name}`}
                        style={{ width:28, height:28, borderRadius:4, background:'rgba(192,57,43,0.1)', border:'1px solid rgba(192,57,43,0.2)', color:'var(--red)', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>
                        <Trash2 size={12} />
                      </button>
                    </>
                  )}
                </div>
              </div>
              <p style={{ color:'var(--text3)', fontSize:12, marginTop:10 }}>
                {(Array.isArray(bundle.items) ? bundle.items : []).map(item => {
                  const product = productById.get(String(item.productId));
                  return `${item.qty} × ${product?.name || `#${item.productId}`}`;
                }).join(' + ')}
              </p>
              <div style={{ display:'flex', gap:16, marginTop:10, flexWrap:'wrap' }}>
                {bundle.startDate && <span style={{ display:'inline-flex', alignItems:'center', gap:4, color:'var(--text3)', fontSize:11 }}><CalendarDays aria-hidden="true" size={11} /> {formatDateLabel(bundle.startDate)} → {formatDateLabel(bundle.endDate)}</span>}
              </div>
            </motion.div>
          );
        })}
      </div>

      <AnimatePresence>
        {showForm && (
          <>
            <motion.div initial={{ opacity:0 }} animate={{ opacity:1 }} exit={{ opacity:0 }} onClick={() => { if (!saving) setShowForm(false); }} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.85)', zIndex:3000, backdropFilter:'blur(10px)' }} />
            <motion.div {...formDialog.dialogProps} aria-labelledby={formDialog.titleProps.id}
              initial={{ opacity:0, scale:0.9, y:'-50%', x:'-50%' }} animate={{ opacity:1, scale:1, y:'-50%', x:'-50%' }} exit={{ opacity:0, scale:0.9, y:'-50%', x:'-50%' }}
              style={{ position:'fixed', top:'50%', left:'50%', transform:'translate(-50%, -50%)', width:'92%', maxWidth:560, maxHeight:'88vh', overflowY:'auto', background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:12, padding:'24px 22px', zIndex:3001 }}
            >
              <h3 {...formDialog.titleProps} style={{ color:'var(--text)', fontSize:18, marginBottom:16, fontFamily:'var(--font-display)' }}>Create bundle offer</h3>
              <label style={{ display:'block', fontSize:11, color:'var(--text3)', marginBottom:6 }} htmlFor="bundle-name">Name</label>
              <input id="bundle-name" value={form.name} onChange={e => setForm(f => ({ ...f, name:e.target.value }))} style={inputStyle} maxLength={120} />

              <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(150px, 1fr))', gap:12, marginTop:14 }}>
                <div>
                  <label style={{ display:'block', fontSize:11, color:'var(--text3)', marginBottom:6 }} htmlFor="bundle-price">Bundle price (EGP)</label>
                  <input id="bundle-price" type="number" min="1" step="0.01" value={form.bundlePrice} onChange={e => setForm(f => ({ ...f, bundlePrice:e.target.value }))} style={inputStyle} />
                </div>
                <div>
                  <label style={{ display:'block', fontSize:11, color:'var(--text3)', marginBottom:6 }} htmlFor="bundle-start">Start date (optional)</label>
                  <input id="bundle-start" type="date" value={form.startDate} onChange={e => setForm(f => ({ ...f, startDate:e.target.value }))} style={inputStyle} />
                </div>
                <div>
                  <label style={{ display:'block', fontSize:11, color:'var(--text3)', marginBottom:6 }} htmlFor="bundle-end">End date (optional)</label>
                  <input id="bundle-end" type="date" value={form.endDate} onChange={e => setForm(f => ({ ...f, endDate:e.target.value }))} style={inputStyle} />
                </div>
              </div>

              <p style={{ fontSize:12, color:'var(--text3)', margin:'18px 0 8px' }}>Products in this bundle</p>
              {form.items.map((item, index) => (
                <div key={index} style={{ display:'grid', gridTemplateColumns:'1fr 90px auto', gap:8, alignItems:'end', marginBottom:8 }}>
                  <div>
                    <label style={{ display:'block', fontSize:10, color:'var(--text3)', marginBottom:4 }} htmlFor={`bundle-item-${index}`}>Product</label>
                    <select id={`bundle-item-${index}`} value={item.productId} onChange={e => setItem(index, 'productId', e.target.value)} style={inputStyle}>
                      <option value="">Select product</option>
                      {selectableProducts.map(p => <option key={p.id} value={p.id}>{p.name} — {effectivePrice(p)} EGP</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={{ display:'block', fontSize:10, color:'var(--text3)', marginBottom:4 }} htmlFor={`bundle-qty-${index}`}>Qty</label>
                    <input id={`bundle-qty-${index}`} type="number" min="1" max="20" value={item.qty} onChange={e => setItem(index, 'qty', e.target.value)} style={inputStyle} />
                  </div>
                  <button type="button" onClick={() => setForm(f => ({ ...f, items: f.items.filter((_, i) => i !== index) }))} disabled={form.items.length <= 2}
                    aria-label={`Remove bundle item ${index + 1}`} style={{ width:34, height:34, borderRadius:4, border:'1px solid var(--border)', background:'transparent', color:'var(--red)', cursor:form.items.length <= 2 ? 'not-allowed' : 'pointer', opacity:form.items.length <= 2 ? 0.4 : 1 }}>
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              {form.items.length < 10 && (
                <button type="button" onClick={() => setForm(f => ({ ...f, items: [...f.items, emptyItem()] }))}
                  style={{ display:'inline-flex', alignItems:'center', gap:6, marginTop:6, padding:'6px 10px', background:'transparent', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:11 }}>
                  <Plus size={12} /> Add product
                </button>
              )}
              {normalTotal > 0 && (
                <p style={{ fontSize:11, color:'var(--text3)', marginTop:12 }}>Normal total: {normalTotal.toLocaleString()} EGP. The bundle must be priced below this to apply.</p>
              )}

              <label style={{ display:'flex', alignItems:'center', gap:8, fontSize:12, color:'var(--text2)', marginTop:16 }}>
                <input type="checkbox" checked={form.active !== false} onChange={e => setForm(f => ({ ...f, active:e.target.checked }))} /> Active
              </label>
              <div style={{ display:'flex', gap:10, justifyContent:'flex-end', marginTop:22 }}>
                <button type="button" onClick={() => setShowForm(false)} disabled={saving} style={{ padding:'9px 16px', background:'transparent', border:'1px solid var(--border)', color:'var(--text)', borderRadius:5, cursor:saving ? 'wait' : 'pointer', fontSize:12 }}>Cancel</button>
                <button type="button" className="gold-btn" onClick={handleAdd} disabled={saving} aria-busy={saving} style={{ padding:'9px 18px', fontSize:12 }}>{saving ? 'Saving…' : 'Create bundle'}</button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {bundleToDelete && (
          <>
            <motion.div initial={{ opacity:0 }} animate={{ opacity:1 }} exit={{ opacity:0 }} onClick={() => { if (!deleting) setBundleToDelete(null); }} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.85)', zIndex:3000, backdropFilter:'blur(10px)' }} />
            <motion.div {...deleteDialog.dialogProps} aria-labelledby={deleteDialog.titleProps.id}
              initial={{ opacity:0, scale:0.9, y:'-50%', x:'-50%' }} animate={{ opacity:1, scale:1, y:'-50%', x:'-50%' }} exit={{ opacity:0, scale:0.9, y:'-50%', x:'-50%' }}
              style={{ position:'fixed', top:'50%', left:'50%', transform:'translate(-50%, -50%)', width:'90%', maxWidth:420, background:'var(--bg2)', border:'1px solid rgba(192,57,43,0.35)', borderRadius:12, padding:'28px 20px', zIndex:3001, textAlign:'center' }}
            >
              <h3 {...deleteDialog.titleProps} style={{ color:'var(--text)', fontSize:18, marginBottom:12 }}>Confirm bundle deletion</h3>
              <p style={{ color:'var(--text3)', fontSize:13, marginBottom:22 }}>Delete <strong style={{ color:'#fff' }}>{bundleToDelete.name}</strong>? Existing orders keep their prices.</p>
              <div style={{ display:'flex', gap:10, justifyContent:'center' }}>
                <button type="button" onClick={confirmDelete} disabled={deleting} style={{ flex:1, padding:'10px 0', background:'var(--red)', color:'var(--white)', borderRadius:6, fontWeight:600, cursor:deleting ? 'wait' : 'pointer', fontSize:13 }}>{deleting ? 'Deleting...' : 'Delete'}</button>
                <button type="button" onClick={() => setBundleToDelete(null)} disabled={deleting} style={{ flex:1, padding:'10px 0', background:'transparent', border:'1px solid var(--border)', color:'var(--text)', borderRadius:6, cursor:deleting ? 'wait' : 'pointer', fontSize:13 }}>Cancel</button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── GAME DISCOUNTS PANEL ─────────────────────────────────────────────────────
// Generates and manages the shared pool of percentage coupons that the Match &
// Unlock drawer game distributes to winners. No static code exists.
function gameCouponState(c, today) {
  const note = /^ZASHM_GAME:(available|assigned):/.exec(String(c.description || ''));
  const used = Number(c.usageCount || 0);
  const limit = Number(c.usageLimit || 0);
  if (used >= 1 || (limit > 0 && used >= limit)) return { key: 'redeemed', label: 'Used up', color: '#27ae60' };
  if (!c.active || !(c.startDate <= today && c.endDate >= today)) return { key: 'inactive', label: 'Paused / expired', color: 'var(--text3)' };
  if (note && note[1] === 'assigned') return { key: 'assigned', label: 'Given to player', color: 'var(--gold)' };
  if (note && note[1] === 'available') return { key: 'available', label: 'Ready', color: '#3498db' };
  return { key: 'other', label: '—', color: 'var(--text3)' };
}

function GameDiscountsPanel({ canEdit }) {
  const {
    gameCoupons, gameCouponsStats, gameCouponsConfig, gameCouponsLoadStatus, gameCouponsError,
    adminProducts, adminProductsLoadStatus, refreshAdminProducts,
    refreshGameCoupons, generateGameCoupons, updateGameCoupon, deleteGameCoupon, saveGameCouponConfig,
  } = useStore();
  const today = cairoTodayKey();
  const defaultEnd = useMemo(() => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 30);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }, [today]);
  const [form, setForm] = useState({ percentage: '10', count: '100', startDate: today, endDate: defaultEnd, mode: 'replace', minOrderAmount: '', maxDiscount: '' });
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [filter, setFilter] = useState('all');
  const [lastBatch, setLastBatch] = useState([]);
  const [copied, setCopied] = useState('');
  const [cfgDraft, setCfgDraft] = useState(null);
  const [cfgSaving, setCfgSaving] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const update = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const liveConfig = gameCouponsConfig || { enabled: true, scope: 'all', productIds: [], categories: [] };

  useEffect(() => {
    if (gameCouponsLoadStatus === 'idle') refreshGameCoupons();
    if (adminProductsLoadStatus === 'idle') refreshAdminProducts();
  }, [gameCouponsLoadStatus, refreshGameCoupons, adminProductsLoadStatus, refreshAdminProducts]);

  useEffect(() => {
    if (!cfgSaving) setCfgDraft({
      enabled: liveConfig.enabled !== false,
      scope: liveConfig.scope || 'all',
      productIds: Array.isArray(liveConfig.productIds) ? liveConfig.productIds.map(Number) : [],
      categories: Array.isArray(liveConfig.categories) ? liveConfig.categories.map(String) : [],
    });
  }, [liveConfig.enabled, liveConfig.scope, liveConfig.productIds, liveConfig.categories, cfgSaving]);

  const catalog = Array.isArray(adminProducts) ? adminProducts : [];
  const categories = [...new Set(catalog.map(p => String(p.category || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const filteredProducts = catalog.filter(p => {
    const q = productSearch.trim().toLowerCase();
    return !q || String(p.name || '').toLowerCase().includes(q) || String(p.category || '').toLowerCase().includes(q) || String(p.id) === q;
  });

  const rows = Array.isArray(gameCoupons) ? gameCoupons : [];
  const stats = gameCouponsStats || { total: 0, available: 0, assigned: 0, redeemed: 0, inactive: 0, lowStock: false, outOfStock: false, lowStockAt: 0, latestReady: 0 };
  const visible = rows.filter(c => filter === 'all' || gameCouponState(c, today).key === filter);

  const copy = async (text, key) => {
    const ok = await copyText(text);
    if (ok) { setCopied(key); setTimeout(() => setCopied(''), 1500); }
    else toast.error('Could not copy. Please copy manually.');
  };

  const handleGenerate = async () => {
    if (saving) return;
    const percentage = Number(form.percentage);
    const count = Number(form.count);
    if (form.percentage === '' || !Number.isFinite(percentage) || percentage <= 0 || percentage > 100 || Math.round(percentage * 100) !== percentage * 100) {
      toast.error('Enter a discount percentage between 0.01 and 100.'); return;
    }
    if (!Number.isInteger(count) || count < 1 || count > 500) { toast.error('Generate between 1 and 500 codes per batch.'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(form.endDate) || form.endDate < form.startDate) {
      toast.error('Choose valid start and end dates.'); return;
    }
    const minOrderAmount = form.minOrderAmount === '' ? 0 : Number(form.minOrderAmount);
    if (!Number.isFinite(minOrderAmount) || minOrderAmount < 0 || minOrderAmount > 10000000) {
      toast.error('Enter a valid minimum order amount.'); return;
    }
    const maxDiscount = form.maxDiscount === '' ? null : Number(form.maxDiscount);
    if (maxDiscount !== null && (!Number.isFinite(maxDiscount) || maxDiscount < 0 || maxDiscount > 10000000)) {
      toast.error('Enter a valid maximum discount cap.'); return;
    }
    setSaving(true);
    try {
      const res = await generateGameCoupons({
        percentage, count, startDate: form.startDate, endDate: form.endDate, mode: form.mode,
        minOrderAmount, maxDiscount: maxDiscount && maxDiscount > 0 ? maxDiscount : null,
      });
      setLastBatch(Array.isArray(res.codes) ? res.codes : []);
      toast.success(`Generated ${res.createdCount} unique ${percentage}% codes${res.deactivated ? ` and paused ${res.deactivated} old ones` : ''}.`);
    } catch (err) {
      toast.error((err && err.message) || 'Could not generate game discount codes.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (c) => {
    if (busyId === c.id) return;
    setBusyId(c.id);
    try {
      await updateGameCoupon(c.id, !c.active);
      toast.success(c.active ? 'Code paused.' : 'Code activated.');
    } catch (err) {
      toast.error((err && err.message) || 'Could not update the code.');
    } finally { setBusyId(null); }
  };

  const handleDelete = async (c) => {
    if (busyId === c.id) return;
    setBusyId(c.id);
    try {
      await deleteGameCoupon(c.id);
      toast.success('Unused code deleted.');
    } catch (err) {
      toast.error((err && err.message) || 'Could not delete the code.');
    } finally { setBusyId(null); }
  };

  const patchConfig = (patch) => setCfgDraft(d => ({ ...(d || liveConfig), ...patch }));
  const toggleId = (id) => setCfgDraft(d => {
    const list = Array.isArray(d.productIds) ? d.productIds.map(Number) : [];
    const next = list.includes(Number(id)) ? list.filter(n => n !== Number(id)) : [...list, Number(id)];
    return { ...d, productIds: next };
  });
  const toggleCategory = (name) => setCfgDraft(d => {
    const list = Array.isArray(d.categories) ? d.categories.map(String) : [];
    const next = list.includes(name) ? list.filter(n => n !== name) : [...list, name];
    return { ...d, categories: next };
  });

  const handleSaveConfig = async (overrides) => {
    if (cfgSaving) return;
    const draft = { ...(cfgDraft || liveConfig), ...(overrides || {}) };
    if (draft.scope === 'products' && (!draft.productIds || draft.productIds.length === 0)) {
      toast.error('Select at least one product for game discounts.'); return;
    }
    if (draft.scope === 'categories' && (!draft.categories || draft.categories.length === 0)) {
      toast.error('Select at least one category for game discounts.'); return;
    }
    setCfgSaving(true);
    try {
      await saveGameCouponConfig(draft);
      toast.success(draft.enabled === false
        ? 'Game discounts paused — no new game rewards or checkouts.'
        : 'Game discount settings saved.');
    } catch (err) {
      toast.error((err && err.message) || 'Could not save game settings.');
    } finally { setCfgSaving(false); }
  };

  const loading = gameCouponsLoadStatus === 'loading' || gameCouponsLoadStatus === 'idle';
  const failed = gameCouponsLoadStatus === 'error';
  const tileStyle = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '12px 14px' };

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
          <Gamepad2 size={18} style={{ color: 'var(--gold)' }} />
          <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 18, margin: 0 }}>Game Discounts</h2>
        </div>
        <p style={{ fontSize: 12, color: 'var(--text3)', lineHeight: 1.7, margin: '0 0 16px' }}>
          Match &amp; Unlock winners each receive one random, single-use code from the newest batch.
          Every code works once at checkout and stays valid for the selected products/categories only.
          Generating a new batch starts distribution from the new codes and pauses older ready codes by default;
          use Add only when you want to keep older ready codes as a backup. You will see a warning here when only
          10% or fewer codes remain in the latest batch so you can generate more before winners run out.
        </p>

        {!loading && !failed && (stats.outOfStock || stats.lowStock) && (
          <div role="alert" style={{ border: '1px solid rgba(243,156,18,0.45)', background: 'rgba(243,156,18,0.09)', borderRadius: 8, padding: '12px 14px', marginBottom: 16, display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <AlertCircle size={16} style={{ color: '#f39c12', flexShrink: 0, marginTop: 2 }} />
            <div style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--text)' }}>
              {stats.outOfStock ? (
                <>
                  <strong>No unused game codes are ready.</strong> Winners cannot receive a reward right now —
                  generate a new batch{stats.inactive > 0 ? ' or resume paused codes' : ''} to keep the game running.
                </>
              ) : (
                <>
                  <strong>Low stock:</strong> only {stats.latestReady || stats.available} unused {(stats.latestReady || stats.available) === 1 ? 'code is' : 'codes are'} left
                  in the latest batch (10% or fewer). Generate new codes now so the game does not run out.
                </>
              )}
            </div>
          </div>
        )}

        {/* Master switch + product/category targeting: pause the game instantly
            or restrict rewards to selected products without touching coupons. */}
        <div style={{ border: `1px solid ${(cfgDraft && cfgDraft.enabled === false) ? 'rgba(192,57,43,0.4)' : 'rgba(201,168,76,0.28)'}`, background: (cfgDraft && cfgDraft.enabled === false) ? 'rgba(192,57,43,0.06)' : 'rgba(201,168,76,0.05)', borderRadius: 8, padding: 14, marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Game status &amp; targeting</div>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>
                Pause hides the floating game and stops game coupon checkouts immediately. Targeting controls which products or categories can redeem a game code at checkout.
              </div>
            </div>
            {canEdit && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" disabled={cfgSaving} onClick={() => handleSaveConfig({ enabled: false })}
                  style={{ padding: '7px 12px', borderRadius: 5, fontSize: 11, cursor: cfgSaving ? 'wait' : 'pointer',
                    border: '1px solid rgba(192,57,43,0.45)', background: 'rgba(192,57,43,0.12)', color: '#e88b82' }}>
                  Pause game now
                </button>
                <button type="button" disabled={cfgSaving} onClick={() => handleSaveConfig({ enabled: true })}
                  style={{ padding: '7px 12px', borderRadius: 5, fontSize: 11, cursor: cfgSaving ? 'wait' : 'pointer',
                    border: '1px solid var(--border-gold)', background: 'rgba(201,168,76,0.12)', color: 'var(--gold-light)' }}>
                  Resume game
                </button>
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11, color: 'var(--text2)' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: (cfgDraft && cfgDraft.enabled === false) ? '#c0392b' : '#27ae60' }} />
              {(cfgDraft && cfgDraft.enabled === false) ? 'Paused' : 'Live'}
            </span>
            <span style={{ color: 'var(--text3)' }}>·</span>
            <label htmlFor="game-scope" style={{ color: 'var(--text3)' }}>Codes redeemable on:</label>
            <select id="game-scope" disabled={!canEdit || cfgSaving} value={(cfgDraft && cfgDraft.scope) || 'all'}
              onChange={e => patchConfig({ scope: e.target.value })}
              style={{ width: 'auto', minWidth: 190, padding: '6px 8px', fontSize: 11 }}>
              <option value="all">All products</option>
              <option value="categories">Selected categories only</option>
              <option value="products">Selected products only</option>
            </select>
            {canEdit && (
              <button type="button" className="gold-btn" disabled={cfgSaving} onClick={() => handleSaveConfig()}
                style={{ padding: '6px 12px', fontSize: 11 }}>{cfgSaving ? 'Saving...' : 'Save targeting'}</button>
            )}
          </div>
          {cfgDraft && cfgDraft.scope === 'categories' && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
              {categories.length === 0 && <span style={{ fontSize: 11, color: 'var(--text3)' }}>No categories found in the catalogue.</span>}
              {categories.map(name => {
                const on = (cfgDraft.categories || []).includes(name);
                return (
                  <button key={name} type="button" disabled={!canEdit || cfgSaving} onClick={() => toggleCategory(name)}
                    aria-pressed={on} style={{ padding: '5px 10px', borderRadius: 4, fontSize: 11, cursor: (!canEdit || cfgSaving) ? 'default' : 'pointer',
                      border: `1px solid ${on ? 'var(--gold)' : 'var(--border)'}`,
                      background: on ? 'rgba(201,168,76,0.14)' : 'transparent', color: on ? 'var(--gold-light)' : 'var(--text2)' }}>
                    {on ? '✓ ' : ''}{name}
                  </button>
                );
              })}
            </div>
          )}
          {cfgDraft && cfgDraft.scope === 'products' && (
            <div style={{ marginTop: 10 }}>
              <input type="search" value={productSearch} onChange={e => setProductSearch(e.target.value)}
                placeholder="Search products by name, category or id..." aria-label="Search products for game discount targeting"
                style={{ width: '100%', maxWidth: 360, marginBottom: 8, fontSize: 11, padding: '7px 10px' }} />
              <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                {filteredProducts.length === 0 && <p style={{ fontSize: 11, color: 'var(--text3)', padding: 10, margin: 0 }}>No matching products.</p>}
                {filteredProducts.map(p => {
                  const on = (cfgDraft.productIds || []).map(Number).includes(Number(p.id));
                  return (
                    <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', fontSize: 11,
                      borderBottom: '1px solid var(--border)', cursor: (!canEdit || cfgSaving) ? 'default' : 'pointer', color: 'var(--text2)' }}>
                      <input type="checkbox" disabled={!canEdit || cfgSaving} checked={on} onChange={() => toggleId(p.id)} />
                      <span style={{ flex: 1 }}>{p.name}</span>
                      <span style={{ color: 'var(--text3)', fontSize: 10 }}>{p.category} · #{p.id}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12, marginBottom: 14 }}>
          <div>
            <label htmlFor="game-pct" style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, textTransform: 'uppercase' }}>Discount % *</label>
            <input id="game-pct" type="number" min="0.01" max="100" step="0.01" disabled={!canEdit || saving}
              value={form.percentage} onChange={e => update('percentage', e.target.value)} placeholder="10" style={{ width: '100%' }} />
          </div>
          <div>
            <label htmlFor="game-count" style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, textTransform: 'uppercase' }}>Codes to generate *</label>
            <input id="game-count" type="number" min="1" max="500" step="1" disabled={!canEdit || saving}
              value={form.count} onChange={e => update('count', e.target.value)} placeholder="100" style={{ width: '100%' }} />
          </div>
          <div>
            <label style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, textTransform: 'uppercase' }}>Start</label>
            <DateField value={form.startDate} onChange={v => update('startDate', v)} ariaLabel="Game discount start date"
              rangeStart={form.startDate} rangeEnd={form.endDate} />
          </div>
          <div>
            <label style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, textTransform: 'uppercase' }}>End</label>
            <DateField value={form.endDate} onChange={v => update('endDate', v)} ariaLabel="Game discount end date"
              minDate={form.startDate} rangeStart={form.startDate} rangeEnd={form.endDate} align="right" />
          </div>
          <div>
            <label htmlFor="game-mode" style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, textTransform: 'uppercase' }}>Batch mode</label>
            <select id="game-mode" value={form.mode} disabled={!canEdit || saving} onChange={e => update('mode', e.target.value)} style={{ width: '100%' }}>
              <option value="replace">Replace batch — distribute new codes first, pause old ready codes</option>
              <option value="add">Add — new codes first, keep old ready codes as backup</option>
            </select>
          </div>
          <div>
            <label htmlFor="game-min" style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, textTransform: 'uppercase' }}>Min order (EGP, optional)</label>
            <input id="game-min" type="number" min="0" step="1" disabled={!canEdit || saving}
              value={form.minOrderAmount} onChange={e => update('minOrderAmount', e.target.value)} placeholder="No minimum" style={{ width: '100%' }} />
          </div>
          <div>
            <label htmlFor="game-cap" style={{ fontSize: 10, color: 'var(--text3)', display: 'block', marginBottom: 5, textTransform: 'uppercase' }}>Max discount (EGP, optional)</label>
            <input id="game-cap" type="number" min="0" step="1" disabled={!canEdit || saving}
              value={form.maxDiscount} onChange={e => update('maxDiscount', e.target.value)} placeholder="No cap" style={{ width: '100%' }} />
          </div>
        </div>

        {canEdit && (
          <button type="button" className="gold-btn" disabled={saving}
            onClick={handleGenerate} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '9px 18px', opacity: saving ? 0.6 : 1 }}>
            <Plus size={14} /> {saving ? 'Generating...' : `Generate ${form.count || 50} codes`}
          </button>
        )}

        <div style={{ marginTop: 14, border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', background: 'var(--bg3)' }}>
          <div style={{ fontSize: 11, color: 'var(--gold-light)', fontWeight: 600, marginBottom: 6 }}>Marketing playbook</div>
          <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11, lineHeight: 1.8, color: 'var(--text3)' }}>
            <li>Use <strong>Selected products</strong> or <strong>Selected categories</strong> to push slow-moving stock or high-margin pieces without discounting the whole catalogue.</li>
            <li>Set a short date window (24–72 hours) for urgency, then use <strong>Replace</strong> to rotate to a fresh percentage or new target group.</li>
            <li>Add a <strong>Min order</strong> (e.g. 1,500 EGP) to lift basket size, or a <strong>Max discount</strong> cap to protect margin on high-ticket items.</li>
            <li>Promote the floating game icon on every storefront page and WhatsApp as “Play &amp; Unlock” — the reward code is only revealed to winners, so it never leaks into public posts.</li>
            <li>Watch <strong>Given to players</strong> and <strong>Used up</strong>, and act on the low-stock warning before ready codes reach zero. Each code is single-use.</li>
          </ul>
        </div>

        {lastBatch.length > 0 && (
          <div style={{ marginTop: 14, border: '1px solid rgba(201,168,76,0.3)', background: 'rgba(201,168,76,0.06)', borderRadius: 8, padding: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
              <span style={{ fontSize: 11, color: 'var(--gold-light)' }}>Latest batch — {lastBatch.length} unique codes</span>
              <button type="button" className="outline-btn" onClick={() => copy(lastBatch.join('\n'), 'batch')} style={{ padding: '5px 10px', fontSize: 10 }}>
                {copied === 'batch' ? 'Copied all' : 'Copy all codes'}
              </button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {lastBatch.map(code => (
                <button key={code} type="button" onClick={() => copy(code, code)}
                  title="Copy code" style={{ fontFamily: 'monospace', fontSize: 11, letterSpacing: 0.5, padding: '4px 8px', borderRadius: 4,
                    border: '1px solid var(--border)', background: 'var(--bg3)', color: 'var(--text2)', cursor: 'pointer' }}>
                  {copied === code ? '✓ ' : ''}{code}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
        {[
          ['Ready', stats.available, '#3498db'],
          ['Given to players', stats.assigned, 'var(--gold)'],
          ['Used up', stats.redeemed, '#27ae60'],
          ['Paused / expired', stats.inactive, 'var(--text3)'],
          ['Total', stats.total, 'var(--text)'],
        ].map(([label, value, color]) => (
          <div key={label} style={tileStyle}>
            <div style={{ fontSize: 10, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: 1 }}>{label}</div>
            <div style={{ fontSize: 22, fontFamily: 'var(--font-display)', color, marginTop: 4 }}>{value}</div>
          </div>
        ))}
      </div>

      {failed && (
        <div role="alert" style={{ border: '1px solid rgba(192,57,43,0.35)', background: 'rgba(192,57,43,0.07)', borderRadius: 8, padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <p style={{ fontSize: 12, color: 'var(--red-light)', margin: 0 }}>
            <AlertCircle size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            Could not load game discounts{gameCouponsError ? ` — ${gameCouponsError}` : ''}
          </p>
          <button type="button" onClick={refreshGameCoupons} style={{ padding: '5px 12px', background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--text2)', cursor: 'pointer', fontSize: 11 }}>Retry</button>
        </div>
      )}

      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 15, margin: 0 }}>Game coupon pool</h3>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {[['all', 'All'], ['available', 'Ready'], ['assigned', 'Given'], ['redeemed', 'Used'], ['inactive', 'Paused']].map(([key, label]) => (
              <button key={key} type="button" onClick={() => setFilter(key)}
                style={{ padding: '5px 10px', borderRadius: 4, fontSize: 10, cursor: 'pointer',
                  border: `1px solid ${filter === key ? 'var(--gold)' : 'var(--border)'}`,
                  background: filter === key ? 'rgba(201,168,76,0.12)' : 'transparent',
                  color: filter === key ? 'var(--gold-light)' : 'var(--text3)' }}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {loading && <p role="status" style={{ fontSize: 12, color: 'var(--text3)' }}>Loading game discounts...</p>}
        {!loading && !failed && visible.length === 0 && (
          <DashEmpty icon={Gamepad2} title="No game codes yet"
            hint="Choose a percentage and generate your first batch of unique game discount codes." />
        )}
        {!loading && !failed && visible.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--text3)', fontSize: 10, textTransform: 'uppercase', letterSpacing: 1 }}>
                  <th style={{ padding: '8px 6px' }}>Code</th>
                  <th style={{ padding: '8px 6px' }}>Value</th>
                  <th style={{ padding: '8px 6px' }}>Status</th>
                  <th style={{ padding: '8px 6px' }}>Valid</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(c => {
                  const st = gameCouponState(c, today);
                  return (
                    <tr key={c.id} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '9px 6px', fontFamily: 'monospace', letterSpacing: 0.5, whiteSpace: 'nowrap' }}>
                        {c.code}
                        <button type="button" onClick={() => copy(c.code, c.code)} title="Copy code"
                          style={{ marginLeft: 6, background: 'none', border: 'none', color: 'var(--gold)', cursor: 'pointer', fontSize: 10 }}>
                          {copied === c.code ? 'Copied' : 'Copy'}
                        </button>
                      </td>
                      <td style={{ padding: '9px 6px', color: 'var(--gold-light)' }}>
                        {c.value}%
                        <div style={{ fontSize: 10, color: 'var(--text3)' }}>
                          {c.usageCount || 0} / {c.usageLimit || 1} used{Number(c.usageLimit) >= 1000000 ? ' · legacy' : ' · single use'}
                        </div>
                      </td>
                      <td style={{ padding: '9px 6px', color: st.color, whiteSpace: 'nowrap' }}>{st.label}</td>
                      <td style={{ padding: '9px 6px', color: 'var(--text3)', whiteSpace: 'nowrap', fontSize: 11 }}>{c.startDate} → {c.endDate}</td>
                      <td style={{ padding: '9px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {canEdit && st.key !== 'redeemed' && (
                          <button type="button" disabled={busyId === c.id} onClick={() => handleToggle(c)}
                            style={{ background: 'none', border: 'none', color: 'var(--text2)', cursor: 'pointer', fontSize: 11, marginRight: 10 }}>
                            {c.active ? 'Pause' : 'Resume'}
                          </button>
                        )}
                        {canEdit && st.key === 'available' && (
                          <button type="button" disabled={busyId === c.id} onClick={() => handleDelete(c)}
                            aria-label={`Delete unused code ${c.code}`} title="Delete unused code"
                            style={{ background: 'none', border: 'none', color: '#e74c3c', cursor: 'pointer', fontSize: 11 }}>
                            <Trash2 size={12} />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── ANALYTICS PANEL ──────────────────────────────────────────────────────────
function AnalyticsPanel() {
  const {
    orders, products,
    refreshOrders, ordersLoading, ordersError, ordersLiveStatus,
    refreshProducts, productsLoadStatus, productsError,
  } = useStore();
  const [range, setRange] = useState('7d');
  const [analyticsAttempted, setAnalyticsAttempted] = useState(false);
  useEffect(() => {
    let cancelled = false;
    // KPIs need both a full orders snapshot and the catalogue; the compact
    // root poll supplies neither, so request them explicitly once.
    Promise.all([refreshProducts(), refreshOrders()])
      .catch(() => {})
      .finally(() => { if (!cancelled) setAnalyticsAttempted(true); });
    return () => { cancelled = true; };
  }, []);

  const report = useMemo(
    () => computeAnalyticsReport(orders, products, range),
    [orders, products, range],
  );

  const rangeLabel = RANGE_OPTIONS.find((r) => r.key === range);
  const maxProductRevenue = useMemo(
    () => Math.max(...report.topProducts.map((p) => p.revenue), 1),
    [report.topProducts],
  );
  const maxCategoryRevenue = useMemo(
    () => Math.max(...report.categoryRevenue.map((c) => c.revenue), 1),
    [report.categoryRevenue],
  );
  const hasSeriesData = report.series.some((p) => p.value > 0 || p.orders > 0);

  // Zero-valued KPIs and empty charts are only meaningful once both loads
  // settled successfully; otherwise they misreport a failure as no sales.
  const ordersFailed = Boolean(ordersError) || ordersLiveStatus === 'unauthorized';
  const productsFailed = productsLoadStatus === 'error';
  const analyticsLoading = !analyticsAttempted || ordersLoading
    || productsLoadStatus === 'loading' || productsLoadStatus === 'idle';
  const showAnalyticsError = !analyticsLoading && (ordersFailed || productsFailed);

  const kpis = [
    { labelEn: 'Total Sales', value: fmtEGP(report.totalValue), sub: 'Non-cancelled · COD', color: KPI_TONES.gold, icon: TrendingUp, delta: report.totalDeltaPct },
    { labelEn: 'Orders', value: String(report.orderCount), sub: 'All statuses in range', color: KPI_TONES.text, icon: ShoppingCart, delta: report.orderDeltaPct },
    { labelEn: 'Average Order Value', value: fmtEGP(report.aov), sub: 'Total Sales ÷ Orders', color: KPI_TONES.soft, icon: BarChart2 },
    { labelEn: 'Items Sold', value: report.itemsSold.toLocaleString('en-US'), sub: 'Units across orders', color: KPI_TONES.muted, icon: Package2 },
    { labelEn: 'Unique Customers', value: report.uniqueCustomers.toLocaleString('en-US'), sub: 'By phone / name', color: KPI_TONES.soft, icon: Users },
    { labelEn: 'Returning Customer Rate', value: `${report.returningRate}%`, sub: `${report.returningCustomers} with more than one order`, color: KPI_TONES.gold, icon: RefreshCw },
    { labelEn: 'Fulfilment Rate', value: `${report.fulfilmentRate}%`, sub: `${report.fulfilledCount} delivered of ${report.orderCount}`, color: KPI_TONES.gold, icon: CheckCircle },
    { labelEn: 'Cancellation Rate', value: `${report.cancellationRate}%`, sub: `${report.cancelledCount} cancelled`, color: KPI_TONES.muted, icon: XCircle },
  ];

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 600, marginBottom: 2 }}>Analytics</h2>
          <p style={{ fontSize: 11, color: 'var(--text3)' }}>
            Analytics · {rangeLabel ? `${rangeLabel.labelEn}` : ''}
          </p>
        </div>
        <div className="zshm-admin-filter-scroll" style={{ display: 'flex', gap: 2, background: 'var(--bg)', padding: 2, borderRadius: 6, border: '1px solid var(--border)', overflowX: 'auto' }}>
          {RANGE_OPTIONS.map((r) => (
            <button key={r.key} type="button" onClick={() => setRange(r.key)} aria-label={`Show ${r.labelEn}`}
              style={{ padding: '4px 10px', borderRadius: 4, fontSize: 10, fontWeight: 600, cursor: 'pointer', border: 'none', background: range === r.key ? 'var(--gold)' : 'transparent', color: range === r.key ? 'var(--bg)' : 'var(--text3)', whiteSpace: 'nowrap' }}>
              {r.labelEn}
            </button>
          ))}
        </div>
      </div>

      {analyticsLoading ? (
        <div role="status" style={{ padding:24, textAlign:'center', color:'var(--text3)', fontSize:12, background:'var(--surface)', border:'1px solid var(--border)', borderRadius:10 }}>Loading orders and products…</div>
      ) : showAnalyticsError ? (
        <div style={{ display:'grid', gap:10 }}>
          {ordersFailed && (
            <div role="alert" style={{ border:'1px solid rgba(231,76,60,0.35)', background:'rgba(231,76,60,0.07)', borderRadius:8, padding:'10px 14px', display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap' }}>
              <p style={{ fontSize:12, color:'#e74c3c', display:'flex', alignItems:'center', gap:6 }}>
                <AlertCircle size={14} /> Could not load orders — {ordersError || 'This session cannot read orders.'}
              </p>
              <button type="button" onClick={refreshOrders} style={{ padding:'5px 12px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:11 }}>Retry</button>
            </div>
          )}
          {productsFailed && (
            <div role="alert" style={{ border:'1px solid rgba(231,76,60,0.35)', background:'rgba(231,76,60,0.07)', borderRadius:8, padding:'10px 14px', display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap' }}>
              <p style={{ fontSize:12, color:'#e74c3c', display:'flex', alignItems:'center', gap:6 }}>
                <AlertCircle size={14} /> Could not load products — {productsError || 'Please try again.'}
              </p>
              <button type="button" onClick={refreshProducts} style={{ padding:'5px 12px', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text2)', cursor:'pointer', fontSize:11 }}>Retry</button>
            </div>
          )}
        </div>
      ) : (
        <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        {kpis.map(({ labelEn, value, sub, color, icon: Icon, delta }, i) => (
          <motion.div key={labelEn} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}
            style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '14px 14px 12px', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <div style={{ width: 30, height: 30, borderRadius: 8, background: KPI_TONE_BACKGROUNDS[color] || 'var(--bg4)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Icon size={15} color={color === KPI_TONES.text ? KPI_TONES.soft : color} />
              </div>
              {delta !== undefined && <KpiDelta pct={delta} />}
            </div>
            <div dir="ltr" style={{ fontSize: 19, fontWeight: 600, fontFamily: 'var(--font-display)', color, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{value}</div>
            <p style={{ fontSize: 12, fontWeight: 600, marginTop: 3 }}>{labelEn}</p>
            <p style={{ fontSize: 10, color: 'var(--text3)', marginTop: 1 }}>{sub}</p>
          </motion.div>
        ))}
      </div>

      <Card title="Sales over time">
        <div style={{ width: '100%', height: 280 }}>
          {hasSeriesData ? (
            <React.Suspense fallback={<div role="status" style={{ color:'var(--text3)', fontSize:12, textAlign:'center', paddingTop:80 }}>Loading chart…</div>}>
              <AdminCharts series={report.series} gradientId="analyticsSalesGrad" />
            </React.Suspense>
          ) : (
            <DashEmpty icon={BarChart2} title="No orders in this period"
              hint="Choose another date range above or wait for the first order." />
          )}
        </div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)', fontSize: 11, color: 'var(--text3)' }}>
          <span>Sales = total value of non-cancelled orders (COD — not counted as collected until delivery).</span>
          <span style={{ color: 'var(--text2)', display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
            <span>Delivered: <strong dir="ltr" style={{ color: '#27ae60' }}>{fmtEGP(report.deliveredSales)}</strong></span>
            <span>·</span>
            <span>Pending/processing: <strong dir="ltr" style={{ color: '#f39c12' }}>{fmtEGP(report.pendingValue)}</strong></span>
            <span>·</span>
            <span>Cancelled: <strong dir="ltr" style={{ color: '#e74c3c' }}>{fmtEGP(report.cancelledValue)}</strong></span>
          </span>
        </div>
      </Card>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
        <Card title="Top products by revenue">
          {report.topProducts.length === 0 ? (
            <p style={{ fontSize: 12, color: 'var(--text3)', padding: '8px 0' }}>No sales in this period.</p>
          ) : report.topProducts.map((p, i) => (
            <div key={`${p.name}-${i}`} style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 5 }}>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: 12, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</p>
                  <p style={{ fontSize: 10, color: 'var(--text3)' }}>{p.category} · {p.count} sold</p>
                </div>
                <span dir="ltr" style={{ color: 'var(--gold)', fontSize: 12, flexShrink: 0 }}>{fmtEGP(p.revenue)}</span>
              </div>
              <div style={{ height: 4, background: 'var(--border)', borderRadius: 3, overflow: 'hidden' }}>
                <motion.div initial={{ width: 0 }} animate={{ width: `${(p.revenue / maxProductRevenue) * 100}%` }} transition={{ delay: 0.1 + i * 0.05, duration: 0.6 }}
                  style={{ height: '100%', background: 'linear-gradient(to right, var(--gold-dark), var(--gold))', borderRadius: 3 }} />
              </div>
            </div>
          ))}
        </Card>

        <Card title="Revenue by category">
          {report.categoryRevenue.length === 0 ? (
            <p style={{ fontSize: 12, color: 'var(--text3)', padding: '8px 0' }}>No data in this period.</p>
          ) : report.categoryRevenue.map((c, i) => (
            <div key={`${c.name}-${i}`} style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ fontSize: 12 }}>{c.name}</span>
                <span dir="ltr" style={{ fontSize: 11, color: 'var(--text3)' }}>{fmtEGP(c.revenue)}</span>
              </div>
              <div style={{ height: 4, background: 'var(--border)', borderRadius: 3, overflow: 'hidden' }}>
                <motion.div initial={{ width: 0 }} animate={{ width: `${(c.revenue / maxCategoryRevenue) * 100}%` }} transition={{ delay: 0.1 + i * 0.05, duration: 0.6 }}
                  style={{ height: '100%', background: 'linear-gradient(to right, var(--gold-dark), var(--gold))', borderRadius: 3 }} />
              </div>
            </div>
          ))}
        </Card>
      </div>

      <Card title="Orders by status">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
          {report.statusBreakdown.map((s) => (
            <div key={s.status} style={{ background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: 8, padding: '12px 14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 8 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: STATUS_COLORS[s.status] || 'var(--text3)' }} />
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text2)' }}>{s.status}</span>
              </div>
              <p style={{ fontSize: 18, fontWeight: 600, fontFamily: 'var(--font-display)', color: 'var(--text)' }}>{s.count}</p>
              <p dir="ltr" style={{ fontSize: 10, color: 'var(--text3)', marginTop: 2 }}>{fmtEGP(s.value)}</p>
            </div>
          ))}
        </div>
      </Card>
        </>
      )}
    </div>
  );
}
// ─── ReviewsPanel — moderate customer reviews ───────────────────────────────

function ReviewsPanel({ canEdit, onCountsChange }) {
  const [status, setStatus] = useState('pending');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reviews, setReviews] = useState([]);
  const [counts, setCounts] = useState({ pending: 0, approved: 0, rejected: 0, total: 0 });
  const [busyId, setBusyId] = useState(null);
  const [deleteId, setDeleteId] = useState(null);
  // A customer photo opened full size, with the thumbnail it came from so focus
  // returns there when the moderator closes it.
  const [lightboxPhoto, setLightboxPhoto] = useState(null);

  const load = useCallback(async (nextStatus) => {
    setLoading(true);
    setError('');
    try {
      const payload = await api.get(`/admin/reviews?status=${encodeURIComponent(nextStatus)}`);
      setReviews(Array.isArray(payload && payload.reviews) ? payload.reviews : []);
      const nextCounts = (payload && payload.counts) || { pending: 0, approved: 0, rejected: 0, total: 0 };
      setCounts(nextCounts);
      if (onCountsChange) onCountsChange(Number(nextCounts.pending) || 0);
    } catch (err) {
      setError((err && err.message) || 'Could not load reviews.');
      setReviews([]);
    } finally {
      setLoading(false);
    }
  }, [onCountsChange]);

  useEffect(() => { load(status); }, [status, load]);

  const changeStatus = async (review, next) => {
    if (!canEdit || busyId) return;
    setBusyId(review.id);
    try {
      await api.patch('/admin/reviews', { id: review.id, status: next });
      toast.success(
        next === 'approved' ? 'Review approved and published.'
          : next === 'rejected' ? 'Review hidden from the store.'
            : 'Review moved back to pending.'
      );
      await load(status);
    } catch (err) {
      toast.error((err && err.message) || 'Could not update the review.');
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (review) => {
    if (!canEdit || busyId) return;
    setDeleteId(null);
    setBusyId(review.id);
    try {
      await api.del('/admin/reviews', { id: review.id });
      toast.success('Review deleted.');
      await load(status);
    } catch (err) {
      toast.error((err && err.message) || 'Could not delete the review.');
    } finally {
      setBusyId(null);
    }
  };

  const actionStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '5px 10px',
    borderRadius: 5,
    fontSize: 11,
    fontWeight: 500,
    cursor: 'pointer',
    background: 'var(--bg3)',
    border: '1px solid var(--border)',
    color: 'var(--text2)',
  };

  const tabs = [
    ['pending', 'Pending'],
    ['approved', 'Approved'],
    ['rejected', 'Rejected'],
  ];

  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 18 }}>
        {tabs.map(([id, label]) => {
          const active = status === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setStatus(id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '7px 14px',
                borderRadius: 999,
                fontSize: 12,
                cursor: 'pointer',
                background: active ? 'rgba(201,168,76,0.14)' : 'transparent',
                border: `1px solid ${active ? 'rgba(201,168,76,0.45)' : 'var(--border)'}`,
                color: active ? 'var(--gold)' : 'var(--text2)',
              }}
            >
              {label}
              <span style={{ fontSize: 10, fontWeight: 700, opacity: 0.8 }}>{counts[id] || 0}</span>
            </button>
          );
        })}
      </div>

      {loading && reviews.length === 0 && (
        <div style={{ display: 'grid', gap: 12 }} aria-busy="true" aria-label="Loading reviews">
          {[0, 1, 2].map((i) => (
            <div key={i} className="admin-skeleton" style={{ height: 96, borderRadius: 8 }} />
          ))}
        </div>
      )}

      {loading && reviews.length > 0 && (
        <p style={{ fontSize: 11, color: 'var(--text3)', margin: '0 0 10px' }}>Refreshing…</p>
      )}

      {!loading && error && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 16 }}>
          <AlertCircle size={16} color="#e74c3c" />
          <span style={{ fontSize: 12, color: 'var(--text2)' }}>{error}</span>
          <button type="button" onClick={() => load(status)} style={{ ...actionStyle, marginLeft: 'auto' }}>
            <RefreshCw size={12} /> Retry
          </button>
        </div>
      )}

      {!loading && !error && reviews.length === 0 && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10 }}>
          <DashEmpty
            icon={MessageSquare}
            title={status === 'pending' ? 'No reviews waiting' : `No ${status} reviews`}
            hint={status === 'pending'
              ? 'New customer reviews appear here for approval.'
              : 'Nothing to show in this tab yet.'}
          />
        </div>
      )}

      {!error && reviews.length > 0 && (
        <div style={{ display: 'grid', gap: 12 }}>
          {reviews.map((review) => (
            <motion.div
              key={review.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 14 }}
            >
              <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                {review.productImage ? (
                  <img
                    src={review.productImage}
                    alt=""
                    style={{ width: 44, height: 54, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--border)', flexShrink: 0 }}
                  />
                ) : (
                  <div style={{ width: 44, height: 54, borderRadius: 4, background: 'var(--bg3)', flexShrink: 0 }} />
                )}

                <div style={{ flex: 1, minWidth: 180 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13 }}>{review.name}</strong>
                    {review.phone && (
                      <a
                        href={`https://wa.me/${String(review.phone).replace(/\D/g, '').replace(/^0/, '20')}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ fontSize: 11, color: 'var(--gold)', textDecoration: 'none', border: '1px solid var(--border-gold, rgba(201,168,76,0.4))', borderRadius: 4, padding: '2px 8px' }}
                        title="Open WhatsApp chat with this customer (admin only)"
                      >
                        {review.phone}
                      </a>
                    )}
                    <StarRating rating={review.rating} size={12} />
                    <span style={{ fontSize: 10, color: 'var(--text3)' }}>
                      {review.productName || `Product #${review.productId}`}
                    </span>
                  </div>
                  <p style={{ fontSize: 12.5, lineHeight: 1.65, color: 'var(--text2)', margin: '7px 0 0', overflowWrap: 'anywhere' }}>
                    {review.comment}
                  </p>
                  {review.photoUrl && (
                    <button
                      type="button"
                      className="review-photo-thumb"
                      aria-haspopup="dialog"
                      aria-label={`Open the photo attached by ${review.name}`}
                      onClick={(event) => setLightboxPhoto({
                        src: review.photoUrl,
                        alt: `Photo attached by ${review.name}`,
                        caption: [review.name, review.productName || `Product #${review.productId}`].filter(Boolean).join(' · '),
                        returnTo: event.currentTarget,
                      })}
                    >
                      <img
                        src={review.photoUrl}
                        alt={`Photo attached by ${review.name}`}
                        loading="lazy"
                        decoding="async"
                        style={{ width: 72, height: 90, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg3)' }}
                      />
                    </button>
                  )}
                  <p style={{ fontSize: 10, color: 'var(--text3)', margin: '6px 0 0' }}>
                    Submitted {review.createdAt ? new Date(review.createdAt).toLocaleString('en-GB') : '—'}
                    {review.publishedAt ? ` · Published ${new Date(review.publishedAt).toLocaleDateString('en-GB')}` : ''}
                  </p>
                </div>
              </div>

              {canEdit && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                  {review.status !== 'approved' && (
                    <button type="button" disabled={busyId === review.id} onClick={() => changeStatus(review, 'approved')} style={{ ...actionStyle, color: '#27ae60', borderColor: 'rgba(39,174,96,0.4)' }}>
                      <CheckCircle size={12} /> Approve
                    </button>
                  )}
                  {review.status !== 'rejected' && (
                    <button type="button" disabled={busyId === review.id} onClick={() => changeStatus(review, 'rejected')} style={{ ...actionStyle, color: '#f39c12', borderColor: 'rgba(243,156,18,0.4)' }}>
                      <Eye size={12} /> Hide
                    </button>
                  )}
                  {review.status === 'rejected' && (
                    <button type="button" disabled={busyId === review.id} onClick={() => changeStatus(review, 'pending')} style={actionStyle}>
                      <Clock size={12} /> Move to pending
                    </button>
                  )}

                  {deleteId === review.id ? (
                    <>
                      <span style={{ fontSize: 11, color: '#e74c3c', alignSelf: 'center' }}>Delete permanently?</span>
                      <button type="button" disabled={busyId === review.id} onClick={() => remove(review)} style={{ ...actionStyle, color: '#e74c3c', borderColor: 'rgba(231,76,60,0.4)' }}>
                        Yes, delete
                      </button>
                      <button type="button" onClick={() => setDeleteId(null)} style={actionStyle}>Cancel</button>
                    </>
                  ) : (
                    <button type="button" disabled={busyId === review.id} onClick={() => setDeleteId(review.id)} style={{ ...actionStyle, marginLeft: 'auto', color: '#e74c3c' }}>
                      <Trash2 size={12} /> Delete
                    </button>
                  )}
                </div>
              )}
            </motion.div>
          ))}
        </div>
      )}

      <PhotoLightbox photo={lightboxPhoto} onClose={() => setLightboxPhoto(null)} />
    </div>
  );
}
