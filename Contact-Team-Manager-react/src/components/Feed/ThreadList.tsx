import React from 'react';
import { useTeams, useProfiles, useTags, useReactions, useTeamMembers } from '../../hooks/useSupabase';
import { useAuth } from '../../hooks/useAuth';
import { useOneDriveUpload } from '../../hooks/useOneDriveUpload';
import { Attachment } from '../../hooks/useFileUpload';
import { supabase } from '../../lib/supabase';
import { formatDate } from '../../utils/text';
import { highlightMentions, hasMention } from '../../utils/mentions';
import { COLLAPSE_MAX_HEIGHT, shouldCollapse } from '../../utils/collapse';
import { ReactionBar } from '../ReactionBar';
import { useMentions } from '../../hooks/useMentions';
import { MentionList } from '../common/MentionList';
import { StatusFilterBar, StatusFilterLabel, StatusFilterRail } from './StatusFilterBar';

// 表示（チャネル × フィルタ × 並び順）ごとのスクロール位置。「最新の端からの距離」で持つ
// （最新が下なら下端から、最新が上なら上端から）。0 = 最新の端 = 既定の位置。
// ダッシュボードへ切り替えて ThreadList が外れても残るようモジュールで持つ
const feedScrollMemory = new Map<string, number>();
// この距離以内なら「最新の端にいる」とみなし、新しい投稿が来ても端に付いていく
const NEWEST_END_SNAP_PX = 8;
// デスクトップの表示バーの向き（縦レール / 横＝一覧上の帯）を端末ごとに覚えるキー
const FILTER_BAR_ORIENTATION_KEY = 'ctm.feedFilterBarOrientation';
// voice-agent は本番に未デプロイ。本番ビルドに URL が無い間は「AI架電に起票」を出さない（localhost が開くだけになるため）
const AI_CALL_URL = (import.meta.env.VITE_AI_CALL_URL as string | undefined) || (import.meta.env.DEV ? 'http://localhost:5180' : '');
import { WaterDateTimePicker } from '../common/WaterDateTimePicker';
import { DotMenu } from '../common/DotMenu';
import { Spinner } from '../common/Spinner';

// Helper component for auto-refreshing images
const ThreadImage: React.FC<{ 
    att: any; 
    getFreshMetadata: (id: string, driveId?: string, shareUrl?: string) => Promise<any>;
    isAuthenticated: boolean;
    onLogin: () => Promise<any>;
}> = ({ att, getFreshMetadata, isAuthenticated, onLogin }) => {
    // Initial src: priority to direct links. Only use .url if it seems to be a direct link or we have nothing else.
    // OneDrive webUrls usually contain "view.aspx" or similar, which break <img>.
    const isDirectLink = (url: string) => url && (url.includes('download.aspx') || url.includes('content.office.net') || url.includes('public.blob.core.windows.net'));
    
    // Quality improvement: Prefer downloadUrl (high res) over thumbnailUrl
    const [src, setSrc] = React.useState(att.downloadUrl || att.thumbnailUrl || (isDirectLink(att.url) ? att.url : ''));
    const [retryCount, setRetryCount] = React.useState(0);
    const [isAuthNeeded, setIsAuthNeeded] = React.useState(false);

    // React to auth changes: If we were blocked and now authenticated, try again automatically.
    React.useEffect(() => {
        if (isAuthenticated && isAuthNeeded) {
            console.log(`[ThreadImage] Authentication detected for ${att.id}, retrying load.`);
            setIsAuthNeeded(false);
            setRetryCount(0);
            // This re-evaluates src or triggers handleError again if <img> still fails
        }
    }, [isAuthenticated, isAuthNeeded, att.id]);

    const handleError = async () => {
        if (!att.id || retryCount >= 1) {
            // If already retried and still fails, check if we need auth
            if (!isAuthenticated) {
                console.log("[ThreadImage] Still failing and not authenticated. Showing auth button.");
                setIsAuthNeeded(true);
            }
            return;
        }
        
        console.log(`[ThreadImage] Image failed to load, fetching fresh metadata for ${att.id} (drive: ${att.driveId})`);
        setRetryCount(prev => prev + 1);
        
        const fresh = await getFreshMetadata(att.id, att.driveId, att.url);
        if (fresh) {
            setSrc(fresh.downloadUrl || fresh.thumbnailUrl);
            setIsAuthNeeded(false);
        } else if (!isAuthenticated) {
            setIsAuthNeeded(true);
        }
    };

    if (isAuthNeeded) {
        return (
            <div className="attachment-file-icon" style={{ cursor: 'pointer', width: '200px', height: '150px', background: 'rgba(0,183,195,0.05)', borderRadius: '8px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', border: '1px dashed rgba(0,183,195,0.3)' }} onClick={onLogin}>
                <span style={{ fontSize: '1.2rem' }}>🔒</span>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>クリックして画像を表示</span>
            </div>
        );
    }

    if (!src && !att.thumbnailUrl && !att.downloadUrl) {
         return (
            <div className="attachment-file-icon" style={{ width: '60px', height: '60px', background: 'rgba(255,165,0,0.1)', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '24px', border: '1px solid rgba(255,165,0,0.3)' }}>
                🖼️
            </div>
        );
    }

    return (
        <img
            src={src}
            alt={att.name}
            onError={handleError}
            className="attachment-thumb-large"
            style={{ maxWidth: '300px', maxHeight: '300px', borderRadius: '4px', objectFit: 'cover', border: '1px solid rgba(255,255,255,0.1)', cursor: 'pointer' }}
        />
    );
};

interface ThreadListProps {
    currentTeamId: number | string | null;
    threadsData: {
        threads: any[];
        loading: boolean;
        error: Error | null;
        refetch: (silent?: boolean) => void;
        mutateThread: (threadId: string, patch: Record<string, any> | ((t: any) => any)) => void;
    };
    statusFilter: 'all' | 'pending' | 'completed' | 'waiting' | 'mentions' | 'myposts' | 'open';
    onStatusChange: (status: 'all' | 'pending' | 'completed' | 'waiting' | 'mentions' | 'myposts' | 'open') => void;
    sortAscending: boolean;
    onToggleSort: () => void;
    onLoadMore: () => void;
    scrollToThreadId?: string | null;
    onScrollComplete?: () => void;
}

