import { useEffect, useState } from 'react';
import { NavLink, Outlet, Link, useLocation } from 'react-router-dom';
import { LayoutDashboard, History, FileCode2, Settings, LogOut, Users, ChevronDown, Plus, ShieldCheck, Check, Building2, Activity, User } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { useRovingFocus } from '../hooks/useRovingFocus';
import { ThemeToggle, SkipLink } from './ui';
import BrandLogo from './BrandLogo';
import toast from 'react-hot-toast';

const navItems = [
  { to: '/dashboard', label: 'Overview', exact: true, icon: LayoutDashboard },
  { to: '/spec', label: 'API catalog', icon: FileCode2 },
  { to: '/history', label: 'Scan history', icon: History },
  { to: '/team', label: 'Team & access', icon: Users },
  { to: '/settings', label: 'Settings', icon: Settings },
];
const routeNames: Record<string, string> = { dashboard: 'Overview', history: 'Scan history', team: 'Team & access', spec: 'API catalog', 'operation-scan': 'Operation scan', settings: 'Settings', scan: 'Scan report' };

type ActiveMenu = 'sidebar-workspace' | 'topbar-workspace' | 'sidebar-account' | 'topbar-account' | null;

/**
 * ARIA menu surface with the composite-widget keyboard model: Arrow Up/Down
 * move between items, Home/End jump to the ends, Escape and Tab close.
 */
