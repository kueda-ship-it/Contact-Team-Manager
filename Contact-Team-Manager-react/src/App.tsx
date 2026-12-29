import { useState, useEffect, useRef } from 'react';
import { TeamsSidebar } from './components/Sidebar/TeamsSidebar';
import { RightSidebar } from './components/Sidebar/RightSidebar';
import { ThreadList } from './components/Feed/ThreadList';
import { PostForm } from './components/Feed/PostForm';
import { SettingsModal } from './components/Settings/SettingsModal';
import { Dashboard } from './components/Dashboard/Dashboard';
import { Login } from './components/Login';
import { useAuth } from './hooks/useAuth';
import { useThreads, useTeams, useUserMemberships, useUnreadCounts, usePopularTeamId } from './hooks/useSupabase';
import { supabase } from './lib/supabase';
import { useTheme } from './context/ThemeContext';
import { useNotifications } from './hooks/useNotifications';
import { useOutlookFolderWatch } from './hooks/useOutlookFolderWatch';
import { MobileBottomNav } from './components/common/MobileBottomNav';
import { NotificationBell } from './components/common/NotificationBell';
import { WhatsNewModal } from './components/common/WhatsNewModal';
import './styles/style.css';
import './styles/liquid-glass.css';

import { initializeMsal, ssoLogin, setExternalAccessToken, setExternalUserEmail } from './lib/microsoftGraph';

const THEME_META: Record<string, { title: string; icon: React.ReactNode }> = {
  'liquid-glass': {
    title: 'ライトモードに切り替え',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>
      </svg>
    ),
  },
  light: {
    title: 'ダークモードに切り替え',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="5"/>
        <line x1="12" y1="1" x2="12" y2="3"/>
        <line x1="12" y1="21" x2="12" y2="23"/>
        <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
        <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
        <line x1="1" y1="12" x2="3" y2="12"/>
        <line x1="21" y1="12" x2="23" y2="12"/>
        <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/>
        <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
      </svg>
    ),
  },
  dark: {
    title: 'リキッドグラスモードに切り替え',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
      </svg>
    ),
  },
};

const ThemeToggle = () => {
  const { theme, toggleTheme } = useTheme();
  const meta = THEME_META[theme];
  return (
    <button
      onClick={toggleTheme}
      className="btn icon-btn gear-btn-unified theme-toggle-btn"
      title={meta.title}
      style={{ marginRight: '8px' }}
    >
      {meta.icon}
    </button>
  );
};

