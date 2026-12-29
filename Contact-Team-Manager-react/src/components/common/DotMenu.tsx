import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { topClear } from '../../utils/topClear';

interface DotMenuProps {
    open: boolean;
    onTriggerClick: (e: React.MouseEvent) => void;
    onClose: () => void;
    children: React.ReactNode;
    containerStyle?: React.CSSProperties;
}

const MENU_WIDTH = 180;

export const DotMenu: React.FC<DotMenuProps> = ({
    open,
    onTriggerClick,
    onClose,
    children,
    containerStyle,
}) => {
    const triggerRef = useRef<HTMLDivElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

    const calcPosition = useCallback(() => {
        const trig = triggerRef.current;
        if (!trig) return;
        const rect = trig.getBoundingClientRect();
        const menuH = menuRef.current?.offsetHeight || 200;
        const spaceBelow = window.innerHeight - rect.bottom;
        const openUp = spaceBelow < menuH + 12 && rect.top > menuH + 12 + topClear();
        const top = openUp ? rect.top - menuH - 4 : rect.bottom + 4;
        const left = Math.max(8, Math.min(window.innerWidth - MENU_WIDTH - 8, rect.right - MENU_WIDTH));
        // Bail if nothing actually changed — every scroll event in the page
        // (incl. capture-phase descendant scrolls fired during hover-induced
        // layout changes) calls calcPosition. Without this guard, each call
        // creates a new {top,left} object reference, React schedules a
        // re-render, and the screen flickers heavily near the menu boundary.
        setPos(prev => (prev && prev.top === top && prev.left === left) ? prev : { top, left });
    }, []);

    useLayoutEffect(() => {
        if (open) {
            calcPosition();
        } else {
            setPos(null);
        }
    }, [open, calcPosition]);

    // Outside-click & ESC close, owned by DotMenu so it works regardless of
    // any other document-level click handlers in the app.
    //
    // Why we need a real ref check (not target.closest('.dot-menu')):
    // - The menu is rendered via React Portal into document.body. React 18
    //   delegates events on the createRoot container (#root), so native clicks
    //   inside the portal don't go through React's bubble path back to the
    //   trigger's React parents — they hit document directly. Any document-
    //   level click listener registered elsewhere in the tree therefore fires
    //   on every menu click, including the one that opened the menu (the
    //   click event finishes bubbling AFTER React's onClick has set state).
    // - We attach a SHORT-LIVED listener only while open, and only consider
    //   it an "outside" click if the target is not contained in trigger or
    //   menu DOM nodes. This is independent of any selector / class names so
    //   it can't be defeated by stale CSS or markup changes.
    useEffect(() => {
        if (!open) return;

        let armed = false;
        const armId = window.setTimeout(() => { armed = true; }, 0);

        const onPointerDown = (e: PointerEvent | MouseEvent) => {
            if (!armed) return;
            const target = e.target as Node | null;
            if (!target) return;
            if (triggerRef.current?.contains(target)) return;
            if (menuRef.current?.contains(target)) return;
            onClose();
        };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        const onResize = () => calcPosition();
        const onScroll = () => calcPosition();

        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKey);
        window.addEventListener('resize', onResize);
        window.addEventListener('scroll', onScroll, true);
        return () => {
            window.clearTimeout(armId);
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('keydown', onKey);
            window.removeEventListener('resize', onResize);
            window.removeEventListener('scroll', onScroll, true);
        };
    }, [open, calcPosition, onClose]);

    return (
        <div className="dot-menu-container" ref={triggerRef} style={containerStyle}>
            <div className="dot-menu-trigger" onClick={onTriggerClick}>⋮</div>
            {open && pos && createPortal(
                <div
                    ref={menuRef}
                    className="dot-menu dot-menu-open"
                    style={{ position: 'fixed', top: pos.top, left: pos.left, right: 'auto', width: MENU_WIDTH }}
                    onClick={(e) => e.stopPropagation()}
                >
                    {children}
                </div>,
                document.body
            )}
        </div>
    );
};