function RovingMenu({
  label,
  className,
  onClose,
  children,
}: {
  label: string;
  className: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { containerRef, onKeyDown } = useRovingFocus<HTMLDivElement>({
    orientation: 'vertical',
    onEscape: onClose,
    onTabExit: onClose,
  });
  return (
    <div ref={containerRef} onKeyDown={onKeyDown} role="menu" aria-label={label} className={className}>
      {children}
    </div>
  );
}

export default function Layout({ children }: { children?: React.ReactNode } = {}) {
  const location = useLocation();
  const { user, signOut } = useAuth();
  const { workspaces, currentWorkspace, setCurrentWorkspace, invitations } = useWorkspace();
  const [menuState, setMenuState] = useState<{ path: string; menu: ActiveMenu }>({
    path: location.pathname,
    menu: null,
  });
  const openMenu = menuState.path === location.pathname ? menuState.menu : null;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuState((prev) => ({ ...prev, menu: null }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const displayName = user?.user_metadata?.full_name ?? user?.user_metadata?.name ?? user?.email?.split('@')[0] ?? 'Operator';
  const avatarUrl: string | undefined = user?.user_metadata?.avatar_url ?? user?.user_metadata?.picture;
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const showAvatar = Boolean(avatarUrl && avatarUrl !== failedAvatarUrl);
  const initials = displayName.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((part: string) => part[0]?.toUpperCase()).join('');
  const pathSegments = location.pathname.split('/').filter(Boolean);
  const sectionName =
    pathSegments[0] === 'scan' && pathSegments[2] === 'recommendations'
      ? 'Recommendations'
      : (routeNames[pathSegments[0] ?? 'dashboard'] ?? 'Console');
  const close = () => setMenuState({ path: location.pathname, menu: null });
  const toggleMenu = (target: NonNullable<ActiveMenu>) => {
    setMenuState((prev) => ({
      path: location.pathname,
      menu: prev.path === location.pathname && prev.menu === target ? null : target,
    }));
  };
  const signOutNow = async () => { close(); await signOut(); toast.success('Signed out.'); };

  const renderWorkspaceMenu = (placement: 'sidebar' | 'topbar' = 'sidebar') => (
    <RovingMenu className={`layout-menu workspace-menu workspace-menu--${placement}`} label="Switch workplace" onClose={close}>
      <p className="layout-menu-label">Personal</p>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={currentWorkspace === null}
        onClick={() => {
          setCurrentWorkspace(null);
          close();
        }}
        className="layout-menu-item"
      >
        <span className="menu-item-content">
          <User size={15} /> Personal (Private)
        </span>
        <span className="layout-menu-meta">
          {currentWorkspace === null && <Check size={15} />}
        </span>
      </button>

      <p className="layout-menu-label">Workplaces</p>
      {workspaces.length ? (
        workspaces.map((ws) => (
          <button
            key={ws.id}
            type="button"
            role="menuitemradio"
            aria-checked={ws.id === currentWorkspace?.id}
            onClick={() => {
              setCurrentWorkspace(ws);
              close();
            }}
            className="layout-menu-item"
          >
            <span className="menu-item-content">
              <Building2 size={15} /> {ws.name}
            </span>
            <span className="layout-menu-meta">
              {ws.role}
              {ws.id === currentWorkspace?.id && <Check size={15} />}
            </span>
          </button>
        ))
      ) : (
        <p className="layout-menu-empty">No workplaces yet</p>
      )}
      <Link to="/team" role="menuitem" onClick={close} className="layout-menu-item">
        <span className="menu-item-content">
          <Plus size={15} /> Manage workplaces
        </span>
        <span />
      </Link>
    </RovingMenu>
  );

  const renderAccountMenu = (placement: 'sidebar' | 'topbar' = 'sidebar') => (
    <RovingMenu className={`layout-menu account-menu account-menu--${placement}`} label="Account" onClose={close}>
      <div className="account-menu-heading">
        <strong className="account-user-name">{displayName}</strong>
        <span className="account-user-email">{user?.email}</span>
      </div>
      <div className="account-menu-items" role="group">
        <button type="button" role="menuitem" onClick={signOutNow} className="layout-menu-item layout-signout">
          <span className="menu-item-content">
            <LogOut size={16} /> Sign out
          </span>
        </button>
      </div>
    </RovingMenu>
  );
  return <div className="aegis-shell app-layout">
    <SkipLink />
    <aside className="app-sidebar">
      <div className="sidebar-brand"><BrandLogo to="/" size="md" subtitle="Security platform" /></div>
      <div className="relative w-full">
        <button
          type="button"
          className="workspace-switch"
          aria-haspopup="menu"
          aria-expanded={openMenu === 'sidebar-workspace'}
          onClick={() => toggleMenu('sidebar-workspace')}
        >
          <span className="workspace-icon">{currentWorkspace ? <Building2 size={17} /> : <User size={17} />}</span>
          <span className="workspace-copy">
            <small>{currentWorkspace ? 'WORKPLACE' : 'PERSONAL'}</small>
            <strong>{currentWorkspace?.name ?? 'Personal (Private)'}</strong>
          </span>
          <ChevronDown size={16} className={openMenu === 'sidebar-workspace' ? 'rotate-180 transition-transform' : 'transition-transform'} />
        </button>
        {openMenu === 'sidebar-workspace' && (
          <>
            <button className="menu-scrim" aria-label="Close workspace menu" onClick={close} />
            {renderWorkspaceMenu('sidebar')}
          </>
        )}
      </div>
      <div className="sidebar-section-title">
        {currentWorkspace ? `WORKPLACE · ${currentWorkspace.name.toUpperCase()}` : 'PERSONAL SPACE'}
      </div>
      <nav aria-label="Primary" className="sidebar-nav">
        {navItems.map(({ to, label, exact, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={exact}
            title={label}
            onClick={close}
            className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
          >
            <Icon size={18} strokeWidth={1.8} />
            <span>{label}</span>
            {to === '/team' && invitations.length > 0 && <span className="nav-count">{invitations.length}</span>}
          </NavLink>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <div className="sidebar-health"><span className="health-icon" aria-hidden="true"><Activity size={17} /></span><span><strong>All systems operational</strong><small>Security services online</small></span><i aria-hidden="true" /></div>
        <div className="sidebar-user relative">
          <div className="user-avatar">
            {showAvatar ? (
              <img
                src={avatarUrl}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setFailedAvatarUrl(avatarUrl ?? null)}
              />
            ) : (
              initials || 'OP'
            )}
          </div>
          <div className="user-copy"><strong>{displayName}</strong><span>{user?.email}</span></div>
          <button
            type="button"
            className="user-menu-trigger"
            aria-label={`Account menu for ${displayName}`}
            aria-haspopup="menu"
            aria-expanded={openMenu === 'sidebar-account'}
            onClick={() => toggleMenu('sidebar-account')}
          >
            <ChevronDown size={17} className={openMenu === 'sidebar-account' ? 'rotate-180 transition-transform' : 'transition-transform'} />
          </button>
          {openMenu === 'sidebar-account' && (
            <>
              <button className="menu-scrim" aria-label="Close account menu" onClick={close} />
              {renderAccountMenu('sidebar')}
            </>
          )}
        </div>
      </div>
    </aside>
    <div className="app-content">
      <header className="app-topbar">
        <div className="topbar-title">
          <span className="topbar-mark"><ShieldCheck size={17} /></span>
          <span>AEGIS</span>
          <span className="topbar-divider">/</span>
          <span className="topbar-section">{sectionName}</span>
        </div>
        <div className="topbar-actions">
          <span className="hidden items-center gap-1.5 rounded-full border border-line bg-canvas px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.06em] text-muted sm:inline-flex">
            {currentWorkspace ? (
              <>
                <Building2 size={12} className="text-forest" />
                <span className="max-w-[140px] truncate text-ink">{currentWorkspace.name}</span>
              </>
            ) : (
              <>
                <User size={12} className="text-forest" />
                <span className="text-ink">Personal</span>
              </>
            )}
          </span>
          <span className="service-status"><i aria-hidden="true" /> Services online</span>
          <div className="mobile-workspace-menu">
            <button
              type="button"
              className="mobile-menu-trigger"
              aria-label="Switch workplace"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'topbar-workspace'}
              onClick={() => toggleMenu('topbar-workspace')}
            >
              {currentWorkspace ? <Building2 size={17} /> : <User size={17} />}
            </button>
            {openMenu === 'topbar-workspace' && (
              <>
                <button className="menu-scrim" aria-label="Close workspace menu" onClick={close} />
                {renderWorkspaceMenu('topbar')}
              </>
            )}
          </div>
          <ThemeToggle />
          <Link to="/dashboard" className="aegis-signal-action"><Plus size={17} /> New scan</Link>
          <div className="mobile-account-menu">
            <button
              type="button"
              className="mobile-menu-trigger"
              aria-label={`Account menu for ${displayName}`}
              aria-haspopup="menu"
              aria-expanded={openMenu === 'topbar-account'}
              onClick={() => toggleMenu('topbar-account')}
            >
              {showAvatar ? (
                <img
                  src={avatarUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={() => setFailedAvatarUrl(avatarUrl ?? null)}
                />
              ) : (
                initials || 'OP'
              )}
            </button>
            {openMenu === 'topbar-account' && (
              <>
                <button className="menu-scrim" aria-label="Close account menu" onClick={close} />
                {renderAccountMenu('topbar')}
              </>
            )}
          </div>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="aegis-main focus:outline-none">{children ?? <Outlet />}</main>
      <nav aria-label="Primary mobile" className="aegis-bottomnav">{navItems.map(({ to, label, exact, icon: Icon }) => <NavLink key={to} to={to} end={exact} aria-label={label}><Icon size={18} /><span>{label}</span></NavLink>)}</nav>
    </div>
  </div>;
}