function App() {
  const { user, profile, session, loading: authLoading, signOut } = useAuth();
  useNotifications(); // Initialize notifications
  useOutlookFolderWatch(); // Outlook folder polling


  const [currentTeamId, setCurrentTeamId] = useState<number | string | null>(null);
  const [viewMode, setViewMode] = useState<'feed' | 'dashboard'>('feed');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'completed' | 'waiting' | 'mentions' | 'myposts' | 'open'>('all');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'profile' | 'team' | 'admin' | 'team-mgmt' | 'history'>('profile');
  // 設定モーダルが対象とするチーム。サイドバーの歯車 / ＋ から開いたときは
  // 表示中のチームではなくクリックしたチームを対象にする
  const [settingsTeamId, setSettingsTeamId] = useState<string | null>(null);
  const [settingsChannelParentId, setSettingsChannelParentId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  // 実際に投げる検索語。1 打鍵ごとに全件 ilike を投げると、短い語ほど巨大な
  // 結果が返り(「1」で 2500 件超)、後着で絞り込み結果を潰してしまう。
  const [searchTerm, setSearchTerm] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearchTerm(searchQuery.trim()), 350);
    return () => clearTimeout(t);
  }, [searchQuery]);
  const [threadsLimit, setThreadsLimit] = useState(50);
  const [sortAscending, setSortAscending] = useState(true);
  const [scrollToThreadId, setScrollToThreadId] = useState<string | null>(null);
  const [activeMobileTab, setActiveMobileTab] = useState<'teams' | 'feed' | 'pending'>('feed');
  // 右サイドバーが数えた未完了の件数（見出しの Not Finished と同じ数）
  const [pendingCount, setPendingCount] = useState(0);
  const [isMobilePostFormOpen, setIsMobilePostFormOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 768);

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth <= 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const { teams } = useTeams();
  // Ensure we fetch ALL pending items if that filter is active, regardless of default limit
  const fetchLimit = (statusFilter === 'pending' || statusFilter === 'waiting' || statusFilter === 'open' || statusFilter === 'mentions' || searchTerm) ? 2000 : threadsLimit;
  // Pass searchTerm (debounced) to useThreads for server-side filtering
  const threadsData = useThreads(currentTeamId, fetchLimit, sortAscending, statusFilter, searchTerm);
  const { threads: rawThreads, loading: threadsLoading, error: threadsError, refetch, mutateThread, addThreadOptimistic, resolveThreadOptimistic } = threadsData;
  const { memberships, loading: membershipsLoading, updateLastRead } = useUserMemberships(user?.id);
  const { unreadTeams } = useUnreadCounts(user?.id, memberships);

  // Client-side filtering removed in favor of server-side search
  const filteredThreads = rawThreads;

  const threadsDataFiltered = {
    threads: filteredThreads,
    loading: threadsLoading,
    error: threadsError,
    refetch,
    mutateThread
  };

  const { popularTeamId, loading: popularLoading } = usePopularTeamId(user?.id);

  // スマホの起動直後に、チーム一覧のタブを出したか（ログインごとに 1 回だけ）。
  // currentTeamId === null は管理者の「すべてのチーム」でもあるので、null のたびに一覧へ戻してはいけない
  const teamsTabShownRef = useRef(false);

  // Redirect non-admins to their first team if no team is selected
  // Priority: 1. Popular team (most posts) 2. First membership team
  useEffect(() => {
    if (!user) {
      teamsTabShownRef.current = false;
      return;
    }
    if (currentTeamId !== null) {
      // 通知などから先にチームが決まったときも、起動直後の一覧は済んだものとする
      teamsTabShownRef.current = true;
      return;
    }
    if (!authLoading && !membershipsLoading && !popularLoading) {
      // Switch tab to 'teams' to enforce team selection first on mobile
      if (!teamsTabShownRef.current) {
        teamsTabShownRef.current = true;
        setActiveMobileTab('teams');
      }

      if (profile?.role !== 'Admin' && memberships.length > 0) {
        const teamToSet = popularTeamId || memberships[0].team_id;
        console.log('Redirecting to default team (Popular first):', teamToSet);
        setCurrentTeamId(teamToSet);
      }
    }
  }, [user, profile, memberships, membershipsLoading, authLoading, popularLoading, popularTeamId, currentTeamId]);

  // Initialize MSAL explicitly on mount
  useEffect(() => {
    initializeMsal().catch(console.error);
  }, []);

  // Auto-login to Microsoft Graph (OneDrive) when Supabase user is available
  useEffect(() => {
    const provider = session?.user?.app_metadata?.provider;
    const isMicrosoftUser = provider === 'azure';

    if (session?.provider_token) {
      console.log('[App] Reusing Supabase provider token for Microsoft Graph.');
      setExternalAccessToken(session.provider_token);
      // メールアドレスを loginHint として保持（acquireTokenPopup で管理者同意フローを回避するために使用）
      if (user?.email) setExternalUserEmail(user.email);
    }
    // ssoSilentはMicrosoftログインユーザーのみ試行（email/passユーザーではタイムアウトする）
    if (isMicrosoftUser && user?.email) {
      ssoLogin(user.email).catch(err => {
        console.warn('[App] MSAL auto-login failed (non-critical):', err);
      });
    }
  }, [user?.id, session?.provider_token]);

  // Clear hash from URL behavior removed to prevent conflict with MSAL popup handling
  // MSAL handles hash processing and clearing automatically.

  // Update last_read_at when currentTeamId changes
  useEffect(() => {
    if (currentTeamId) {
      updateLastRead(String(currentTeamId));
    }
  }, [currentTeamId]);

  // Pending thread navigation (set by both SW message and ?thread=ID URL handlers).
  // A separate effect drains this once threads/auth are ready, avoiding stale-closure issues.
  const [pendingThreadId, setPendingThreadId] = useState<string | null>(null);

  // Handle notification click from SW (3経路: BroadcastChannel / SW postMessage / window postMessage)
  useEffect(() => {
    const handleNotificationClickMessage = (eventOrData: MessageEvent | { data: any }) => {
      const data = (eventOrData as MessageEvent).data;
      if (data?.type === 'notification-click') {
        try {
          const params = new URLSearchParams(new URL(data.url).search);
          const threadId = params.get('thread');
          if (threadId) {
            console.log('[App] Notification click → navigating to thread:', threadId);
            setPendingThreadId(threadId);
          }
        } catch (e) {
          console.warn('[App] Failed to parse notification URL:', e);
        }
      }
    };

    // 1) BroadcastChannel（最も確実、SW から複数クライアントに配信される）
    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel('notification-clicks');
        bc.onmessage = (e) => handleNotificationClickMessage(e);
      } catch (e) {
        console.warn('[App] BroadcastChannel unavailable', e);
      }
    }

    // 2) SW message channel (traditional postMessage from SW)
    navigator.serviceWorker?.addEventListener('message', handleNotificationClickMessage);
    // 3) window message (native Notification フォールバック onclick から)
    window.addEventListener('message', handleNotificationClickMessage);

    return () => {
      bc?.close();
      navigator.serviceWorker?.removeEventListener('message', handleNotificationClickMessage);
      window.removeEventListener('message', handleNotificationClickMessage);
    };
  }, []);

  // Handle ?thread=ID query parameter from notifications (new-window case)
  const initialThreadConsumedRef = useRef(false);
  useEffect(() => {
    if (initialThreadConsumedRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const threadId = params.get('thread');
    if (threadId) {
      initialThreadConsumedRef.current = true;
      console.log('[App] ?thread= URL param → queuing navigation:', threadId);
      setPendingThreadId(threadId);
      const newUrl = window.location.pathname + window.location.hash;
      window.history.replaceState({}, '', newUrl);
    }
  }, []);

  // Drain pending navigation once auth is ready. Resolves team via DB if needed,
  // switches team, then sets scroll target. Uses live state to avoid stale closures.
  useEffect(() => {
    if (!pendingThreadId || authLoading || !user) return;

    let cancelled = false;
    const navigate = async () => {
      const threadId = pendingThreadId;
      console.log('[App] Resolving pending thread navigation:', threadId);

      let targetTeamId: string | number | null = null;
      const loaded = rawThreads.find(t => t.id === threadId);
      if (loaded) {
        targetTeamId = loaded.team_id;
      } else {
        const { data, error } = await supabase
          .from('threads')
          .select('team_id')
          .eq('id', threadId)
          .single();
        if (error || !data) {
          console.warn('[App] Thread not found:', threadId, error);
          if (!cancelled) setPendingThreadId(null);
          return;
        }
        targetTeamId = data.team_id;
      }
      if (cancelled) return;

      setViewMode('feed');
      setStatusFilter('all');
      setActiveMobileTab('feed');
      if (String(targetTeamId) !== String(currentTeamId)) {
        setCurrentTeamId(targetTeamId);
      }
      setScrollToThreadId(threadId);
      setPendingThreadId(null);
    };
    navigate();
    return () => { cancelled = true; };
  }, [pendingThreadId, authLoading, user]);

  // Title flashing for unread messages
  useEffect(() => {
    let interval: any;
    if (unreadTeams.size > 0) {
      const originalTitle = document.title;
      let showUnread = true;
      interval = setInterval(() => {
        document.title = showUnread ? `(${unreadTeams.size}) 新着メッセージあり` : originalTitle;
        showUnread = !showUnread;
      }, 1000);
    } else {
      document.title = 'Contact Team Manager';
    }
    return () => {
      if (interval) clearInterval(interval);
      document.title = 'Contact Team Manager';
    };
  }, [unreadTeams]);

  // Helper to get current team name
  const currentTeam = teams.find(t => String(t.id) === String(currentTeamId));
  const currentTeamName = currentTeam?.name || 'チーム未選択';

  const handleSidebarThreadClick = async (threadId: string) => {
    // 1. Find thread to get its team_id
    let targetTeamId = currentTeamId;
    // 押したスレッドが一覧に必ず含まれる表示に切り替える。「未完了」は連絡待ちを含まない
    // （2026-08-25 決定）ため、固定で 'pending' にすると連絡待ちのカードへ飛べなかった
    const filterFor = (t: { status?: string | null; waiting_contact?: boolean | null }): typeof statusFilter =>
      t.status === 'completed' ? 'completed' : (t.waiting_contact ? 'waiting' : 'pending');
    let targetFilter: typeof statusFilter = 'pending';
    const thread = (rawThreads || []).find(t => t.id === threadId);

    if (thread) {
      targetTeamId = thread.team_id;
      targetFilter = filterFor(thread);
    } else {
      // フィード未読み込みのスレッド(古い投稿など)。チームと作成日時を取得し、
      // そのスレッドが読み込み範囲に入る件数までフィードの limit を広げる
      const { data } = await supabase.from('threads').select('team_id, created_at, status, waiting_contact').eq('id', threadId).single();
      if (data) {
        targetTeamId = data.team_id;
        targetFilter = filterFor(data);
        const { count } = await supabase
          .from('threads')
          .select('id', { count: 'exact', head: true })
          .eq('team_id', data.team_id)
          .gte('created_at', data.created_at);
        if (count && count > threadsLimit) setThreadsLimit(count + 10);
      }
    }

    // 2. Ensure we are in feed mode（スマホでは「未完了」のタブからフィードのタブへ移す）
    setViewMode('feed');
    setActiveMobileTab('feed');
    // 3. Ensure we can see the thread.
    // スレッドの状態に合わせたフィルタ（未完了 / 連絡待ち / 完了済み）に切り替える。
    // 'all' だと既定50件に古い投稿が含まれずスクロール先が描画されない
    // （2000件に上限を上げる案は描画で10秒以上フリーズするため不採用）。
    setStatusFilter(targetFilter);

    // 4. Switch team if necessary
    if (String(targetTeamId) !== String(currentTeamId)) {
      setCurrentTeamId(targetTeamId);
    }

    // 5. Set target to scroll
    setScrollToThreadId(threadId);
  };

  if (authLoading) {
    return null;
  }

  if (!user) {
    return <Login />;
  }

  return (
    <div className="app-container">
      <WhatsNewModal />
      <header>
        <div className="logo">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ background: 'rgba(0,183,195,0.1)', padding: '4px', borderRadius: '4px' }}>
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
            <circle cx="9" cy="7" r="4"></circle>
            <path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>
            <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
          </svg>
          <span className="logo-text">Contact Team Manager</span>
        </div>

        <div className="header-search-container">
          <input
            type="text"
            className="search-input"
            placeholder={isMobile ? '検索' : '検索 (CTRL+E)'}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="user-profile">
          <ThemeToggle />
          <NotificationBell onNotificationClick={(threadId) => setPendingThreadId(threadId)} />
          <button
            className="btn icon-btn gear-btn-unified"
            onClick={() => setIsSettingsOpen(true)}
            title="設定"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3"></circle>
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
            </svg>
          </button>

          <div className="header-me" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {profile?.avatar_url && (
              <img
                src={profile.avatar_url}
                alt={profile.display_name}
                style={{ width: '32px', height: '32px', borderRadius: '50%', objectFit: 'cover' }}
              />
            )}
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>{profile?.display_name || user.email}</span>
              <span style={{ fontSize: '0.75rem', color: 'var(--accent)' }}>{profile?.role || 'User'}</span>
            </div>
          </div>

          <button
            id="logout-btn"
            className="btn"
            onClick={() => signOut()}
            title="ログアウト"
            style={{
              padding: '6px',
              fontSize: '0.8rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'transparent',
              border: '1px solid rgba(232, 17, 35, 0.4)',
              color: '#FF6666',
              borderRadius: '6px',
              cursor: 'pointer',
              width: '34px',
              height: '34px',
              transition: 'all 0.2s'
            }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
              <polyline points="16 17 21 12 16 7"></polyline>
              <line x1="21" y1="12" x2="9" y2="12"></line>
            </svg>
          </button>
        </div>
      </header>

      <div className={`main-wrapper mobile-tab-${activeMobileTab}`}>
        <TeamsSidebar
          currentTeamId={currentTeamId}
          onSelectTeam={(id) => {
            setCurrentTeamId(id);
            setViewMode('feed');
            setActiveMobileTab('feed');
          }}
          viewMode={viewMode}
          onSelectDashboard={() => {
            setViewMode('dashboard');
            setActiveMobileTab('feed');
          }}
          statusFilter={statusFilter}
          onSelectStatus={(status) => {
            setStatusFilter(status);
            setViewMode('feed');
            setActiveMobileTab('feed');
          }}
          onEditTeam={(teamId) => {
            setSettingsTeamId(teamId != null ? String(teamId) : null);
            setSettingsChannelParentId(null);
            setSettingsInitialTab('team');
            setIsSettingsOpen(true);
          }}
          onAddChannel={(teamId) => {
            setSettingsTeamId(teamId != null ? String(teamId) : null);
            setSettingsChannelParentId(teamId != null ? String(teamId) : null);
            setSettingsInitialTab('team-mgmt');
            setIsSettingsOpen(true);
          }}
          onAddTeam={() => {
            setSettingsTeamId(null);
            setSettingsChannelParentId(null);
            setSettingsInitialTab('team-mgmt');
            setIsSettingsOpen(true);
          }}
          unreadTeams={unreadTeams}
        />

        <div className="dashboard-layout">
          <main className="main-feed-area">
            {viewMode === 'feed' && (
              <div
                className="feed-list-flex-container"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  height: '100%',
                  overflow: 'hidden'
                }}
              >
                <div style={{ flex: 1, overflow: 'hidden' }}>
                  <ThreadList
                    currentTeamId={currentTeamId}
                    threadsData={threadsDataFiltered}
                    statusFilter={statusFilter}
                    onStatusChange={setStatusFilter}
                    sortAscending={sortAscending}
                    onToggleSort={() => setSortAscending(prev => !prev)}
                    onLoadMore={() => setThreadsLimit(prev => prev + 50)}
                    scrollToThreadId={scrollToThreadId}
                    onScrollComplete={() => setScrollToThreadId(null)}
                  />
                </div>
                {/* Desktop: Show PostForm inline at bottom */}
                <div className="desktop-only-postform" style={{ flexShrink: 0 }}>
                  <PostForm
                    teamId={currentTeamId}
                    onOptimisticInsert={addThreadOptimistic}
                    onInsertSettled={resolveThreadOptimistic}
                  />
                </div>
              </div>
            )}
            {viewMode === 'dashboard' && (
              <Dashboard
                currentTeamId={currentTeamId}
                onSelectTeam={setCurrentTeamId}
                onThreadClick={handleSidebarThreadClick}
              />
            )}
          </main>

          <RightSidebar
            currentTeamId={currentTeamId}
            threadsData={threadsData}
            onThreadClick={handleSidebarThreadClick}
            onPendingCountChange={setPendingCount}
          />
        </div>
      </div>

      {/* Mobile Post FAB (Only show when active tab is feed or teams, and form is not open) */}
      {!isMobilePostFormOpen && (activeMobileTab === 'feed' || activeMobileTab === 'teams') && viewMode !== 'dashboard' && (
        <button
          className="mobile-fab"
          data-screen-bottom=""
          onClick={() => setIsMobilePostFormOpen(true)}
          title="新規投稿"
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 20h9"></path>
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
          </svg>
        </button>
      )}

      {/* Mobile Post Form Modal - Premium Redesign */}
      {isMobilePostFormOpen && (
        <div className="mobile-post-modal">
          <div className="mobile-post-modal-header">
            <div className="modal-title-area">
              <span className="modal-title">新規投稿</span>
              <span className="modal-subtitle">{currentTeamName || 'チーム未選択'}</span>
            </div>
            <button
              className="mobile-post-close-btn"
              onClick={() => setIsMobilePostFormOpen(false)}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>
          <div className="mobile-post-modal-content">
            <PostForm
              teamId={currentTeamId}
              onOptimisticInsert={addThreadOptimistic}
              onInsertSettled={resolveThreadOptimistic}
              onSuccess={() => setIsMobilePostFormOpen(false)}
              onCancel={() => setIsMobilePostFormOpen(false)}
            />
          </div>
        </div>
      )}

      {isSettingsOpen && (
        <>
          {console.log('[App] Opening SettingsModal. currentTeamId:', currentTeamId)}
          <SettingsModal
            isOpen={isSettingsOpen}
            initialTab={settingsInitialTab}
            onClose={() => {
              setIsSettingsOpen(false);
              setSettingsTeamId(null);
              setSettingsChannelParentId(null);
            }}
            currentTeamId={settingsTeamId ?? (currentTeamId ? String(currentTeamId) : null)}
            currentTeamName={
              (settingsTeamId
                ? teams.find(t => String(t.id) === settingsTeamId)?.name
                : currentTeamName) || currentTeamName
            }
            createChannelParentId={settingsChannelParentId}
          />
        </>
      )}

      {isMobile && (
        <MobileBottomNav
          activeTab={activeMobileTab}
          onTabChange={(tab) => {
            setActiveMobileTab(tab);
            if (tab === 'feed' || tab === 'pending') {
              setViewMode('feed');
            }
          }}
          unreadCount={unreadTeams.size}
          pendingCount={pendingCount}
        />
      )}
    </div>
  );
}

export default App;
