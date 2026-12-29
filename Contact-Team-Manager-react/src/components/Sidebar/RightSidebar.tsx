import React from 'react';
import { useProfiles, useTags, useTeams, THREAD_COLS } from '../../hooks/useSupabase';
import { useAuth } from '../../hooks/useAuth';
import { supabase } from '../../lib/supabase';
import { selectAll } from '../../lib/fetchAll';
import { highlightMentions, hasMention } from '../../utils/mentions';
import { formatDate, getPlainTextForSidebar } from '../../utils/text';
import { COLLAPSE_MAX_HEIGHT, shouldCollapse } from '../../utils/collapse';
import { useMentions } from '../../hooks/useMentions';
import { MentionList } from '../common/MentionList';
import { Spinner } from '../common/Spinner';

interface RightSidebarProps {
    currentTeamId: number | string | null;
    threadsData: {
        threads: any[];
        loading: boolean;
        error: Error | null;
        refetch: (silent?: boolean) => void;
        mutateThread: (threadId: string, patch: Record<string, any> | ((t: any) => any)) => void;
    };
    onThreadClick?: (threadId: string) => void;
    /** 未完了（連絡待ちを除く）の件数が変わったとき。スマホのタブの件数に使う */
    onPendingCountChange?: (count: number) => void;
}

