import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTheme } from '../../context/ThemeContext';
import LiquidTabBar from './liquid/LiquidTabBar';
import { initScreenBottom } from './liquid/screen-bottom';
import { TAB_ICONS } from './tabIcons';

export type MobileTab = 'teams' | 'feed' | 'pending';

const TABS = [
    { id: 'teams', label: 'チーム', icon: TAB_ICONS.people },
    { id: 'feed', label: 'フィード', icon: TAB_ICONS.feed },
    { id: 'pending', label: '未完了', icon: TAB_ICONS.check },
];

// 明るい画面では、選択中の形を薄くする（色の変数は style.css の body.light-mode）
const LIGHT_TUNING = { restDark: 0.12 };

interface MobileBottomNavProps {
    activeTab: MobileTab;
    /** タブを選んだとき。選択中のタブをもう一度押したときも呼ぶ（ダッシュボードから一覧へ戻るため） */
    onTabChange: (tab: MobileTab) => void;
    unreadCount?: number;
    pendingCount?: number;
}

/**
 * スマホのボトムタブ。バーは標準の部品（liquid/・app-ui-standard）をそのまま使い、
 * 部品に無い「件数」と「選択中のタブの押し直し」だけをここで足す。
 */
export function MobileBottomNav({ activeTab, onTabChange, unreadCount = 0, pendingCount = 0 }: MobileBottomNavProps) {
    const { theme } = useTheme();

    useEffect(() => initScreenBottom(), []);

    const latest = useRef({ activeTab, onTabChange });
    useEffect(() => { latest.current = { activeTab, onTabChange }; });

    // 部品は選択中のタブを押し直しても onSelect を呼ばないので、指を離したときにここで拾う。
    // document で受けるのは、部品が選び終えた後（aria-current が付いた後）に見るため
    useEffect(() => {
        const reselect = (e: Event) => {
            const bar = (e.target as Element | null)?.closest?.('.lgt');
            if (!bar) return;
            // 指・マウスは pointerup、キーボードは click（detail が 0）で 1 回だけ拾う
            if (e.type === 'click' && (e as MouseEvent).detail !== 0) return;
            const shown = bar.querySelector<HTMLElement>('.lgt-item[aria-current="page"]')?.dataset.tabId;
            if (shown === latest.current.activeTab) latest.current.onTabChange(latest.current.activeTab);
        };
        document.addEventListener('pointerup', reselect);
        document.addEventListener('click', reselect);
        return () => {
            document.removeEventListener('pointerup', reselect);
            document.removeEventListener('click', reselect);
        };
    }, []);

    const counts: Record<MobileTab, { n: number; label: string }> = {
        teams: { n: unreadCount, label: '未読のあるチーム' },
        feed: { n: 0, label: '' },
        pending: { n: pendingCount, label: '未完了' },
    };

    return (
        <>
            <LiquidTabBar
                tabs={TABS}
                active={activeTab}
                onSelect={id => onTabChange(id as MobileTab)}
                tuning={theme === 'light' ? LIGHT_TUNING : undefined}
                ariaLabel="画面の切り替え"
            />
            {/* 件数。バーと同じ寸法の透明な板を手前に重ねる（押す・なぞるはバーへ素通しする） */}
            {createPortal(
                <div className="tab-counts" data-screen-bottom="">
                    {TABS.map(({ id }) => {
                        const { n, label } = counts[id as MobileTab];
                        return (
                            <div key={id} className="tab-counts-slot">
                                {n > 0 && (
                                    <span className={`tab-count num tab-count--${id}`} role="img" aria-label={`${label} ${n}件`}>
                                        {n > 99 ? '99+' : n}
                                    </span>
                                )}
                            </div>
                        );
                    })}
                </div>,
                document.body,
            )}
        </>
    );
}
