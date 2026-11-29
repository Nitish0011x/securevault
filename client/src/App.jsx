import { useEffect, useState } from 'react';
import { useAuth } from './auth.jsx';
import { ActivityPage } from './pages/Activity.jsx';
import { AdminPage } from './pages/Admin.jsx';
import { ForgotPage, LoginPage, RegisterPage, VerifyPage } from './pages/AuthPages.jsx';
import { DashboardPage } from './pages/Dashboard.jsx';
import { PublicSharePage } from './pages/PublicShare.jsx';
import { SettingsPage } from './pages/Settings.jsx';
import { SharesPage } from './pages/Shares.jsx';
import { TrashPage } from './pages/Trash.jsx';
import { VaultPage } from './pages/Vault.jsx';
import { Link, navigate, useLocation } from './router.jsx';
import { Icon, Logo, Spinner, useTheme, useUI } from './ui.jsx';

const NAV = [
  ['/', 'Dashboard', 'home'],
  ['/vault', 'My vault', 'folder'],
  ['/shares', 'Shared links', 'share'],
  ['/trash', 'Trash', 'trash'],
  ['/activity', 'Activity', 'activity'],
  ['/settings', 'Settings', 'settings'],
];

function Layout({ pathname, children }) {
  const { user, signOut } = useAuth();
  const { toast } = useUI();
  const [theme, setTheme] = useTheme();
  const [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [pathname]);

  const items = user.role === 'admin' ? [...NAV, ['/admin', 'Admin', 'users']] : NAV;
  const active = (to) => (to === '/' ? pathname === '/' : pathname.startsWith(to));
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);

  return (
    <div className="layout">
      <header className="topbar">
        <button className="icon-btn menu-btn" onClick={() => setMenu(!menu)} aria-label="Menu" aria-expanded={menu}><Icon name="menu" /></button>
        <Link to="/" className="brand"><Logo /><span>SecureVault</span></Link>
        <div className="grow" />
        <button className="icon-btn" onClick={() => setTheme(dark ? 'light' : 'dark')} aria-label="Toggle dark mode"><Icon name={dark ? 'sun' : 'moon'} /></button>
        <div className="avatar" title={user.email} aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</div>
        <button className="btn btn-ghost" onClick={async () => { await signOut(); toast('Signed out', 'info'); navigate('/login'); }}><Icon name="logout" size={16} /> <span className="hide-sm">Sign out</span></button>
      </header>
      <div className="body">
        <nav className={`sidenav ${menu ? 'open' : ''}`} aria-label="Main">
          {items.map(([to, label, icon]) => (
            <Link key={to} to={to} className={`nav-item ${active(to) ? 'active' : ''}`} aria-current={active(to) ? 'page' : undefined}><Icon name={icon} size={18} /> {label}</Link>
          ))}
        </nav>
        <main className="content" id="main">{children}</main>
      </div>
    </div>
  );
}

const PUBLIC_ONLY = ['/login', '/register', '/forgot'];

export default function App() {
  const { user, ready } = useAuth();
  const { pathname } = useLocation();

  // Public share pages never need the account session.
  const shareMatch = /^\/s\/([^/]+)\/?$/.exec(pathname);
  if (shareMatch) return <PublicSharePage token={shareMatch[1]} />;

  if (!ready) return <div className="splash"><Spinner /></div>;

  if (!user) {
    const pages = { '/login': <LoginPage />, '/register': <RegisterPage />, '/forgot': <ForgotPage /> };
    if (!PUBLIC_ONLY.includes(pathname)) { queueMicrotask(() => navigate('/login', { replace: true })); return null; }
    return pages[pathname];
  }

  if (PUBLIC_ONLY.includes(pathname)) { queueMicrotask(() => navigate('/', { replace: true })); return null; }

  const routes = {
    '/': <DashboardPage />,
    '/vault': <VaultPage />,
    '/shares': <SharesPage />,
    '/trash': <TrashPage />,
    '/activity': <ActivityPage />,
    '/settings': <SettingsPage />,
    ...(user.role === 'admin' ? { '/admin': <AdminPage /> } : {}),
  };
  const page = routes[pathname.replace(/\/$/, '') || '/'];
  return (
    <Layout pathname={pathname}>
      {page || (
        <div className="page"><div className="empty"><h1>Page not found</h1><p className="muted"><Link to="/">Go to dashboard</Link></p></div></div>
      )}
    </Layout>
  );
}
