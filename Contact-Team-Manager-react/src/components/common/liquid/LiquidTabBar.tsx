// LiquidTabBar.tsx — liquid-tabbar を React で使うための包み
//
//   <LiquidTabBar tabs={TABS} active={tab} onSelect={setTab} />
//
//   - バーは document.body の直下に作る。transform や filter の付いた親の中に入ると、
//     position: fixed が画面ではなく親を基準にしてしまうため
//   - TABS はコンポーネントの外に置く（中で毎回作っても動くが、中身が変わると作り直しになる）
import { useEffect, useRef } from 'react';
import { LiquidTabBar as Bar, type TabDef, type Tuning } from './liquid-tabbar';
import './liquid-tabbar.css';

interface Props {
  tabs: TabDef[];
  active: string;
  onSelect: (id: string) => void;
  tuning?: Partial<Tuning>;
  ariaLabel?: string;
}

export default function LiquidTabBar({ tabs, active, onSelect, tuning, ariaLabel }: Props) {
  const bar = useRef<Bar | null>(null);
  const latest = useRef({ active, onSelect });
  useEffect(() => { latest.current = { active, onSelect }; });

  const key = JSON.stringify([tabs, tuning, ariaLabel]);
  useEffect(() => {
    const b = new Bar(document.body, {
      tabs, tuning, ariaLabel,
      active: latest.current.active,
      onSelect: id => latest.current.onSelect(id),
    });
    bar.current = b;
    return () => { b.destroy(); bar.current = null; };
    // 中身が同じなら作り直さない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => { bar.current?.setActive(active); }, [active]);

  return null;
}