export const RightSidebar: React.FC<RightSidebarProps> = ({ currentTeamId, threadsData, onThreadClick, onPendingCountChange }) => {
    // We use main threadsData only for mentions and general structure, but for "Not Finished", 
    // we must fetch ALL pending tasks independently of the main feed's limit/filter.
    const { threads: mainThreads, loading: mainLoading, refetch: mainRefetch, mutateThread } = threadsData;

    // Independent state for pending items
    const [pendingThreads, setPendingThreads] = React.useState<any[]>([]);
    const [pendingLoading, setPendingLoading] = React.useState(true);

    const { profiles } = useProfiles();
    const { tags } = useTags();
    const { teams } = useTeams();
    const { user, profile: currentProfile } = useAuth();
    const [expandedThreads, setExpandedThreads] = React.useState<Set<string>>(new Set());
    const [needsExpandMap, setNeedsExpandMap] = React.useState<{ [key: string]: boolean }>({});
    const measureRefs = React.useRef<{ [key: string]: HTMLDivElement | null }>({});

    const toggleExpand = (e: React.MouseEvent, id: string) => {
        e.stopPropagation();
        setExpandedThreads(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    // Measure heights for task cards (200px + はみ出しの余裕分を超えたら折り返す)
    React.useLayoutEffect(() => {
        const observer = new ResizeObserver((entries) => {
            setNeedsExpandMap(prev => {
                const next = { ...prev };
                let changed = false;
                for (const entry of entries) {
                    const el = entry.target as HTMLElement;
                    const id = el.getAttribute('data-measure-id');
                    if (id) {
                        const needs = shouldCollapse(el.scrollHeight, COLLAPSE_MAX_HEIGHT.thread);
                        if (next[id] !== needs) {
                            next[id] = needs;
                            changed = true;
                        }
                    }
                }
                return changed ? next : prev;
            });
        });

        Object.values(measureRefs.current).forEach(el => {
            if (el) observer.observe(el);
        });

        return () => observer.disconnect();
    }, [pendingThreads, mainThreads]); // Re-observe when lists change

    const quickReplyRefs = React.useRef<{ [key: string]: HTMLDivElement | null }>({});

    // 件数は ref で見る。state を依存に入れると、取得 → 件数変化 → コールバック再生成
    // → effect 再実行 → もう1回取得、と1回の切替で2回引くことになる。
    const pendingCountRef = React.useRef(0);
    React.useEffect(() => { pendingCountRef.current = pendingThreads.length; }, [pendingThreads.length]);

    // Fetch all pending threads separately
    const fetchPendingThreads = React.useCallback(async (silent = false) => {
        if (!user) return;

        // Only show loading if we really have nothing to show
        if (!silent && pendingCountRef.current === 0) setPendingLoading(true);

        try {
            // 未完了はフィードの表示件数に関係なく全件読む。
            // 以前の .limit(2000) は Supabase の上限で黙って 1000 行に切れていたので、1000 行ずつ最後まで読む。
            // チャネル選択中はそのチャネルだけ、未選択は管理者のみ全チーム。
            if (!currentTeamId && currentProfile?.role !== 'Admin') {
                // 所属チームがない（currentTeamIdがnull）かつ管理者でない場合
                // 全チームの未完了タスクを取得してしまうのを防ぐ
                setPendingThreads([]);
                setPendingLoading(false);
                return;
            }

            const data = await selectAll((from, to) => {
                // 返信は本数とメンション判定にしか使わない。本文以外（添付・投稿者など）は取らない
                let query = supabase
                    .from('threads')
                    .select(`${THREAD_COLS},replies:replies(id,thread_id,content,created_at)`)
                    .eq('status', 'pending');
                if (currentTeamId) query = query.eq('team_id', currentTeamId);
                return query
                    .order('created_at', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to);
            });
            setPendingThreads(data);
        } catch (e) {
            console.error("Error fetching pending threads for sidebar:", e);
        } finally {
            setPendingLoading(false);
        }
    }, [currentTeamId, user, currentProfile]);

    // Initial fetch and on team change
    React.useEffect(() => {
        fetchPendingThreads();
    }, [fetchPendingThreads]);

    // メインフィードが「中身として」変わったときだけ引き直す。
    // threads は fetch のたびに新しい配列になるので、配列の参照を依存にすると
    // 同じ内容が返ってきただけでも未完了リストを引き直してしまう（60秒 polling や
    // realtime のたびに 2000件クエリが走っていた）。
    const mainSig = React.useMemo(
        () => (mainThreads || [])
            .map((t: any) => `${t.id}:${t.status}:${t.waiting_contact ? 1 : 0}:${(t.replies || []).length}`)
            .join(','),
        [mainThreads]
    );
    React.useEffect(() => {
        fetchPendingThreads(true);
    }, [mainSig]);   // eslint-disable-line react-hooks/exhaustive-deps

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
    } = useMentions({ profiles, tags, currentTeamId, teams });

    // loading時も構造を維持してアンマウントを防ぐ
    const showLoading = mainLoading && pendingLoading && pendingThreads.length === 0;

    const mentionOptions = {
        allProfiles: profiles,
        allTags: tags,
        currentProfile: currentProfile,
        currentUserEmail: user?.email || null
    };

    const handleToggleStatus = async (threadId: string) => {
        if (!user) return;
        // Find in pendingThreads or mainThreads
        const thread = pendingThreads.find(t => t.id === threadId) || mainThreads.find(t => t.id === threadId);
        if (!thread) return;

        const newStatus = thread.status === 'completed' ? 'pending' : 'completed';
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

        // 楽観更新: サイドバーとメインフィード両方を即書き換える（失敗時は戻す）。
        // サイドバーは未完了のみのリストなので、完了にしたものは行ごと消す
        const prevPending = pendingThreads;
        setPendingThreads(prev => newStatus === 'completed'
            ? prev.filter(t => String(t.id) !== String(threadId))
            : prev.map(t => String(t.id) === String(threadId) ? { ...t, ...payload } : t)
        );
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
            mainRefetch(true);
            fetchPendingThreads(true);
        } catch (e: any) {
            setPendingThreads(prevPending);
            mutateThread(threadId, {
                status: thread.status,
                completed_auto: thread.completed_auto,
                completed_by: thread.completed_by,
                completed_at: thread.completed_at,
                waiting_contact: thread.waiting_contact,
                waiting_by: thread.waiting_by,
                waiting_at: thread.waiting_at,
            });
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
        // 楽観更新: 未完了⇔連絡待ちの枠移動を即反映（失敗時は戻す）
        const prevPending = pendingThreads;
        const before = pendingThreads.find(t => String(t.id) === String(threadId))
            || mainThreads.find(t => String(t.id) === String(threadId));
        setPendingThreads(prev => prev.map(t =>
            String(t.id) === String(threadId) ? { ...t, ...payload } : t
        ));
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
            mainRefetch(true);
            fetchPendingThreads(true);
        } catch (e: any) {
            setPendingThreads(prevPending);
            mutateThread(threadId, {
                waiting_contact: current,
                waiting_by: before?.waiting_by ?? null,
                waiting_at: before?.waiting_at ?? null,
            });
            alert('連絡待ちの更新に失敗しました: ' + e.message);
        }
    };

    const handleQuickReply = async (threadId: string) => {
        const inputEl = quickReplyRefs.current[threadId];
        if (!inputEl) return;
        const content = inputEl.innerHTML;
        const plainText = inputEl.innerText.trim();

        if (!plainText) return;
        if (!user) return;

        const authorName = currentProfile?.display_name || user.email || 'Unknown';

        // 楽観更新: 入力欄は即クリアし、返信を仮表示する（失敗時は復元）
        // id は送信前に決める（仮 id のままだと一覧側で編集・削除されて 400 になる。ThreadList と同じ）
        const tempId = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        inputEl.innerHTML = '';
        const optimisticReply = {
            id: tempId,
            thread_id: threadId,
            content: content,
            author: authorName,
            user_id: user.id,
            created_at: nowIso,
            _sending: true,
        };
        mutateThread(threadId, (t: any) => ({
            ...t,
            replies: [...(t.replies || []), optimisticReply],
        }));
        setPendingThreads(prev => prev.map(t =>
            String(t.id) === String(threadId)
                ? { ...t, replies: [...(t.replies || []), optimisticReply] }
                : t
        ));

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
                    user_id: user.id
                }]),
                timeout
            ]) as any;
            if (error) throw error;
            mutateThread(threadId, (t: any) => ({
                ...t,
                replies: (t.replies || []).map((r: any) =>
                    r.id === tempId ? { ...r, _sending: false } : r),
            }));
            mainRefetch(true); // Update main feed
        } catch (e: any) {
            mutateThread(threadId, (t: any) => ({
                ...t,
                replies: (t.replies || []).filter((r: any) => r.id !== tempId),
            }));
            setPendingThreads(prev => prev.map(t =>
                String(t.id) === String(threadId)
                    ? { ...t, replies: (t.replies || []).filter((r: any) => r.id !== tempId) }
                    : t
            ));
            inputEl.innerHTML = content;
            alert('返信に失敗しました: ' + e.message);
        }
    };

    // Mentions still come from main threads as they are context-dependent?
    // Or should we fetch mentions separately too? 
    // User only complained about "Not Finished".
    // Mentions usually are relevant to "Unread" which is complex.
    // Let's stick to using mainThreads for Mentions for now, 
    // as fetching ALL mentions might be heavy.
    // But filters in main feed might hide mentions... 
    // For now, keep mentions as is.

    const mentionedThreads = mainThreads
        .filter(t => {
            if (t.status === 'completed') return false;
            return hasMention(t.content, currentProfile, user?.email || null) ||
                (t.replies || []).some((r: any) => hasMention(r.content, currentProfile, user?.email || null));
        })
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    // .slice(0, 10); // Limit removed

    const notFinishedThreads = pendingThreads.filter(t => !t.waiting_contact);
    const waitingThreads = pendingThreads.filter(t => t.waiting_contact);

    const notFinishedCount = notFinishedThreads.length;
    React.useEffect(() => {
        onPendingCountChange?.(notFinishedCount);
    }, [notFinishedCount, onPendingCountChange]);

    const scrollToThread = (threadId: string) => {
        if (onThreadClick) {
            onThreadClick(threadId);
        } else {
            // Fallback (though normally onThreadClick should be provided)
            const target = document.getElementById(`thread-${threadId}`);
            if (target) {
                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                target.classList.add('highlight-thread');
                setTimeout(() => target.classList.remove('highlight-thread'), 2000);
            }
        }
    };
    const renderTaskCard = (t: any) => (
        <div key={t.id} className={`task-card mini-job-card ${t.waiting_contact ? 'is-waiting' : ''}`} style={{ cursor: 'pointer', position: 'relative' }} onClick={() => scrollToThread(t.id)}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div className="sidebar-title" style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', color: '#a0d4ff' }}>
                    {t.title}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginLeft: '10px', flexShrink: 0 }}>
                    <button
                        className={`btn btn-sm btn-status btn-waiting ${t.waiting_contact ? 'active' : ''}`}
                        onClick={(e) => { e.stopPropagation(); handleToggleWaiting(t.id, !!t.waiting_contact); }}
                        title={t.waiting_contact ? '連絡待ちを解除' : '連絡待ちにする'}
                        style={{ width: '28px', height: '28px', padding: 0, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%', border: '1px solid rgba(255, 255, 255, 0.4)' }}
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>
                        </svg>
                    </button>
                    <button
                        className="btn btn-sm btn-status"
                        onClick={(e) => { e.stopPropagation(); handleToggleStatus(t.id); }}
                        title="完了にする"
                        style={{ width: '28px', height: '28px', padding: 0, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%', border: '1px solid rgba(255, 255, 255, 0.4)' }}
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
                    </button>
                </div>
            </div>
            <div className={`thread-expandable-wrapper ${expandedThreads.has(t.id) ? 'expanded' : (needsExpandMap[t.id] ? 'collapsed' : 'none')}`}>
                <div
                    ref={(el) => { if (el) measureRefs.current[t.id] = el; }}
                    data-measure-id={t.id}
                    className="task-content"
                    dangerouslySetInnerHTML={{ __html: highlightMentions(getPlainTextForSidebar(t.content), mentionOptions) }}
                />
            </div>
            {needsExpandMap[t.id] && (
                <div style={{ padding: '0 10px 10px' }}>
                    <button
                        className="expand-btn"
                        onClick={(e) => toggleExpand(e, t.id)}
                        style={{ margin: 0, fontSize: '0.65rem', padding: '2px 8px' }}
                    >
                        詳細を表示
                    </button>
                </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', rowGap: '2px', marginTop: '4px', fontSize: '0.65rem', color: 'var(--text-muted)' }}>
                <span style={{ overflowWrap: 'anywhere' }}>by {t.author}</span>
                <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', whiteSpace: 'nowrap' }}>
                    {(() => {
                        const today = new Date();
                        today.setHours(0, 0, 0, 0);
                        const created = new Date(t.created_at);
                        created.setHours(0, 0, 0, 0);
                        // 日数差を計算。当日なら0。
                        const diffDays = Math.floor((today.getTime() - created.getTime()) / (1000 * 60 * 60 * 24));

                        // 当日=Day 1、翌日=Day 2...
                        const dayCount = diffDays + 1;

                        let color = 'var(--success)'; // Day 1~2: 緑
                        let blinkClass = '';
                        let icon = (
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                                <polyline points="22 4 12 14.01 9 11.01" />
                            </svg>
                        ); // Default / Day 1~2 (Activity/Progress - Checkbox style)

                        if (dayCount >= 7) {
                            color = 'var(--danger)'; // Day 7~: 赤点滅
                            blinkClass = 'blink-alert';
                            icon = (
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                                    <line x1="12" y1="9" x2="12" y2="13" />
                                    <line x1="12" y1="17" x2="12.01" y2="17" />
                                </svg>
                            );
                        }
                        else if (dayCount >= 5) {
                            color = 'var(--orange, #F59E0B)'; // Day 5~6: オレンジ
                            icon = (
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                                    <line x1="16" y1="2" x2="16" y2="6" />
                                    <line x1="8" y1="2" x2="8" y2="6" />
                                    <line x1="3" y1="10" x2="21" y2="10" />
                                </svg>
                            );
                        }
                        else if (dayCount >= 3) {
                            color = 'var(--warning, #EAB308)'; // Day 3~4: 黄色 (Fallback to explicit color just in case)
                            icon = (
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <circle cx="12" cy="12" r="10" />
                                    <polyline points="12 6 12 12 16 14" />
                                </svg>
                            );
                        }

                        return (
                            <span className={`liquid-badge ${blinkClass}`} style={{ backgroundColor: color, color: '#fff' }}>
                                <span>{icon}</span> Day {dayCount}
                            </span>
                        );
                    })()}
                    <span className="num">{formatDate(t.created_at)}</span>
                </span>
            </div>

            {/* Quick Reply - Hidden by default, shown on hover/focus */}
            <div className="quick-reply-form hover-reveal" onClick={(e) => e.stopPropagation()}>
                <div style={{ position: 'relative', flex: 1 }}>
                    <div
                        ref={(el) => { if (el) quickReplyRefs.current[t.id] = el; }}
                        contentEditable
                        className="quick-reply-input rich-editor"
                        style={{ minHeight: '32px', maxHeight: '80px', overflowY: 'auto', marginBottom: 0 }}
                        onInput={(e) => handleInput(e, t.id)}
                        onKeyDown={(e) => {
                            if (isOpen && targetThreadId === t.id) {
                                handleKeyDown(e, t.id, e.currentTarget);
                                if (['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(e.key)) {
                                    return;
                                }
                            }
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                handleQuickReply(t.id);
                            }
                        }}
                    />
                    {isOpen && targetThreadId === t.id && (
                        <MentionList
                            candidates={candidates}
                            activeIndex={activeIndex}
                            onSelect={(c) => {
                                const el = quickReplyRefs.current[t.id];
                                if (el) insertMention(c, el);
                            }}
                            style={{
                                top: mentionCoords.top + (mentionPosition === 'top' ? -5 : 5),
                                left: mentionCoords.left,
                                position: 'fixed',
                                transform: mentionPosition === 'top' ? 'translateY(-100%)' : 'none',
                                zIndex: 2000
                            }}
                        />
                    )}
                </div>
                <button
                    className="btn-send-blue"
                    onClick={() => handleQuickReply(t.id)}
                    title="送信"
                    style={{ width: '38px', padding: 0, flexShrink: 0 }}
                >
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="22" y1="2" x2="11" y2="13"></line>
                        <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
                    </svg>
                </button>
            </div>
        </div>
    );

    return (
        <aside className="side-panel glass-panel">
            {showLoading ? (
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh' }}>
                    <Spinner size={24} />
                </div>
            ) : (
                <div style={{ paddingBottom: '20px' }}>
                    <div className="side-panel-section" style={{ paddingTop: '10px' }}>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', marginBottom: '15px' }}>
                            <h3 className="side-panel-title" style={{ margin: 0, textAlign: 'left' }}>
                                Not Finished{notFinishedThreads.length > 0 ? ` (${notFinishedThreads.length})` : ''}
                            </h3>
                        </div>
                    <div id="pending-sidebar-list">
                        {notFinishedThreads.length === 0 ? (
                            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '10px' }}>未完了のタスクはありません</div>
                        ) : (
                            notFinishedThreads.map(renderTaskCard)
                        )}
                    </div>
                </div>

                <div className="side-panel-section">
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', marginBottom: '15px' }}>
                        <h3 className="side-panel-title" style={{ margin: 0, textAlign: 'left' }}>
                            Waiting for contact{waitingThreads.length > 0 ? ` (${waitingThreads.length})` : ''}
                        </h3>
                    </div>
                    <div id="waiting-sidebar-list">
                        {waitingThreads.length === 0 ? (
                            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '10px' }}>連絡待ちのタスクはありません</div>
                        ) : (
                            waitingThreads.map(renderTaskCard)
                        )}
                    </div>
                </div>

                <div className="side-panel-section" style={{ minHeight: '200px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', marginBottom: '15px' }}>
                        <h3 className="side-panel-title" style={{ margin: 0, textAlign: 'left' }}>Mentions</h3>
                    </div>
                    <div id="assigned-sidebar-list">
                        {mentionedThreads.length === 0 ? (
                            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '10px' }}>メンションされた投稿はありません</div>
                        ) : (
                            mentionedThreads.map(t => (
                                <div key={t.id} className="task-card" style={{ cursor: 'pointer' }} onClick={() => scrollToThread(t.id)}>
                                    <div className="sidebar-title">{t.title}</div>
                                    <div
                                        className="task-content"
                                        dangerouslySetInnerHTML={{ __html: highlightMentions(getPlainTextForSidebar(t.content), mentionOptions) }}
                                    />
                                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center', columnGap: '6px', marginTop: '4px', fontSize: '0.65rem', color: 'var(--text-muted)' }}>
                                        <span style={{ overflowWrap: 'anywhere' }}>by {t.author}</span>
                                        <span className="num" style={{ whiteSpace: 'nowrap' }}>{formatDate(t.created_at)}</span>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>
                </div>
            )}
        </aside>
    );
};