export const ThreadList: React.FC<ThreadListProps> = ({
    currentTeamId,
    threadsData,
    statusFilter,
    onStatusChange,
    sortAscending,
    onToggleSort,
    onLoadMore,
    scrollToThreadId,
    onScrollComplete
}) => {
    const { threads, loading: threadsLoading, error, refetch, mutateThread } = threadsData;
    const { teams } = useTeams();
    const { profiles } = useProfiles();
    const { tags } = useTags();
    const { reactions, refetch: refetchReactions } = useReactions();
    const { user, profile: currentProfile } = useAuth();
    const [editingThreadId, setEditingThreadId] = React.useState<string | null>(null);
    // 編集中の件名。開いたときの値を入れておき、空にして保存しても件名は消さない
    const [editTitles, setEditTitles] = React.useState<{ [key: string]: string }>({});
    const [editingReplyId, setEditingReplyId] = React.useState<string | null>(null);
    const {
        uploadFile,
        downloadFileFromOneDrive,
        getFreshAttachmentMetadata,
        getAttachmentBlobUrl,
        isAuthenticated,
        login
    } = useOneDriveUpload();
    const editRefs = React.useRef<{ [key: string]: HTMLDivElement | null }>({});
    const fileInputRefs = React.useRef<{ [key: string]: HTMLInputElement | null }>({});

    // Track multiple file uploads for different reply forms
    // Using a simple object to manage attachments per reply form
    const [replyAttachments, setReplyAttachments] = React.useState<{ [key: string]: Attachment[] }>({});
    const [replyUploading, setReplyUploading] = React.useState<{ [key: string]: boolean }>({});
    // 編集モードで貼り付けた画像を保存時に attachments へマージするための一時保持（id = threadId/replyId）
    const [editAttachments, setEditAttachments] = React.useState<{ [key: string]: Attachment[] }>({});
    const [editUploading, setEditUploading] = React.useState<{ [key: string]: boolean }>({});
    // リマインド編集パネル: threadId -> リマインド行リスト
    const [remindPanel, setRemindPanel] = React.useState<{
        threadId: string;
        rows: { id: string | null; value: string }[];
    } | null>(null);
    const [remindSaving, setRemindSaving] = React.useState(false);
    const [replyPendingFiles, setReplyPendingFiles] = React.useState<{ [key: string]: { id: string, file: File, previewUrl: string }[] }>({});
    const [expandedThreads, setExpandedThreads] = React.useState<Set<string>>(new Set());
    const [needsExpandMap, setNeedsExpandMap] = React.useState<{ [key: string]: boolean }>({});
    const [openMenuId, setOpenMenuId] = React.useState<string | null>(null);
    // チーム移動サブメニューの開閉。ホバーだと境目でパタつくのでクリックトグルにする
    const [openSubmenuId, setOpenSubmenuId] = React.useState<string | null>(null);
    // トリガーが画面下半分にあるときはサブメニューを上方向に展開（下方向だと見切れる）
    const [submenuUp, setSubmenuUp] = React.useState(false);
    const [selectedPreviewUrl, setSelectedPreviewUrl] = React.useState<string | null>(null);
    const measureRefs = React.useRef<{ [key: string]: HTMLDivElement | null }>({});
    const [previewImageUrl, setPreviewImageUrl] = React.useState<string | null>(null);
    const [previewAttId, setPreviewAttId] = React.useState<string | null>(null);
    const [previewShareUrl, setPreviewShareUrl] = React.useState<string | null>(null);
    // PDF インラインプレビュー。
    // 共有リンクがあれば SharePoint の embedview をアプリ内 iframe に埋め込む（cross-user でも
    // ブラウザのSharePointセッションで表示できる）。共有リンクが無い古い添付のみ Graph blob で試す。
    const [pdfPreview, setPdfPreview] = React.useState<{ name: string; blobUrl: string; embedUrl: string; shareUrl: string; failed: boolean } | null>(null);
    const [pdfLoading, setPdfLoading] = React.useState(false);

    const openPdfPreview = React.useCallback(async (att: any) => {
        const shareUrl: string = att.url || '';
        if (shareUrl) {
            // cross-user の個人OneDrive PDF はアプリ内表示が不可
            // (Graph 403 / SharePoint frame-ancestors / CORS, かつ Files.Read.All はテナント方針で不可)。
            // 共有リンクを新規タブで開けば SharePoint ビューアで確実に閲覧できる。
            window.open(shareUrl, '_blank');
            return;
        }
        // 共有リンクが無い添付のみ Graph blob を試す（自分のファイルならアプリ内表示可）
        setPdfPreview({ name: att.name, blobUrl: '', embedUrl: '', shareUrl: '', failed: false });
        setPdfLoading(true);
        try {
            const url = await getAttachmentBlobUrl(att);
            if (url) {
                setPdfPreview({ name: att.name, blobUrl: url, embedUrl: '', shareUrl: '', failed: false });
            } else {
                setPdfPreview({ name: att.name, blobUrl: '', embedUrl: '', shareUrl: '', failed: true });
            }
        } catch {
            setPdfPreview({ name: att.name, blobUrl: '', embedUrl: '', shareUrl: '', failed: true });
        } finally {
            setPdfLoading(false);
        }
    }, [getAttachmentBlobUrl]);

    const closePdfPreview = React.useCallback(() => {
        setPdfPreview(prev => {
            if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
            return null;
        });
    }, []);

    // Close open menu when clicking outside.
    // We must check the click target explicitly: the dot-menu is now rendered
    // via a React Portal into document.body, so its native click does NOT
    // bubble through the React root container (createRoot was attached to
    // #root, the portal target is body — a sibling, not a descendant). React's
    // onClick + e.stopPropagation() inside the portal therefore can't stop
    // this document-level listener from firing. Without the target guard,
    // clicking the trigger or any menu-item closes the menu the same instant
    // it opens.
    React.useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as HTMLElement | null;
            if (!target) return;
            // Don't close if the click landed on the trigger, the portaled
            // menu, the team-move submenu, or any of their descendants.
            if (target.closest('.dot-menu-container, .dot-menu, .submenu')) return;
            setOpenMenuId(null);
            setOpenSubmenuId(null);
        };
        document.addEventListener('click', handleClickOutside);
        return () => document.removeEventListener('click', handleClickOutside);
    }, []);

    // Disable pointer events on overlapping UI when menu is open
    React.useEffect(() => {
        if (openMenuId !== null) {
            document.body.classList.add('menu-open');
        } else {
            document.body.classList.remove('menu-open');
        }
        return () => document.body.classList.remove('menu-open');
    }, [openMenuId]);

    // Measure heights to detect if they exceed thresholds (threads 200px / replies 100px + slack)
    //
    // ★ObserverはコンポーネントにつきResizeObserver 1個だけ作り、要素の出入りは
    //   ref コールバックで observe/unobserve する。以前は threads が変わるたびに
    //   （60秒 polling や realtime の取り直しでも）Observer を作り直して
    //   150〜200要素を observe し直しており、そのたびにレイアウトを強制していた。
    const observerRef = React.useRef<ResizeObserver | null>(null);
    if (observerRef.current === null && typeof ResizeObserver !== 'undefined') {
        observerRef.current = new ResizeObserver((entries) => {
            setNeedsExpandMap(prev => {
                const next = { ...prev };
                let changed = false;
                for (const entry of entries) {
                    const el = entry.target as HTMLElement;
                    // スマホで別のタブを開いている間は高さが 0 になる。測ると折りたたみが外れ、
                    // 戻ったときに一覧の位置がずれるので、前の結果を残す
                    if (el.getClientRects().length === 0) continue;
                    const id = el.getAttribute('data-measure-id');
                    if (id) {
                        const maxHeight = id.startsWith('reply-') ? COLLAPSE_MAX_HEIGHT.reply : COLLAPSE_MAX_HEIGHT.thread;
                        const needs = shouldCollapse(el.scrollHeight, maxHeight);
                        if (next[id] !== needs) {
                            next[id] = needs;
                            changed = true;
                        }
                    }
                }
                return changed ? next : prev;
            });
        });
    }
    React.useEffect(() => () => { observerRef.current?.disconnect(); observerRef.current = null; }, []);

    /** 計測対象の出入り。ref コールバックからそのまま渡す。
     *  ★id ごとに同じ関数を返すこと。毎レンダで新しい関数を渡すと React が
     *    ref(null) → ref(el) を呼び直し、全カードで unobserve/observe が走る。 */
    const hasRenderedRef = React.useRef(false);
    const measureCbs = React.useRef(new Map<string, (el: HTMLDivElement | null) => void>());
    const measureRef = (id: string) => {
        let cb = measureCbs.current.get(id);
        if (!cb) {
            cb = (el: HTMLDivElement | null) => {
                const prev = measureRefs.current[id];
                if (prev === el) return;
                if (prev) observerRef.current?.unobserve(prev);
                measureRefs.current[id] = el;
                if (el) observerRef.current?.observe(el);
            };
            if (measureCbs.current.size > 5000) measureCbs.current.clear();
            measureCbs.current.set(id, cb);
        }
        return cb;
    };

    const toggleExpand = (id: string) => {
        setExpandedThreads(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };


    const { members: teamMembers } = useTeamMembers(currentTeamId);
    const memberIds = React.useMemo(() => 
        currentTeamId ? teamMembers.map(m => m.user_id) : undefined
    , [teamMembers, currentTeamId]);

    const {
        isOpen,
        candidates,
        activeIndex,
        targetThreadId,
        mentionPosition,
        mentionCoords,
        handleInput,
        handleKeyDown,
        insertMention
    } = useMentions({ profiles, tags, currentTeamId, teams, memberIds });

    // Auto-scroll to proper end of thread list on load/update
    const threadListRef = React.useRef<HTMLDivElement>(null);
    const bottomAnchorRef = React.useRef<HTMLDivElement>(null);
    const replyRefs = React.useRef<{ [key: string]: HTMLDivElement | null }>({});

    // Get the last thread ID to detect meaningful updates
    // const lastThreadId = threads.length > 0 ? (sortAscending ? threads[threads.length - 1].id : threads[0].id) : null;


    // Scroll position management for infinite scroll
    const [prevScrollHeight, setPrevScrollHeight] = React.useState<number | null>(null);

    React.useLayoutEffect(() => {
        if (threadListRef.current) {
            const el = threadListRef.current;

            if (prevScrollHeight !== null && threads.length > 0) {
                // If we loaded more items (inserted at top), restore relative position
                const heightDesc = el.scrollHeight - prevScrollHeight;
                if (heightDesc > 0) {
                    el.scrollTop = heightDesc;
                }
                setPrevScrollHeight(null);
            } else if (sortAscending && prevScrollHeight === null) {
                // Initial load only for Chat Mode: Scroll to bottom
                // We utilize a small timeout or just run it if we are sure it's initial
                // But we need to distinguish "Initial Load" from "Update".
                // For simplified "Chat Mode", we usually want to stay at bottom unless user scrolled up.
                // Here we force bottom on mount or major refresh logic if at top? 
                // Let's stick to the previous behavior: Initial mount scroll to bottom.
                // We can use a ref to track if initial scroll is done?
            }
        }
    }, [threads.length, prevScrollHeight, sortAscending]);

    // デスクトップの表示バーの向き。端末（ブラウザ）ごとに覚える
    const [filterBarOrientation, setFilterBarOrientation] = React.useState<'vertical' | 'horizontal'>(() => {
        try {
            return localStorage.getItem(FILTER_BAR_ORIENTATION_KEY) === 'horizontal' ? 'horizontal' : 'vertical';
        } catch {
            return 'vertical';
        }
    });
    React.useLayoutEffect(() => {
        try {
            localStorage.setItem(FILTER_BAR_ORIENTATION_KEY, filterBarOrientation);
        } catch {
            // 保存できない環境では次回も縦から始まる
        }
        // 一覧の右にレール分の余白を取るかを CSS で切り替えるため、ルートに向きを出す（投稿欄の幅も合わせる）
        document.documentElement.dataset.filterBar = filterBarOrientation;
    }, [filterBarOrientation]);
    const toggleFilterBarOrientation = () =>
        setFilterBarOrientation(o => (o === 'vertical' ? 'horizontal' : 'vertical'));

    // 表示が切り替わったら（チャネル・フィルタ・並び順）、前回そこで動かした位置に戻す。
    // 一度も動かしていなければ最新の端（最新が下なら一番下、最新が上なら一番上）から始める。
    const viewKey = `${currentTeamId ?? ''}|${statusFilter}|${sortAscending ? 'newest-bottom' : 'newest-top'}`;
    // 位置を合わせ終えた表示のキー。合わせる前のスクロール（前の表示の DOM）で記憶を上書きしないために使う
    const readyViewKeyRef = React.useRef<string | null>(null);

    // スマホでは別のタブを開いている間、一覧が display: none で高さ 0 になる。その間に位置を合わせても
    // 効かず、出したときに一番古い投稿から始まってしまう。見えているかを覚え、出したときに合わせ直す。
    const [listShown, setListShown] = React.useState(true);
    const listMounted = !(threadsLoading && threads.length === 0);
    React.useEffect(() => {
        const el = threadListRef.current;
        if (!el) return;
        const observer = new ResizeObserver(() => setListShown(el.clientHeight > 0));
        observer.observe(el);
        return () => observer.disconnect();
    }, [listMounted]);

    React.useEffect(() => {
        if (!listShown && !scrollToThreadId) {
            readyViewKeyRef.current = null;
            return;
        }
        if (readyViewKeyRef.current === viewKey || threadsLoading) return;
        const el = threadListRef.current;
        if (!el) return;
        // サイドバーからのジャンプ待機中は、その位置合わせを優先する
        if (scrollToThreadId) {
            readyViewKeyRef.current = viewKey;
            return;
        }
        // 描画が落ち着くのを少し待ってから合わせる（データの差し替えが続くとタイマーはやり直し）
        const timer = setTimeout(() => {
            const distance = feedScrollMemory.get(viewKey) ?? 0;
            el.scrollTop = sortAscending ? el.scrollHeight - el.clientHeight - distance : distance;
            readyViewKeyRef.current = viewKey;
        }, 150);
        return () => clearTimeout(timer);
    }, [viewKey, sortAscending, threads.length, threadsLoading, scrollToThreadId, listShown]);

    // 最新の端にいる間は、新しい投稿が来ても端に付いていく（動かしていれば位置はそのまま）
    React.useLayoutEffect(() => {
        const el = threadListRef.current;
        if (!el || readyViewKeyRef.current !== viewKey || prevScrollHeight !== null) return;
        if ((feedScrollMemory.get(viewKey) ?? 0) === 0) {
            el.scrollTop = sortAscending ? el.scrollHeight - el.clientHeight : 0;
        }
    }, [threads.length, viewKey, sortAscending, prevScrollHeight]);

    const scrollbarHideTimer = React.useRef<number | null>(null);

    const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
        const el = e.currentTarget;

        // スクロール中のみバーを表示(.is-scrolling は style.css の scrollbar-color と連動)
        el.classList.add('is-scrolling');
        if (scrollbarHideTimer.current) window.clearTimeout(scrollbarHideTimer.current);
        scrollbarHideTimer.current = window.setTimeout(() => el.classList.remove('is-scrolling'), 900);

        // この表示で動かした位置を「最新の端からの距離」で覚える（位置合わせ前のスクロールは記録しない）
        if (readyViewKeyRef.current === viewKey) {
            const distance = sortAscending ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
            feedScrollMemory.set(viewKey, distance <= NEWEST_END_SNAP_PX ? 0 : distance);
        }

        // Check for top reach for "Load More" (Chat Mode)
        if (sortAscending && el.scrollTop === 0 && threads.length >= 50) {
            // Reached top, load more
            setPrevScrollHeight(el.scrollHeight);
            onLoadMore();
        }
    };

    const displayThreads = React.useMemo(() => {
        if (!threads) return [];
        // Chat Mode (sortAscending = true): Oldest -> Newest (Newest at Bottom)
        // News Mode (sortAscending = false): Newest -> Oldest (Newest at Top)
        return [...threads].sort((a, b) => {
            const dateA = new Date(a.created_at).getTime(); // Use created_at for strict chronological order
            const dateB = new Date(b.created_at).getTime();
            // Ascending (Chat): A - B
            // Descending (News): B - A
            return sortAscending ? dateA - dateB : dateB - dateA;
        });
    }, [threads, sortAscending]);

    // 表示対象。以前は同じ filter を「0件判定用」と「描画用」で2回まわしていた。
    // mentions フィルタは本文＋全返信を走査するので、素直に2回やると効く。
    const visibleThreads = React.useMemo(() => displayThreads.filter(thread => {
        // 未完了に連絡待ちは含めない（連絡待ちは専用タブと右サイドバーで数える）
        if (statusFilter === 'pending') return thread.status === 'pending' && !thread.waiting_contact;
        if (statusFilter === 'waiting') return thread.status === 'pending' && thread.waiting_contact;
        if (statusFilter === 'open') return thread.status === 'pending';
        if (statusFilter === 'completed') return thread.status === 'completed';
        if (statusFilter === 'mentions') {
            return hasMention(thread.content, currentProfile, user?.email || null) ||
                (thread.replies || []).some((r: any) => hasMention(r.content, currentProfile, user?.email || null));
        }
        if (statusFilter === 'myposts') return thread.user_id === user?.id;
        return true;
    }), [displayThreads, statusFilter, currentProfile, user?.email, user?.id]);

    // Handle scroll to specific thread (from sidebar navigation)
    React.useEffect(() => {
        if (scrollToThreadId && !threadsLoading && threads.length > 0) {
            // チーム切替/フィルタ変更の refetch 完了前に古い DOM へスクロールすると、
            // 直後の再描画で位置がリセットされる。対象がデータに現れるまで待つ。
            if (!threads.some(t => t.id === scrollToThreadId)) return;
            let retryCount = 0;
            const maxRetries = 80; // 8 秒。ジャンプ時に limit 拡大 → 再フェッチが挟まるため長めに待つ

            const tryScroll = () => {
                const el = document.getElementById(`thread-${scrollToThreadId}`);
                if (el) {
                    console.log('Scrolling to thread:', scrollToThreadId);
                    // smooth は直後の Replies 描画等でキャンセルされるため即時スクロール。
                    // 遅れて高さが変わってもズレないよう少し後に再度合わせる。
                    el.scrollIntoView({ behavior: 'auto', block: 'center' });
                    setTimeout(() => {
                        document.getElementById(`thread-${scrollToThreadId}`)?.scrollIntoView({ behavior: 'auto', block: 'center' });
                    }, 600);
                    el.classList.add('highlight-thread');
                    setTimeout(() => el.classList.remove('highlight-thread'), 3000);
                    if (onScrollComplete) onScrollComplete();
                } else if (retryCount < maxRetries) {
                    retryCount++;
                    setTimeout(tryScroll, 100);
                } else {
                    console.warn('Scroll target not found after retries:', scrollToThreadId);
                    if (onScrollComplete) onScrollComplete();
                }
            };

            tryScroll();
        }
    }, [scrollToThreadId, threadsLoading, threads, onScrollComplete]);

    // 初回起動時だけ何も出さない。以降は枠(フィルタタブ等)を残したまま
    // 中身だけ差し替える。チャネル切替のたびにパネルごと消えると、
    // 速くなっていても「一瞬飛ぶ」ぶん遅く見える。
    if (threads.length > 0) hasRenderedRef.current = true;
    if (threadsLoading && threads.length === 0 && !hasRenderedRef.current) {
        return null;
    }

    if (error) {
        return (
            <div style={{ padding: '20px', color: 'var(--danger)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div>通信エラーが発生しました。ネットワーク接続を確認してください。</div>
                <button
                    className="btn btn-outline"
                    style={{ width: 'fit-content' }}
                    onClick={() => refetch()}
                >
                    再試行
                </button>
            </div>
        );
    }

    const currentTeamName = currentTeamId
        ? teams.find(t => t.id === currentTeamId)?.name || 'Team'
        : 'All Teams';

    const mentionOptions = {
        allProfiles: profiles,
        allTags: tags,
        currentProfile: currentProfile,
        currentUserEmail: user?.email || null
    };

    const getProfile = (name: string, id?: string) => {
        if (id) return profiles.find(p => p.id === id);
        return profiles.find(p => p.display_name === name || p.email === name);
    };

    /** FC追記スレッドを手で完了にするとき、FC 側がまだ終わっていなければ確認する。
     *
     *  タイトルは「FC追記 12608190123 562513 物件名」の形。11桁が依頼番号。
     *  FC 側の状況は巡回担当の端末が `fc_watch_case` に運んでくる
     *  （Contact はクラウドなので FC を直接は見られない）。
     *  状況が取れないときは黙って通す。**確認できないことを理由に操作を止めない。**
     */
    const confirmIfFcNotDone = async (thread: any): Promise<boolean> => {
        const m = /(\d{11})/.exec(thread?.title || '');
        if (!m || !/FC追記/.test(thread?.title || '')) return true;
        const refno = m[1];
        try {
            // select('*') なのは memo_read 列が無い環境でも 400 にしないため
            const { data } = await supabase
                .from('fc_watch_case').select('*').eq('refno', refno).maybeSingle();
            const st = (data?.status || '').trim();
            if (!st) return true;                                   // 状況不明なら通す

            // 自動完了と同じ条件を見る（放っておいても閉じるものは黙って通す）。
            //   (1) 対応完了 / 対応報告済み            … 既読は問わない
            //   (2) 対応中 / 引継済 以外 かつ 追記が既読 … 2026-08-25 追加
            if (st.includes('対応完了') || st.includes('対応報告済み')) return true;
            const inProgress = st.includes('対応中') || st.includes('引継');
            const memoRead = !!(data as any)?.memo_read;
            if (!inProgress && memoRead) return true;

            const when = data?.updated_at
                ? new Date(data.updated_at).toLocaleString('ja-JP', { hour12: false })
                : '';
            return window.confirm(
                'FC 側はまだ完了していません。\n\n'
                + `　依頼番号: ${refno}\n`
                + `　FC の状況: ${st}${when ? `（${when} 時点）` : ''}\n`
                + `　追記の既読: ${memoRead ? '確認済み' : '未確認'}\n\n`
                + (inProgress
                    ? '「対応中 / 引継済」の間は、追記が既読でも自動完了しません。\n'
                    : '追記が FC 側で確認済みになれば自動で完了になります。\n')
                + '（対応報告済み / 対応完了 になった場合も自動で完了します）\n'
                + 'それでも今ここで完了にしますか？'
            );
        } catch {
            return true;                                            // 引けなくても止めない
        }
    };

    const handleToggleStatus = async (threadId: string, currentStatus: string) => {
        if (!user) return;
        const newStatus = currentStatus === 'completed' ? 'pending' : 'completed';
        const before = threads.find((x: any) => String(x.id) === String(threadId));
        if (newStatus === 'completed') {
            if (before && !(await confirmIfFcNotDone(before))) return;
        }
        const payload: any = { status: newStatus, completed_auto: false };
        if (newStatus === 'completed') {
            payload.completed_by = user.id;
            payload.completed_at = new Date().toISOString();
            payload.waiting_contact = false;
            payload.waiting_by = null;
            payload.waiting_at = null;
        } else {
            payload.completed_by = null;
            payload.completed_at = null;
        }

        // 楽観更新: 全件 refetch を待たずに表示を即切り替える（失敗時は戻す）
        mutateThread(threadId, payload);
        try {
            const timeout = new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('タイムアウトしました（15秒）')), 15000)
            );
            const { error } = await Promise.race([
                supabase.from('threads').update(payload).eq('id', threadId),
                timeout
            ]) as any;
            if (error) throw error;
            refetch(true);
        } catch (e: any) {
            if (before) {
                mutateThread(threadId, {
                    status: before.status,
                    completed_auto: before.completed_auto,
                    completed_by: before.completed_by,
                    completed_at: before.completed_at,
                    waiting_contact: before.waiting_contact,
                    waiting_by: before.waiting_by,
                    waiting_at: before.waiting_at,
                });
            }
            alert('更新に失敗しました: ' + e.message);
        }
    };

    const handleToggleWaiting = async (threadId: string, current: boolean) => {
        if (!user) return;
        const next = !current;
        const payload = {
            waiting_contact: next,
            waiting_by: next ? user.id : null,
            waiting_at: next ? new Date().toISOString() : null,
        };
        const before = threads.find((x: any) => String(x.id) === String(threadId));
        // 楽観更新: 表示は即切り替え、失敗時は戻す
        mutateThread(threadId, payload);
        try {
            const timeout = new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('タイムアウトしました（15秒）')), 15000)
            );
            const { error } = await Promise.race([
                supabase.from('threads').update(payload).eq('id', threadId),
                timeout
            ]) as any;
            if (error) throw error;
            refetch(true);
        } catch (e: any) {
            if (before) {
                mutateThread(threadId, {
                    waiting_contact: before.waiting_contact,
                    waiting_by: before.waiting_by,
                    waiting_at: before.waiting_at,
                });
            }
            alert('連絡待ちの更新に失敗しました: ' + e.message);
        }
    };

    const handleDeleteThread = async (threadId: string) => {
        if (!window.confirm('この投稿を削除しますか？')) return;
        const { error } = await supabase.from('threads').delete().eq('id', threadId);
        if (error) {
            alert('削除に失敗しました: ' + error.message);
        } else {
            refetch(true);
        }
    };

    // thread_reminders テーブルから対象スレッドのリマインドを取得してパネルを開く
    const openRemindPanel = async (threadId: string) => {
        const { data } = await supabase
            .from('thread_reminders')
            .select('id, remind_at')
            .eq('thread_id', threadId)
            .order('remind_at', { ascending: true });
        const rows = (data || []).map((r: any) => {
            const d = new Date(r.remind_at);
            const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
                .toISOString().slice(0, 16);
            return { id: r.id, value: local };
        });
        setRemindPanel({ threadId, rows: rows.length > 0 ? rows : [{ id: null, value: '' }] });
    };

    const handleSaveRemindPanel = async () => {
        if (!remindPanel) return;
        setRemindSaving(true);
        try {
            const { threadId, rows } = remindPanel;
            const validRows = rows.filter(r => r.value.trim() !== '');

            // 既存行を取得し、削除が実際に成功したか .select() で検証する。
            // RLS の DELETE ポリシーが欠落していると Supabase は「成功 / 0 行削除」を返してしまい
            // 一括 delete + insert 戦略が累積バグを起こすため、明示的な検証を入れる。
            const { data: existing, error: fetchError } = await supabase
                .from('thread_reminders')
                .select('id')
                .eq('thread_id', threadId);
            if (fetchError) throw fetchError;
            const existingIds = (existing || []).map((r: any) => r.id);

            if (existingIds.length > 0) {
                const { data: deleted, error: deleteError } = await supabase
                    .from('thread_reminders')
                    .delete()
                    .eq('thread_id', threadId)
                    .select('id');
                if (deleteError) throw deleteError;
                if ((deleted || []).length !== existingIds.length) {
                    throw new Error(
                        `削除権限が不足しています（${existingIds.length} 件中 ${(deleted || []).length} 件のみ削除）。RLS DELETE ポリシーを確認してください。`
                    );
                }
            }

            if (validRows.length > 0) {
                const { error: insertError } = await supabase.from('thread_reminders').insert(
                    validRows.map(r => ({
                        thread_id: threadId,
                        remind_at: new Date(r.value).toISOString(),
                        reminder_sent: false,
                        // 設定者。これが無いと通知の宛先がスレッド作成者と
                        // メンション先しか分からず、設定した本人に届かない
                        created_by: user?.id ?? null,
                    }))
                );
                if (insertError) throw insertError;
            }
            setRemindPanel(null);
            refetch(true);
        } catch (e: any) {
            alert('リマインドの保存に失敗しました: ' + e.message);
        } finally {
            setRemindSaving(false);
        }
    };

    const handleAddReply = async (threadId: string) => {
        const inputEl = replyRefs.current[threadId];
        if (!inputEl) return;
        const content = inputEl.innerHTML;
        const plainText = inputEl.innerText.trim();

        if (!plainText) return;
        if (!user) return;
        if (replyUploading[threadId]) return;

        const authorName = currentProfile?.display_name || user.email || 'Unknown';
        const atts = replyAttachments[threadId] || [];

        // 楽観更新: 入力欄は即クリアし、返信を仮表示する（失敗時は復元）
        // id は送信前にここで決める。仮 id（temp-…）のままだと、refetch で差し替わるまでの
        // 数秒間に編集・削除されて uuid 不正の 400 になる。保存完了までは _sending で操作を塞ぐ。
        const tempId = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        inputEl.innerHTML = '';
        setReplyAttachments(prev => ({ ...prev, [threadId]: [] }));
        mutateThread(threadId, (t: any) => ({
            ...t,
            updated_at: nowIso,
            replies: [...(t.replies || []), {
                id: tempId,
                thread_id: threadId,
                content: content,
                author: authorName,
                user_id: user.id,
                created_at: nowIso,
                attachments: atts.length > 0 ? atts : null,
                _sending: true
            }],
        }));

        try {
            const timeout = new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('タイムアウトしました（15秒）')), 15000)
            );
            const { error } = await Promise.race([
                supabase.from('replies').insert([{
                    id: tempId,
                    thread_id: threadId,
                    content: content,
                    author: authorName,
                    user_id: user.id,
                    attachments: atts.length > 0 ? atts : null
                }]),
                timeout
            ]) as any;
            if (error) throw error;
            mutateThread(threadId, (t: any) => ({
                ...t,
                replies: (t.replies || []).map((r: any) =>
                    r.id === tempId ? { ...r, _sending: false } : r),
            }));

            // 親スレッドの updated_at 更新は表示に必須ではないので待たない
            supabase.from('threads').update({ updated_at: nowIso }).eq('id', threadId)
                .then(() => { }, () => { });
            refetch(true);
        } catch (e: any) {
            mutateThread(threadId, (t: any) => ({
                ...t,
                replies: (t.replies || []).filter((r: any) => r.id !== tempId),
            }));
            inputEl.innerHTML = content;
            setReplyAttachments(prev => ({ ...prev, [threadId]: atts }));
            alert('返信に失敗しました: ' + e.message);
        }
    };

    const handleReplyFileChange = async (threadId: string, e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files || []);
        if (files.length === 0 || !user) return;

        setReplyUploading(prev => ({ ...prev, [threadId]: true }));
        try {
            const newAtts: Attachment[] = [];
            for (const file of files) {
                const pendingId = Math.random().toString(36).substring(7);
                const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : '';
                
                // Add to local pending state
                setReplyPendingFiles(prev => ({
                    ...prev,
                    [threadId]: [...(prev[threadId] || []), { id: pendingId, file, previewUrl }]
                }));

                try {
                    const uploaded = await uploadFile(file);
                    if (uploaded) newAtts.push(uploaded);
                } finally {
                    // Remove from local pending state
                    setReplyPendingFiles(prev => ({
                        ...prev,
                        [threadId]: (prev[threadId] || []).filter(p => p.id !== pendingId)
                    }));
                    if (previewUrl) URL.revokeObjectURL(previewUrl);
                }
            }
            setReplyAttachments(prev => ({
                ...prev,
                [threadId]: [...(prev[threadId] || []), ...newAtts]
            }));
        } finally {
            setReplyUploading(prev => ({ ...prev, [threadId]: false }));
            if (e.target) e.target.value = '';
        }
    };

    const handleReplyAttachClick = async (threadId: string) => {
        // useOneDriveUpload hook now provides isAuthenticated state
        // detailed logic: 
        // 1. If authenticated, OPEN FILE PICKER IMMEDIATELY (sync)
        // 2. If not, attempt login (which opens popup)

        if (isAuthenticated) {
            const fileInput = document.querySelector(`input[data-reply-thread="${threadId}"]`) as HTMLInputElement;
            fileInput?.click();
        } else {
            // Trigger login directly on click to avoid "popup blocked" issues caused by async delays or window.confirm
            // The login function itself handles the popup
            const account = await login();
            if (account) {
                // If login successful, auto-click the file input
                const fileInput = document.querySelector(`input[data-reply-thread="${threadId}"]`) as HTMLInputElement;
                fileInput?.click();
            }
        }
    };

    const removeReplyAttachment = (threadId: string, index: number) => {
        setReplyAttachments(prev => ({
            ...prev,
            [threadId]: (prev[threadId] || []).filter((_, i) => i !== index)
        }));
    };

    const handleDeleteReply = async (replyId: string) => {
        if (!window.confirm('この返信を削除しますか？')) return;
        const { error } = await supabase.from('replies').delete().eq('id', replyId);
        if (error) {
            alert('削除に失敗しました: ' + error.message);
        } else {
            refetch(true);
        }
    };

    // 編集中の contentEditable に画像を貼ると base64 の原寸 <img> が本文へ埋め込まれ巨大表示になる。
    // 新規投稿/返信と同じく、画像はインライン埋め込みせず添付としてアップロードし、保存時に attachments へマージする。
    const handleEditPaste = async (e: React.ClipboardEvent, id: string) => {
        const items = e.clipboardData.items;
        const blobs: File[] = [];
        for (let i = 0; i < items.length; i++) {
            if (items[i].type.indexOf('image') !== -1) {
                const blob = items[i].getAsFile();
                if (blob) blobs.push(blob);
            }
        }

        if (blobs.length > 0 && user) {
            e.preventDefault(); // インライン埋め込みを防ぐ
            setEditUploading(prev => ({ ...prev, [id]: true }));
            try {
                for (const blob of blobs) {
                    const uploaded = await uploadFile(blob);
                    if (uploaded) {
                        setEditAttachments(prev => ({ ...prev, [id]: [...(prev[id] || []), uploaded] }));
                    }
                }
            } finally {
                setEditUploading(prev => ({ ...prev, [id]: false }));
            }
        } else {
            // 画像以外はプレーンテキストとして挿入（書式付き貼り付けの混入を防ぐ）
            e.preventDefault();
            const text = e.clipboardData.getData('text/plain');
            document.execCommand('insertText', false, text);
        }
    };

    const handleUpdateThread = async (threadId: string, existingAttachments?: any[] | null) => {
        const el = editRefs.current[threadId];
        if (!el) {
            console.error("Edit ref not found for thread:", threadId);
            return;
        }
        const content = el.innerHTML;
        const pasted = editAttachments[threadId] || [];
        const payload: { content: string; title?: string; attachments?: any[] } = { content };
        const newTitle = (editTitles[threadId] ?? '').trim();
        if (newTitle) payload.title = newTitle;
        if (pasted.length > 0) {
            payload.attachments = [...(existingAttachments || []), ...pasted];
        }

        const { error } = await supabase.from('threads').update(payload).eq('id', threadId);

        if (error) {
            console.error("Update failed:", error);
            alert('更新に失敗しました: ' + error.message);
        } else {
            setEditingThreadId(null);
            setEditAttachments(prev => { const n = { ...prev }; delete n[threadId]; return n; });
            setEditTitles(prev => { const n = { ...prev }; delete n[threadId]; return n; });
            refetch(true);
        }
    };

    const handleUpdateReply = async (replyId: string, existingAttachments?: any[] | null) => {
        const el = editRefs.current[replyId];
        if (!el) return;
        const content = el.innerHTML;
        const pasted = editAttachments[replyId] || [];
        const payload: { content: string; attachments?: any[] } = { content };
        if (pasted.length > 0) {
            payload.attachments = [...(existingAttachments || []), ...pasted];
        }

        const { error } = await supabase.from('replies').update(payload).eq('id', replyId);
        if (error) {
            alert('更新に失敗しました: ' + error.message);
        } else {
            setEditingReplyId(null);
            setEditAttachments(prev => { const n = { ...prev }; delete n[replyId]; return n; });
            refetch(true);
        }
    };

    const removeEditAttachment = (id: string, index: number) => {
        setEditAttachments(prev => ({ ...prev, [id]: (prev[id] || []).filter((_, i) => i !== index) }));
    };

    const renderEditAttachmentPreview = (id: string) => {
        const atts = editAttachments[id] || [];
        if (atts.length === 0 && !editUploading[id]) return null;
        return (
            <div className="attachment-preview-area" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }}>
                {atts.map((att, idx) => (
                    <div key={`edit-att-${idx}`} className="attachment-item" style={{ position: 'relative', width: '64px', height: '64px', background: 'rgba(255,255,255,0.1)', borderRadius: '4px', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid rgba(255,255,255,0.2)' }}>
                        {att.type.startsWith('image/') ? (
                            <img src={att.downloadUrl || att.thumbnailUrl || ''} alt={att.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        ) : (
                            <span style={{ fontSize: '14px' }}>📄</span>
                        )}
                        <div
                            className="attachment-remove"
                            onClick={(e) => { e.stopPropagation(); removeEditAttachment(id, idx); }}
                            style={{ position: 'absolute', top: 0, right: 0, background: 'rgba(0,0,0,0.5)', color: 'white', width: '18px', height: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', fontSize: '12px', zIndex: 2 }}
                        >
                            ×
                        </div>
                    </div>
                ))}
                {editUploading[id] && (
                    <div className="attachment-item uploading" style={{ width: '64px', height: '64px', background: 'rgba(255,255,255,0.05)', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--primary-light)' }}>
                        <Spinner size={16} />
                    </div>
                )}
            </div>
        );
    };

    const handleAddReaction = async (emoji: string, threadId?: string, replyId?: string) => {
        if (!user) return;

        const payload: any = {
            emoji,
            profile_id: user.id
        };

        if (threadId) payload.thread_id = threadId;
        if (replyId) payload.reply_id = replyId;

        const { error } = await supabase.from('reactions').insert([payload]);
        if (error) {
            console.error('リアクション追加エラー:', error);
            alert(`リアクション追加に失敗しました: ${error.message}`);
        } else {
            refetchReactions();
        }
    };

    const handleRemoveReaction = async (reactionId: string) => {
        const { error } = await supabase.from('reactions').delete().eq('id', reactionId);
        if (error) {
            console.error('リアクション削除エラー:', error);
        } else {
            refetchReactions();
        }
    };

    const renderAttachments = (attachments: any[] | null) => {
        if (!attachments || attachments.length === 0) return null;
        return (
            <div className="attachment-display" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '10px' }}>
                {attachments.map((att: any, idx: number) => {
                    const isOneDrive = att.storageProvider === 'onedrive' || att.id;
                    const isImageFile = (name?: string, type?: string) => {
                        const imgExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'];
                        return (type?.startsWith('image/')) || (name && imgExtensions.some(ext => name.toLowerCase().endsWith(ext)));
                    };
                    const isImage = isImageFile(att.name, att.type);
                    const isPdf = att.type === 'application/pdf' || (att.name && att.name.toLowerCase().endsWith('.pdf'));
                    return (
                        <div key={idx} className="attachment-group" style={{ display: 'flex', alignItems: 'flex-start', gap: '6px' }}>
                            <div className="attachment-wrapper" style={{ position: 'relative' }}>
                                <div
                                    onClick={async () => {
                                        if (isImage) {
                                            // Prefer direct link for <img> tag. If only webUrl exists, wait for refresh.
                                            const isDirectLink = (url: string) => url && (url.includes('download.aspx') || url.includes('content.office.net') || url.includes('public.blob.core.windows.net'));
                                            const initialUrl = isDirectLink(att.downloadUrl) ? att.downloadUrl : (isDirectLink(att.thumbnailUrl) ? att.thumbnailUrl : null);

                                            setPreviewAttId(att.id);
                                            setPreviewShareUrl(att.url || null);
                                            setPreviewImageUrl(initialUrl);

                                            // Always attempt to refresh on click to get the high-res direct link
                                            if (att.id) {
                                                const fresh = await getFreshAttachmentMetadata(att.id, att.driveId, att.url);
                                                if (fresh) {
                                                    setPreviewImageUrl(fresh.downloadUrl || fresh.thumbnailUrl);
                                                } else if (!isAuthenticated) {
                                                    // Request login without confirmation for direct feedback
                                                    const account = await login();
                                                    if (account) {
                                                        const freshAfter = await getFreshAttachmentMetadata(att.id, att.driveId, att.url);
                                                        if (freshAfter) setPreviewImageUrl(freshAfter.downloadUrl || freshAfter.thumbnailUrl);
                                                    }
                                                }
                                            }
                                        } else if (isPdf) {
                                            openPdfPreview(att);
                                        } else {
                                            if (att.id) {
                                                downloadFileFromOneDrive(att.id, att.name, att.driveId, att.url);
                                            } else {
                                                window.open(att.url, '_blank');
                                            }
                                        }
                                    }}
                                    style={{ cursor: 'pointer' }}
                                >
                                    {isImage ? (
                                        <ThreadImage
                                            att={att}
                                            getFreshMetadata={getFreshAttachmentMetadata}
                                            isAuthenticated={isAuthenticated}
                                            onLogin={login}
                                        />
                                    ) : (
                                        <div className="attachment-file-icon" title={isPdf ? 'クリックでプレビュー' : 'クリックでダウンロード'} style={{ width: '60px', height: '60px', background: isPdf ? 'rgba(229,57,53,0.08)' : 'rgba(255,255,255,0.05)', borderRadius: '4px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', fontSize: '24px', border: isPdf ? '1px solid rgba(229,57,53,0.3)' : '1px solid rgba(255,255,255,0.1)', gap: '2px' }}>
                                            {isPdf ? '📕' : '📄'}
                                            {isPdf && <span style={{ fontSize: '0.5rem', color: 'var(--text-muted)', fontWeight: 600 }}>PDF</span>}
                                        </div>
                                    )}
                                </div>
                                <div className="attachment-name" style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: '4px', maxWidth: '100px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {att.name}
                                </div>
                            </div>
                            {isOneDrive && (
                                <button
                                    className="btn-download-icon"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        downloadFileFromOneDrive(att.id, att.name, att.driveId, att.url);
                                    }}
                                    title="OneDriveからダウンロード"
                                    style={{ padding: '4px', background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', marginTop: '4px' }}
                                >
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                                        <polyline points="7 10 12 15 17 10"></polyline>
                                        <line x1="12" y1="15" x2="12" y2="3"></line>
                                    </svg>
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>
        );
    };

    return (
        <div
            className="feed-list"
            ref={threadListRef}
            style={{ overflowY: 'auto', height: '100%' }}
            onScroll={handleScroll}
        >
            {/* Desktop Header (Original UI) */}
            <div className="feed-header-sticky desktop-only">
                <div className="feed-header-left">
                    <h2 style={{ fontSize: '1.1rem', fontWeight: 700, lineHeight: 1.3, display: 'flex', flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: '4px 10px', margin: 0, overflowWrap: 'anywhere' }}>
                        {currentTeamName}
                        {/* 件数は「取得した数」ではなく「出している数」。自分宛ては本文を見て
                            絞り込むので、取得数のままだと一覧のカード数と合わない */}
                        <span className="num" style={{ color: 'var(--primary-light)', fontSize: '0.9rem', fontWeight: 'normal', lineHeight: 1, whiteSpace: 'nowrap' }}>{visibleThreads.length} 件</span>
                        <StatusFilterLabel value={statusFilter} />
                    </h2>
                </div>
                {filterBarOrientation === 'horizontal' && (
                    <div className="feed-header-right">
                        <StatusFilterRail
                            value={statusFilter}
                            onChange={onStatusChange}
                            sortAscending={sortAscending}
                            onToggleSort={onToggleSort}
                            orientation="horizontal"
                            onToggleOrientation={toggleFilterBarOrientation}
                        />
                    </div>
                )}
            </div>

            {/* デスクトップ（縦）: 表示切替と並べ替えは一覧の右隣の縦レール（スクロールしても同じ位置に残る） */}
            {filterBarOrientation === 'vertical' && (
                <div className="feed-rail-anchor desktop-only">
                    <StatusFilterRail
                        value={statusFilter}
                        onChange={onStatusChange}
                        sortAscending={sortAscending}
                        onToggleSort={onToggleSort}
                        orientation="vertical"
                        onToggleOrientation={toggleFilterBarOrientation}
                    />
                </div>
            )}

            {/* Mobile Header (New Integrated Sticky UI) */}
            <div className="mobile-only mobile-header-fixed">
                <div className="mobile-header-top-row">
                    <div className="mobile-team-name">
                        {currentTeamName}
                    </div>
                    <button
                        className="sort-minimal-btn"
                        onClick={onToggleSort}
                        aria-label={sortAscending ? '最新が下（古い順）' : '最新が上（新しい順）'}
                    >
                        {sortAscending ? (
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="m3 16 4 4 4-4" /><path d="M7 20V4" /><path d="M11 4h10" /><path d="M11 8h7" /><path d="M11 12h4" />
                            </svg>
                        ) : (
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="m3 8 4-4 4 4" /><path d="M7 4v16" /><path d="M11 12h4" /><path d="M11 16h7" /><path d="M11 20h10" />
                            </svg>
                        )}
                    </button>
                    <div className="mobile-thread-count num">
                        {visibleThreads.length}件
                    </div>
                </div>
                <div className="mobile-status-filter">
                    <StatusFilterBar value={statusFilter} onChange={onStatusChange} />
                </div>
            </div>

            {/* Load More Trigger / Loading Indicator could go here */}
            {sortAscending && threadsLoading && threads.length > 0 && (
                <div style={{ padding: '10px', display: 'flex', justifyContent: 'center' }}>
                    <Spinner size={16} />
                </div>
            )}

            {visibleThreads.length === 0 ? (
                <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
                    {threadsLoading ? <Spinner size={24} /> : '表示する投稿がありません。'}
                </div>
            ) : (
                visibleThreads
                    .map(thread => {
                        const authorProfile = getProfile(thread.author);
                        const authorAvatar = authorProfile?.avatar_url;

                        const completerProfile = thread.completed_by ? profiles.find(p => p.id === thread.completed_by) : null;
                        // FC 連動などで自動完了したものは「誰が押したか」が存在しない。
                        // completed_by が空なだけで判定すると、昔の手動完了（completed_by が
                        // 入っていない古いデータ）まで「自動」と偽ってしまうので、
                        // completed_auto を見る。
                        const isAutoCompleted = !!thread.completed_auto;
                        const completerName = isAutoCompleted
                            ? '自動完了'
                            : (completerProfile?.display_name || completerProfile?.email || 'Unknown');

                        return (
                            <div
                                key={thread.id}
                                id={`thread-${thread.id}`}
                                className={`task-card ${thread.is_pinned ? 'is-pinned' : ''} ${thread.status === 'completed' ? 'is-completed' : ''} ${thread.status !== 'completed' && thread.waiting_contact ? 'is-waiting' : ''} ${openMenuId === thread.id ? 'has-open-menu' : ''}`}
                                style={{ position: 'relative' }}
                            >
                                {thread.is_pinned && <div className="pinned-badge">重要</div>}

                                {/* ホバーでカードの右上に浮く操作（Teams と同じ位置）・2026-11-18 */}
                                {editingThreadId !== thread.id && (
                                    <div className="tc-float">
                                        <ReactionBar
                                            reactions={reactions.filter(r => r.thread_id === thread.id && !r.reply_id)}
                                            profiles={profiles}
                                            currentUserId={user?.id}
                                            currentProfile={currentProfile}
                                            onAdd={(emoji) => handleAddReaction(emoji, thread.id, undefined)}
                                            onRemove={handleRemoveReaction}
                                        />
                                        {thread.status !== 'completed' && (
                                            <button
                                                className={`btn btn-sm btn-status btn-waiting ${thread.waiting_contact ? 'active' : ''}`}
                                                title={thread.waiting_contact ? '連絡待ちを解除' : '連絡待ちにする'}
                                                style={{ width: '40px', height: '40px' }}
                                                onClick={() => handleToggleWaiting(thread.id, !!thread.waiting_contact)}
                                            >
                                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>
                                                </svg>
                                            </button>
                                        )}
                                        <button
                                            className={`btn btn-sm btn-status ${thread.status === 'completed' ? 'btn-revert' : 'btn-complete'}`}
                                            title={thread.status === 'completed' ? '未完了に戻す' : '完了にする'}
                                            style={{ width: '40px', height: '40px' }}
                                            onClick={() => handleToggleStatus(thread.id, thread.status)}
                                        >
                                            {thread.status === 'completed' ? (
                                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path><path d="M3 3v5h5"></path></svg>
                                            ) : (
                                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                                    <mask id={`ctm-m-check-${thread.id}`}>
                                                        <rect x="0" y="0" width="24" height="24" fill="#fff" />
                                                        <polyline points="16.5 9.5 10.5 15.5 7.5 12.5" stroke="#000" strokeWidth="2" fill="none" />
                                                    </mask>
                                                    <g className="ic-line">
                                                        <circle cx="12" cy="12" r="9.5"></circle>
                                                        <polyline points="16.5 9.5 10.5 15.5 7.5 12.5"></polyline>
                                                    </g>
                                                    <circle className="ic-fill" cx="12" cy="12" r="10.2" fill="currentColor" stroke="none" mask={`url(#ctm-m-check-${thread.id})`}></circle>
                                                </svg>
                                            )}
                                        </button>
                                        <DotMenu
                                            open={openMenuId === thread.id}
                                            onTriggerClick={(e) => {
                                                e.stopPropagation();
                                                setOpenSubmenuId(null);
                                                setOpenMenuId(prev => prev === thread.id ? null : thread.id);
                                            }}
                                            onClose={() => { setOpenMenuId(null); setOpenSubmenuId(null); }}
                                        >
                                            {(user?.id === thread.user_id || ['Admin', 'Manager'].includes(currentProfile?.role || '')) && (
                                                <>
                                                    {user?.id === thread.user_id && (
                                                        <div className="menu-item" onClick={() => {
                                                            setOpenMenuId(null);
                                                            setEditTitles(prev => ({ ...prev, [thread.id]: thread.title || '' }));
                                                            setEditingThreadId(thread.id);
                                                        }}>
                                                            <span className="menu-icon">
                                                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                                                                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                                                                </svg>
                                                            </span> 編集
                                                        </div>
                                                    )}
                                                    <div className="menu-item menu-item-delete" onClick={() => { setOpenMenuId(null); handleDeleteThread(thread.id); }}>
                                                        <span className="menu-icon">
                                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                <polyline points="3 6 5 6 21 6"></polyline>
                                                                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                                                                <line x1="10" y1="11" x2="10" y2="17"></line>
                                                                <line x1="14" y1="11" x2="14" y2="17"></line>
                                                            </svg>
                                                        </span> 削除
                                                    </div>
                                                    <div className="menu-item" onClick={() => {
                                                        setOpenMenuId(null);
                                                        openRemindPanel(thread.id);
                                                    }}>
                                                        <span className="menu-icon">
                                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                <circle cx="12" cy="12" r="10"></circle>
                                                                <polyline points="12 6 12 12 16 14"></polyline>
                                                            </svg>
                                                        </span> リマインド編集
                                                    </div>
                                                    {['Admin', 'Manager'].includes(currentProfile?.role || '') && (
                                                        <div
                                                            className="menu-item move-team-item"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setSubmenuUp(e.currentTarget.getBoundingClientRect().top > window.innerHeight / 2);
                                                                setOpenSubmenuId(prev => prev === thread.id ? null : thread.id);
                                                            }}
                                                        >
                                                            <span className="menu-icon">
                                                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                    <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
                                                                </svg>
                                                            </span> チーム移動
                                                            <div className={`submenu${openSubmenuId === thread.id ? ' submenu-open' : ''}${submenuUp ? ' submenu-up' : ''}`} onClick={(e) => e.stopPropagation()}>
                                                                {teams
                                                                    .filter(t => t.id !== thread.team_id)
                                                                    .map(t => {
                                                                        const parentName = t.parent_id ? teams.find(p => p.id === t.parent_id)?.name : null;
                                                                        return { team: t, parentName, label: parentName ? `${parentName} / ${t.name}` : t.name };
                                                                    })
                                                                    .sort((a, b) => a.label.localeCompare(b.label, 'ja'))
                                                                    .map(({ team: t, parentName, label }) => (
                                                                    <div key={t.id} className="menu-item" onClick={async (e) => {
                                                                        e.stopPropagation();
                                                                        setOpenSubmenuId(null);
                                                                        setOpenMenuId(null);
                                                                        if (window.confirm(`この投稿を「${label}」へ移動しますか？`)) {
                                                                            const { error } = await supabase.from('threads').update({ team_id: t.id }).eq('id', thread.id);
                                                                            if (error) alert('移動に失敗しました: ' + error.message);
                                                                            else refetch(true);
                                                                        }
                                                                    }}>
                                                                        {parentName && (
                                                                            <span style={{ color: 'var(--text-muted)', fontSize: '0.78em', whiteSpace: 'nowrap' }}>
                                                                                {parentName} /&nbsp;
                                                                            </span>
                                                                        )}
                                                                        {t.name}
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        </div>
                                                    )}
                                                </>
                                            )}

                                            {/* AI架電（voice-agent）への起票。DB は繋がず、起票フォームを前入力で開くだけ */}
                                            {AI_CALL_URL && <div className="menu-item" onClick={() => {
                                                setOpenMenuId(null);
                                                const q = new URLSearchParams({
                                                    scenario: 'taiou-nichiji',
                                                    property: thread.title || '',
                                                    note: `CTM: ${thread.title || ''} (#${thread.id})`,
                                                });
                                                window.open(`${AI_CALL_URL}/#/targets?${q.toString()}`, '_blank', 'noopener');
                                            }}>
                                                <span className="menu-icon">
                                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                        <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>
                                                    </svg>
                                                </span> AI架電に起票
                                            </div>}
                                        </DotMenu>
                                    </div>
                                )}


                                {/* 左列: 本文側。操作と状態は右列 .tc-side にまとめる */}
                                <div className="tc-main">
                                    <div className="avatar-container">
                                        <div className="avatar">
                                            {authorAvatar ? (
                                                <img src={authorAvatar} alt="" loading="lazy" decoding="async" style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} />
                                            ) : (
                                                (thread.author && thread.author[0].toUpperCase())
                                            )}
                                        </div>
                                        <div className="status-dot active"></div>
                                    </div>
                                <div className="task-header-meta">
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1, minWidth: 0 }}>
                                        <div className="task-author-info" style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: '0 8px', minWidth: 0 }}>
                                            <span className="author-name">{thread.author}</span>
                                            <span className="num" style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                                {formatDate(thread.created_at)}
                                            </span>
                                            {(() => {
                                                const now = new Date().toISOString();
                                                const upcoming = (thread.reminders || [])
                                                    .filter((r: any) => r.remind_at > now)
                                                    .sort((a: any, b: any) => a.remind_at.localeCompare(b.remind_at));
                                                return upcoming.map((r: any) => (
                                                    <span key={r.id} className="num" style={{ fontSize: '0.72rem', color: 'var(--accent)', background: 'rgba(0,210,255,0.07)', border: '1px solid rgba(0,210,255,0.2)', borderRadius: '4px', padding: '2px 6px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                                                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                            <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
                                                        </svg>
                                                        {new Date(r.remind_at).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                                                    </span>
                                                ));
                                            })()}
                                            {/* 状態はアイコンだけの小さなバッジ。氏名と時刻はツールチップに回す
                                                （バッジに名前を入れない・2026-11-18） */}
                                            {thread.status === 'completed' && (
                                                <span
                                                    className="tc-state tc-state-done"
                                                    title={isAutoCompleted
                                                        ? `自動完了（FC連動）  ${formatDate(thread.completed_at)}`
                                                        : `完了者: ${completerName}  ${formatDate(thread.completed_at)}`}
                                                >
                                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                                        <polyline points="20 6 9 17 4 12"></polyline>
                                                    </svg>
                                                    {!isAutoCompleted && (completerProfile?.avatar_url
                                                        ? <img src={completerProfile.avatar_url} alt="" loading="lazy" decoding="async" />
                                                        : <span className="tc-state-ini">{(completerName || '?').slice(0, 1)}</span>)}
                                                </span>
                                            )}
                                            {thread.status !== 'completed' && thread.waiting_contact && thread.waiting_at && (() => {
                                                const waitingProfile = thread.waiting_by ? profiles.find(p => p.id === thread.waiting_by) : null;
                                                const waitingName = waitingProfile?.display_name || waitingProfile?.email || '不明';
                                                return (
                                                    <span className="tc-state tc-state-wait" title={`連絡待ち: ${waitingName}  ${formatDate(thread.waiting_at)}`}>
                                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                            <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>
                                                        </svg>
                                                        {waitingProfile?.avatar_url
                                                            ? <img src={waitingProfile.avatar_url} alt="" loading="lazy" decoding="async" />
                                                            : <span className="tc-state-ini">{waitingName.slice(0, 1)}</span>}
                                                    </span>
                                                );
                                            })()}
                                        </div>
                                    </div>
                                    {currentTeamId === null && (
                                        <div className="team-badge">
                                            {teams.find(t => t.id === thread.team_id)?.name || 'Unknown'}
                                        </div>
                                    )}
                                </div>


                                {remindPanel && remindPanel.threadId === thread.id && (
                                    <div style={{ padding: '10px', background: 'rgba(255,255,255,0.05)', borderRadius: '8px', marginBottom: '10px', border: '1px solid rgba(255,255,255,0.1)' }}>
                                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
                                            </svg>
                                            リマインド設定
                                        </div>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                            {remindPanel.rows.map((row, idx) => (
                                                <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                    <WaterDateTimePicker
                                                        value={row.value}
                                                        onChange={(v) => setRemindPanel(prev => prev ? {
                                                            ...prev,
                                                            rows: prev.rows.map((r, i) => i === idx ? { ...r, value: v } : r)
                                                        } : null)}
                                                        disabled={remindSaving}
                                                        title={`リマインド ${idx + 1}`}
                                                    />
                                                    {remindPanel.rows.length > 1 && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setRemindPanel(prev => prev ? {
                                                                ...prev,
                                                                rows: prev.rows.filter((_, i) => i !== idx)
                                                            } : null)}
                                                            style={{ background: 'none', border: 'none', color: 'rgba(255,100,100,0.7)', cursor: 'pointer', fontSize: '16px', padding: '0 2px' }}
                                                            title="削除"
                                                        >×</button>
                                                    )}
                                                </div>
                                            ))}
                                            {/* ➕ 枠付きボタン */}
                                            <button
                                                type="button"
                                                onClick={() => setRemindPanel(prev => prev ? { ...prev, rows: [...prev.rows, { id: null, value: '' }] } : null)}
                                                style={{
                                                    background: 'rgba(100,180,255,0.1)',
                                                    border: '1px solid rgba(100,180,255,0.35)',
                                                    borderRadius: '6px',
                                                    color: 'rgba(150,210,255,0.9)',
                                                    cursor: 'pointer',
                                                    fontSize: '14px',
                                                    padding: '3px 10px',
                                                    alignSelf: 'flex-start',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '4px',
                                                }}
                                                title="リマインドを追加"
                                            >
                                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                    <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
                                                </svg>
                                                追加
                                            </button>
                                        </div>
                                        <div style={{ display: 'flex', gap: '6px', marginTop: '10px' }}>
                                            <button className="btn btn-primary" style={{ padding: '4px 14px', fontSize: '0.8rem' }} onClick={handleSaveRemindPanel} disabled={remindSaving}>
                                                {remindSaving ? '保存中...' : '保存'}
                                            </button>
                                            <button className="btn btn-secondary" style={{ padding: '4px 14px', fontSize: '0.8rem' }} onClick={() => setRemindPanel(null)} disabled={remindSaving}>
                                                キャンセル
                                            </button>
                                        </div>
                                    </div>
                                )}

                                <div className="task-title-line" id={`title-${thread.id}`}>{thread.title}</div>
                                {editingThreadId === thread.id ? (
                                    <div className="edit-form" style={{ marginBottom: '10px' }}>
                                        <input
                                            type="text"
                                            className="input-field"
                                            value={editTitles[thread.id] ?? thread.title ?? ''}
                                            onChange={(e) => setEditTitles(prev => ({ ...prev, [thread.id]: e.target.value }))}
                                            placeholder="件名"
                                            style={{ marginBottom: '8px', fontWeight: 600 }}
                                        />
                                        <div
                                            ref={(el) => {
                                                if (el) {
                                                    editRefs.current[thread.id] = el;
                                                    // Initialize content only once if empty
                                                    if (!el.innerHTML && thread.content) {
                                                        el.innerHTML = thread.content;
                                                    }
                                                }
                                            }}
                                            contentEditable
                                            className="input-field rich-editor"
                                            style={{ minHeight: '80px', marginBottom: '8px', color: 'var(--text-main)' }}
                                            onInput={(e) => handleInput(e, thread.id)}
                                            onPaste={(e) => handleEditPaste(e, thread.id)}
                                            onKeyDown={(e) => {
                                                handleKeyDown(e, thread.id, e.currentTarget);
                                                if (isOpen && targetThreadId === thread.id) {
                                                    // Handle other mention keys if needed
                                                }
                                            }}
                                        />
                                        {renderEditAttachmentPreview(thread.id)}
                                        {isOpen && targetThreadId === thread.id && (
                                            <MentionList
                                                candidates={candidates}
                                                activeIndex={activeIndex}
                                                onSelect={(c) => {
                                                    const el = editRefs.current[thread.id];
                                                    if (el) insertMention(c, el);
                                                }}
                                                style={{
                                                    top: mentionCoords.top + (mentionPosition === 'top' ? -5 : 5),
                                                    left: mentionCoords.left,
                                                    position: 'fixed',
                                                    transform: mentionPosition === 'top' ? 'translateY(-100%)' : 'none'
                                                }}
                                            />
                                        )}
                                        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                                            <button className="btn btn-sm" onClick={() => setEditingThreadId(null)}>キャンセル</button>
                                            <button className="btn btn-sm btn-primary" onClick={() => handleUpdateThread(thread.id, thread.attachments)}>保存</button>
                                        </div>
                                    </div>
                                ) : (
                                    <>
                                        <div className={`thread-expandable-wrapper ${expandedThreads.has(thread.id) ? 'expanded' : (needsExpandMap[thread.id] ? 'collapsed' : 'none')}`}>
                                            <div
                                                ref={measureRef(thread.id)}
                                                data-measure-id={thread.id}
                                                className="task-content"
                                                dangerouslySetInnerHTML={{ __html: highlightMentions(thread.content, mentionOptions) }}
                                                style={{ whiteSpace: 'pre-wrap' }}
                                            />

                                            {renderAttachments(thread.attachments)}

                                            <div className={`reply-section ${(!thread.replies || thread.replies.length === 0) ? 'is-empty' : ''}`}>
                                                {thread.replies && thread.replies.length > 0 && (
                                                    <div className="reply-scroll-area">
                                                        {[...thread.replies].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()).map(reply => {
                                                            const replyAuthorProfile = getProfile(reply.author);
                                                            const replyAvatar = replyAuthorProfile?.avatar_url;
                                                            const hasAttachments = reply.attachments && reply.attachments.length > 0;
                                                            const needsReplyExpandByHeight = needsExpandMap[`reply-${reply.id}`];
                                                            const needsReplyExpand = hasAttachments || needsReplyExpandByHeight;

                                                            return (
                                                                <div key={reply.id} className="reply-item" style={{ position: 'relative' }}>
                                                                    <DotMenu
                                                                        open={openMenuId === reply.id}
                                                                        onTriggerClick={(e) => {
                                                                            e.stopPropagation();
                                                                            setOpenMenuId(prev => prev === reply.id ? null : reply.id);
                                                                        }}
                                                                        onClose={() => setOpenMenuId(null)}
                                                                        containerStyle={{ top: '2px', right: '2px', transform: 'scale(0.8)' }}
                                                                    >
                                                                        {!reply._sending && (user?.id === reply.user_id || ['Admin', 'Manager'].includes(currentProfile?.role || '')) && (
                                                                            <>
                                                                                {user?.id === reply.user_id && (
                                                                                    <div className="menu-item" onClick={() => { setOpenMenuId(null); setEditingReplyId(reply.id); }}>
                                                                                        <span className="menu-icon">
                                                                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                                                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                                                                                                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                                                                                            </svg>
                                                                                        </span> 編集
                                                                                    </div>
                                                                                )}
                                                                                <div className="menu-item menu-item-delete" onClick={() => { setOpenMenuId(null); handleDeleteReply(reply.id); }}>
                                                                                    <span className="menu-icon">
                                                                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                                            <polyline points="3 6 5 6 21 6"></polyline>
                                                                                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                                                                                            <line x1="10" y1="11" x2="10" y2="17"></line>
                                                                                            <line x1="14" y1="11" x2="14" y2="17"></line>
                                                                                        </svg>
                                                                                    </span> 削除
                                                                                </div>
                                                                            </>
                                                                        )}
                                                                    </DotMenu>
                                                                    <div className="reply-header">
                                                                        <div className="avatar" style={{ width: '20px', height: '20px', fontSize: '0.6rem' }}>
                                                                            {replyAvatar ? (
                                                                                <img src={replyAvatar} alt="" loading="lazy" decoding="async" style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} />
                                                                            ) : (
                                                                                (reply.author && reply.author[0].toUpperCase())
                                                                            )}
                                                                        </div>
                                                                        <span>{reply.author}</span>
                                                                        <span className="num">{formatDate(reply.created_at)}</span>
                                                                    </div>
                                                                    {editingReplyId === reply.id ? (
                                                                        <div className="edit-form" style={{ marginTop: '5px' }}>
                                                                            <div style={{ position: 'relative' }}>
                                                                                <div
                                                                                    ref={(el) => {
                                                                                        if (el) {
                                                                                            editRefs.current[reply.id] = el;
                                                                                            if (!el.innerHTML && reply.content) {
                                                                                                el.innerHTML = reply.content;
                                                                                            }
                                                                                        }
                                                                                    }}
                                                                                    contentEditable
                                                                                    className="input-field rich-editor"
                                                                                    style={{ minHeight: '60px', marginBottom: '8px', color: 'var(--text-main)', fontSize: '0.85rem' }}
                                                                                    onInput={(e) => handleInput(e, reply.id)}
                                                                                    onPaste={(e) => handleEditPaste(e, reply.id)}
                                                                                    onKeyDown={(e) => {
                                                                                        handleKeyDown(e, reply.id, e.currentTarget);
                                                                                    }}
                                                                                />
                                                                                {isOpen && targetThreadId === reply.id && (
                                                                                    <MentionList
                                                                                        candidates={candidates}
                                                                                        activeIndex={activeIndex}
                                                                                        onSelect={(c) => {
                                                                                            const el = editRefs.current[reply.id];
                                                                                            if (el) insertMention(c, el);
                                                                                        }}
                                                                                        style={{
                                                                                            top: mentionCoords.top + (mentionPosition === 'top' ? -5 : 5),
                                                                                            left: mentionCoords.left,
                                                                                            position: 'fixed',
                                                                                            transform: mentionPosition === 'top' ? 'translateY(-100%)' : 'none',
                                                                                            zIndex: 10000
                                                                                        }}
                                                                                    />
                                                                                )}
                                                                            </div>
                                                                            {renderEditAttachmentPreview(reply.id)}
                                                                            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                                                                                <button className="btn btn-sm" onClick={() => setEditingReplyId(null)}>キャンセル</button>
                                                                                <button className="btn btn-sm btn-primary" onClick={() => handleUpdateReply(reply.id, reply.attachments)}>保存</button>
                                                                            </div>
                                                                        </div>
                                                                    ) : (
                                                                        <div className="reply-body-container">
                                                                            <div className={`reply-expandable-wrapper ${(needsReplyExpand && !expandedThreads.has(reply.id)) ? 'collapsed' : 'expanded'}`}>
                                                                                <div
                                                                                    ref={measureRef(`reply-${reply.id}`)}
                                                                                    data-measure-id={`reply-${reply.id}`}
                                                                                    className="reply-content"
                                                                                    dangerouslySetInnerHTML={{ __html: highlightMentions(reply.content, mentionOptions) }}
                                                                                />                                                                                {renderAttachments(reply.attachments)}
                                                                            </div>

                                                                            {needsReplyExpand && (
                                                                                <button
                                                                                    className={`expand-btn ${expandedThreads.has(reply.id) ? 'active' : ''}`}
                                                                                    onClick={() => toggleExpand(reply.id)}
                                                                                >
                                                                                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                                                                        <polyline points="6 9 12 15 18 9"></polyline>
                                                                                    </svg>
                                                                                    {expandedThreads.has(reply.id) ? '閉じる' : (hasAttachments ? '詳細/ファイルを表示' : '詳細を表示')}
                                                                                </button>
                                                                            )}
                                                                        </div>
                                                                    )}
                                                                    <ReactionBar
                                                                        reactions={reactions.filter(r => r.reply_id === reply.id)}
                                                                        profiles={profiles}
                                                                        currentUserId={user?.id}
                                                                        currentProfile={currentProfile}
                                                                        onAdd={(emoji) => handleAddReaction(emoji, undefined, reply.id)}
                                                                        onRemove={handleRemoveReaction}
                                                                        style={{ marginTop: '4px' }}
                                                                    />
                                                                </div>
                                                            )
                                                        })}
                                                    </div>
                                                )}
                                            </div>
                                        </div>

                                        {needsExpandMap[thread.id] && (
                                            <button
                                                className={`expand-btn thread-main-expand-btn ${expandedThreads.has(thread.id) ? 'active' : ''}`}
                                                onClick={() => toggleExpand(thread.id)}
                                            >
                                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                    <polyline points="6 9 12 15 18 9"></polyline>
                                                </svg>
                                                {expandedThreads.has(thread.id) ? 'スレッドを閉じる' : 'スレッド全文/返信を表示'}
                                            </button>
                                        )}
                                    </>
                                )}
                                </div>

                                {editingThreadId !== thread.id && (
                                    <>
                                        {/* 下の 1 行にまとめる: 左＝リアクション（この投稿への反応）、中＝返信入力、
                                            右＝クリップ・送信 ｜ 電話・完了 ・ 状態バッジ（2026-11-04） */}
                                        <div className="tc-bar">
                                            {thread.status !== 'completed' && (
                                                <div className="reply-form" style={{ display: 'flex', gap: '6px', alignItems: 'center', flex: 1, minWidth: 0 }}>
                                                    <div style={{ flex: 1, position: 'relative' }}>
                                                        <div
                                                            ref={(el) => { if (el) replyRefs.current[thread.id] = el; }}
                                                            contentEditable
                                                            className="input-field btn-sm rich-editor"
                                                            data-placeholder="返信を入力"
                                                            style={{ minHeight: '38px', marginTop: 0, padding: '8px' }}
                                                            onInput={(e: React.FormEvent<HTMLDivElement>) => {
                                                                handleInput(e, thread.id);
                                                            }}
                                                            onKeyDown={(e: React.KeyboardEvent<HTMLDivElement>) => {
                                                                handleKeyDown(e, thread.id, e.currentTarget);
                                                                if (isOpen && targetThreadId === thread.id) {
                                                                    if (['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(e.key)) {
                                                                        return;
                                                                    }
                                                                }
                                                                // IME 変換確定の Enter で送信しない(サイドバーの簡易返信と同じ扱い)
                                                                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                                                    e.preventDefault();
                                                                    handleAddReply(thread.id);
                                                                }
                                                            }}
                                                            onPaste={async (e: React.ClipboardEvent) => {
                                                                const items = e.clipboardData.items;
                                                                let hasImage = false;

                                                                for (let i = 0; i < items.length; i++) {
                                                                    if (items[i].type.indexOf('image') !== -1) {
                                                                        const blob = items[i].getAsFile();
                                                                        if (blob && user) {
                                                                            hasImage = true;
                                                                            setReplyUploading(prev => ({ ...prev, [thread.id]: true }));
                                                                            try {
                                                                                const uploaded = await uploadFile(blob);
                                                                                if (uploaded) {
                                                                                    setReplyAttachments(prev => ({
                                                                                        ...prev,
                                                                                        [thread.id]: [...(prev[thread.id] || []), uploaded]
                                                                                    }));
                                                                                }
                                                                            } finally {
                                                                                setReplyUploading(prev => ({ ...prev, [thread.id]: false }));
                                                                            }
                                                                        }
                                                                    }
                                                                }

                                                                if (hasImage) {
                                                                    e.preventDefault();
                                                                } else {
                                                                    e.preventDefault();
                                                                    const text = e.clipboardData.getData('text/plain');
                                                                    document.execCommand('insertText', false, text);
                                                                }
                                                            }}
                                                        />
                                                        {isOpen && targetThreadId === thread.id && (
                                                            <MentionList
                                                                candidates={candidates}
                                                                activeIndex={activeIndex}
                                                                onSelect={(c) => {
                                                                    const el = replyRefs.current[thread.id];
                                                                    if (el) insertMention(c, el);
                                                                }}
                                                                style={{
                                                                    top: mentionCoords.top + (mentionPosition === 'top' ? -5 : 5),
                                                                    left: mentionCoords.left,
                                                                    position: 'fixed',
                                                                    transform: mentionPosition === 'top' ? 'translateY(-100%)' : 'none',
                                                                    zIndex: 10000
                                                                }}
                                                            />
                                                        )}
                                                        {((replyAttachments[thread.id]?.length || 0) > 0 || (replyPendingFiles[thread.id]?.length || 0) > 0) && (
                                                            <div className="attachment-preview-area" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' }}>
                                                                {/* すでにアップロード済みのファイル */}
                                                                {(replyAttachments[thread.id] || []).map((att, idx) => (
                                                                    <div key={`att-${idx}`} className="attachment-item" style={{ position: 'relative', width: '80px', height: '80px', background: 'rgba(255,255,255,0.1)', borderRadius: '4px', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid rgba(255,255,255,0.2)', cursor: 'pointer' }} onClick={() => setSelectedPreviewUrl(att.downloadUrl || att.thumbnailUrl || null)}>
                                                                        {att.type.startsWith('image/') ? (
                                                                            <img src={att.downloadUrl || att.thumbnailUrl || ''} alt={att.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} title="クリックで拡大表示" />
                                                                        ) : (
                                                                            <span style={{ fontSize: '14px' }}>📄</span>
                                                                        )}
                                                                        <div
                                                                            className="attachment-remove"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                removeReplyAttachment(thread.id, idx);
                                                                            }}
                                                                            style={{ position: 'absolute', top: 0, right: 0, background: 'rgba(0,0,0,0.5)', color: 'white', width: '18px', height: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', fontSize: '12px', zIndex: 2 }}
                                                                        >
                                                                            ×
                                                                        </div>
                                                                    </div>
                                                                ))}
                                                                {/* アップロード中のファイル (即時プレビュー) */}
                                                                {(replyPendingFiles[thread.id] || []).map((pf) => (
                                                                    <div key={`pending-${pf.id}`} className="attachment-item uploading" style={{ position: 'relative', width: '80px', height: '80px', background: 'rgba(255,255,255,0.05)', borderRadius: '4px', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--primary-light)', cursor: 'pointer' }} onClick={() => setSelectedPreviewUrl(pf.previewUrl)}>
                                                                        {pf.file.type.startsWith('image/') ? (
                                                                            <img src={pf.previewUrl} alt={pf.file.name} style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: 0.6 }} title="クリックで拡大表示" />
                                                                        ) : (
                                                                            <span style={{ fontSize: '14px', opacity: 0.6 }}>📄</span>
                                                                        )}
                                                                        <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 1 }}>
                                                                            <Spinner size={16} />
                                                                        </div>
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>
                                                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                                                        <button
                                                            className="btn-sm btn-clip-yellow"
                                                            style={{ padding: 0, width: '40px', height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
                                                            onClick={() => handleReplyAttachClick(thread.id)}
                                                            disabled={replyUploading[thread.id]}
                                                        >
                                                            {replyUploading[thread.id] ? (
                                                                <Spinner size={16} />
                                                            ) : (
                                                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                                                    {/* 塗りつぶしは線を塗るのではなく、マスクで中を本当にくり抜く（2026-11-18） */}
                                                                    <mask id={`ctm-m-clip-${thread.id}`}>
                                                                        <rect x="0" y="0" width="24" height="24" fill="#fff" />
                                                                        <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" stroke="#000" strokeWidth="1.6" fill="none" />
                                                                    </mask>
                                                                    <path className="ic-line" d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
                                                                    <path className="ic-fill" d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" fill="currentColor" stroke="none" mask={`url(#ctm-m-clip-${thread.id})`}></path>
                                                                </svg>
                                                            )}
                                                        </button>
                                                        <input
                                                            type="file"
                                                            ref={el => { fileInputRefs.current[thread.id] = el; }}
                                                            data-reply-thread={thread.id}
                                                            style={{ display: 'none' }}
                                                            multiple
                                                            onChange={(e) => handleReplyFileChange(thread.id, e)}
                                                            disabled={replyUploading[thread.id]}
                                                        />
                                                        <button
                                                            className="btn-send-blue"
                                                            title="送信"
                                                            style={{
                                                                width: '40px',
                                                                height: '40px',
                                                                padding: 0,
                                                                flexShrink: 0,
                                                                cursor: 'pointer',
                                                                borderRadius: '50%',
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                justifyContent: 'center'
                                                            }}
                                                            onClick={() => handleAddReply(thread.id)}
                                                        >
                                                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                                                <g className="ic-line">
                                                                    <line x1="22" y1="2" x2="11" y2="13"></line>
                                                                    <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
                                                                </g>
                                                                {/* 塗りつぶしは羽根を 2 枚に分けて、折り目を隙間として残す */}
                                                                <g className="ic-fill" fill="currentColor" stroke="none">
                                                                    <path d="M21.3 2.6 2.6 9.1 10.6 12.6Z"></path>
                                                                    <path d="M22.4 3.1 15 21.5 11.6 13.4Z"></path>
                                                                </g>
                                                            </svg>
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </>
                                )}
                            </div>
                        );
                    })
            )}

            {
                !sortAscending && (
                    <div style={{ padding: '20px', display: 'flex', justifyContent: 'center' }}>
                        <button
                            onClick={onLoadMore}
                            className="btn-load-more"
                        >
                            以前の投稿を読み込む (現在 {threads.length} 件表示)
                        </button>
                    </div>
                )
            }
            <div ref={bottomAnchorRef} style={{ height: '1px' }} />

            {/* Image Preview Modal */}
            {previewImageUrl && (
                <div
                    className="image-preview-overlay"
                    style={{
                        position: 'fixed',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: '100%',
                        background: 'rgba(0,0,0,0.85)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 20000,
                        cursor: 'zoom-out',
                        backdropFilter: 'blur(5px)'
                    }}
                    onClick={() => setPreviewImageUrl(null)}
                >
                    <div
                        style={{
                            position: 'relative',
                            maxWidth: '90%',
                            maxHeight: '90%',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center'
                        }}
                        onClick={(e) => e.stopPropagation()}
                    >
                         {previewImageUrl ? (
                            <img
                                src={previewImageUrl}
                                alt="Preview"
                                onError={async () => {
                                    if (previewAttId) {
                                        console.log("[Preview] Image failed, refreshing metadata...");
                                        const fresh = await getFreshAttachmentMetadata(previewAttId, undefined, previewShareUrl || undefined);
                                        if (fresh) {
                                            setPreviewImageUrl(fresh.downloadUrl || fresh.thumbnailUrl);
                                        }
                                    }
                                }}
                                style={{
                                    maxWidth: '100%',
                                    maxHeight: '100%',
                                    objectFit: 'contain',
                                    borderRadius: '12px',
                                    boxShadow: '0 20px 50px rgba(0,0,0,0.6)',
                                    border: '1px solid rgba(255,255,255,0.2)'
                                }}
                            />
                        ) : (
                            <div style={{ color: 'white', textAlign: 'center' }}>
                                <Spinner size={32} />
                                {!isAuthenticated && (
                                    <button 
                                        className="btn btn-sm btn-primary" 
                                        style={{ marginTop: '10px' }}
                                        onClick={() => login()}
                                    >
                                        Microsoft にログインして表示
                                    </button>
                                )}
                            </div>
                        )}
                        <button
                            className="image-preview-close"
                            onClick={() => setPreviewImageUrl(null)}
                            style={{
                                position: 'absolute',
                                top: '-40px',
                                right: '-40px',
                                background: 'white',
                                color: 'black',
                                border: 'none',
                                borderRadius: '50%',
                                width: '32px',
                                height: '32px',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontWeight: 'bold',
                                boxShadow: '0 2px 10px rgba(0,0,0,0.3)'
                            }}
                        >
                            ×
                        </button>
                        <div style={{ marginTop: '15px', display: 'flex', gap: '10px' }}>
                            <button
                                className="btn btn-sm btn-primary"
                                onClick={() => window.open(previewImageUrl, '_blank')}
                            >
                                元のサイズで表示
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {/* PDF Inline Preview Modal */}
            {(pdfPreview || pdfLoading) && (
                <div
                    className="pdf-preview-overlay"
                    style={{ position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', background: 'rgba(0,0,0,0.85)', zIndex: 20000, display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(5px)' }}
                    onClick={closePdfPreview}
                >
                    <div
                        style={{ position: 'relative', width: '90vw', height: 'min(90vh, calc(100vh - var(--top-clear) - 20px))', background: '#fff', borderRadius: '10px', overflow: 'hidden', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 50px rgba(0,0,0,0.6)' }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: '#2b2b2b', color: '#fff', flexShrink: 0 }}>
                            <span style={{ fontSize: '0.85rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '70%' }}>
                                {pdfPreview?.name || ''}
                            </span>
                            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                                {(pdfPreview?.blobUrl || pdfPreview?.shareUrl) && (
                                    <button
                                        className="btn btn-sm"
                                        style={{ background: 'rgba(255,255,255,0.15)', color: '#fff', border: 'none' }}
                                        onClick={() => window.open(pdfPreview.blobUrl || pdfPreview.shareUrl, '_blank')}
                                        title="新しいタブで開く"
                                    >
                                        {pdfPreview?.shareUrl ? 'SharePointで開く' : '別タブ'}
                                    </button>
                                )}
                                <button
                                    onClick={closePdfPreview}
                                    style={{ background: 'rgba(255,255,255,0.15)', color: '#fff', border: 'none', borderRadius: '50%', width: '28px', height: '28px', cursor: 'pointer', fontWeight: 'bold', fontSize: '16px' }}
                                    title="閉じる"
                                >
                                    ×
                                </button>
                            </div>
                        </div>
                        <div style={{ flex: 1, position: 'relative', background: '#525659' }}>
                            {pdfLoading && (
                                <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#fff', gap: '10px' }}>
                                    <Spinner size={32} />
                                </div>
                            )}
                            {!pdfLoading && pdfPreview?.blobUrl && (
                                <iframe
                                    src={pdfPreview.blobUrl}
                                    title={pdfPreview.name}
                                    style={{ width: '100%', height: '100%', border: 'none' }}
                                />
                            )}
                            {!pdfLoading && pdfPreview?.failed && (
                                <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#fff', gap: '14px', padding: '20px', textAlign: 'center' }}>
                                    <span style={{ fontSize: '2.5rem' }}>📕</span>
                                    <p style={{ margin: 0, fontSize: '0.9rem' }}>アプリ内で表示できませんでした<br /><span style={{ fontSize: '0.8rem', opacity: 0.7 }}>（ファイル読取の同意が未済か、権限不足の可能性）</span></p>
                                    {pdfPreview.shareUrl ? (
                                        <button
                                            className="btn btn-primary"
                                            onClick={() => { window.open(pdfPreview.shareUrl, '_blank'); }}
                                        >
                                            SharePoint で開く
                                        </button>
                                    ) : (
                                        <p style={{ margin: 0, fontSize: '0.8rem', opacity: 0.7 }}>共有リンクがありません。投稿者に再アップロードを依頼してください。</p>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Image Preview Overlay Modal */}
            {selectedPreviewUrl && (
                <div 
                    className="preview-overlay" 
                    style={{ position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', background: 'rgba(0,0,0,0.92)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}
                    onClick={() => setSelectedPreviewUrl(null)}
                >
                    <div style={{ position: 'relative', width: '75vw', height: '75vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <img 
                            src={selectedPreviewUrl} 
                            alt="Full Preview" 
                            style={{ 
                                maxWidth: '100%', 
                                maxHeight: '100%', 
                                objectFit: 'contain', 
                                borderRadius: '4px', 
                                boxShadow: '0 0 50px rgba(0,0,0,0.8)',
                                imageRendering: 'auto',
                                transform: 'translate3d(0,0,0)',
                                backfaceVisibility: 'hidden'
                            }} 
                        />
                        <button 
                            onClick={(e) => { e.stopPropagation(); setSelectedPreviewUrl(null); }}
                            style={{ position: 'absolute', top: '-10px', right: '-10px', background: 'var(--brand-primary, #00d2ff)', color: 'black', border: 'none', borderRadius: '50%', width: '36px', height: '36px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', fontSize: '20px', boxShadow: '0 2px 10px rgba(0,0,0,0.5)', zIndex: 10001 }}
                            title="閉じる"
                        >
                            ×
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};
