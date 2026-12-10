'use client';

import type { ReactNode } from 'react';
import { useCountUp } from '@/hooks/useCountUp';

export type MetricTone = 'neutral' | 'emerald' | 'indigo' | 'rose' | 'amber' | 'slate';

interface MetricCardProps {
  label: string;
  value: string | number;
  sub?: string;
  tone?: MetricTone;
  icon?: ReactNode;
  badge?: ReactNode;
}

const toneStyles: Record<
  MetricTone,
  { valueText: string; iconBg: string; iconText: string }
> = {
  neutral: {
    valueText: 'text-slate-900',
    iconBg: 'bg-slate-50',
    iconText: 'text-slate-500',
  },
  emerald: {
    valueText: 'text-emerald-700',
    iconBg: 'bg-emerald-50',
    iconText: 'text-emerald-700',
  },
  indigo: {
    valueText: 'text-indigo-600',
    iconBg: 'bg-indigo-50',
    iconText: 'text-indigo-500',
  },
  rose: {
    valueText: 'text-rose-600',
    iconBg: 'bg-rose-50',
    iconText: 'text-rose-500',
  },
  amber: {
    valueText: 'text-amber-700',
    iconBg: 'bg-amber-50',
    iconText: 'text-amber-700',
  },
  slate: {
    valueText: 'text-slate-600',
    iconBg: 'bg-slate-50',
    iconText: 'text-slate-500',
  },
};

function AnimatedNumber({ target }: { target: number }) {
  const animated = useCountUp(target, 600);
  return <>{animated}</>;
}

export function MetricCard({ label, value, sub, tone = 'neutral', icon, badge }: MetricCardProps) {
  const styles = toneStyles[tone];
  const isNumeric = typeof value === 'number';

  return (
    <div className="relative rounded-xl border border-slate-200 bg-white p-4">
      {icon && (
        <div
          className={`absolute right-4 top-4 flex h-6 w-6 items-center justify-center rounded-md ${styles.iconBg} ${styles.iconText}`}
        >
          {icon}
        </div>
      )}
      <p className="pr-8 text-xs font-medium text-slate-600">{label}</p>
      <div className={`mt-2 flex items-center gap-2 text-2xl font-semibold tracking-tight ${styles.valueText}`}>
        <span>{isNumeric ? <AnimatedNumber target={value as number} /> : value}</span>
        {badge}
      </div>
      {sub && <p className="mt-1 text-xs text-slate-500">{sub}</p>}
    </div>
  );
}
