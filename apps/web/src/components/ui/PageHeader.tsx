import type { ReactNode } from 'react';

interface PageHeaderProps {
  title: ReactNode;
  /** One line under the title: what this page is for. */
  description?: ReactNode;
  /** Inline next to the title: status pills, counts. */
  meta?: ReactNode;
  /** Right-aligned page actions. */
  actions?: ReactNode;
  /** Extra rows under the title (filters, tabs). */
  children?: ReactNode;
}

/** The one header every app page uses: white bar, hairline rule, title left, actions right. */
export function PageHeader({ title, description, meta, actions, children }: PageHeaderProps) {
  return (
    <header className="flex-shrink-0 border-b border-slate-200 bg-white px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 [text-wrap:balance]">{title}</h1>
            {meta}
          </div>
          {description && <p className="mt-1 max-w-3xl text-sm text-slate-500">{description}</p>}
        </div>
        {actions && <div className="flex flex-shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

/** Centered message for whole-page loading, empty and error states. */
export function PageMessage({
  title,
  children,
  tone = 'muted',
}: {
  title?: ReactNode;
  children?: ReactNode;
  tone?: 'muted' | 'error';
}) {
  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center"
    >
      {title && (
        <p className={`text-base font-semibold ${tone === 'error' ? 'text-red-700' : 'text-slate-900'}`}>{title}</p>
      )}
      {children && (
        <p className={`max-w-sm text-sm ${title ? 'mt-1 text-slate-500' : tone === 'error' ? 'text-red-700' : 'text-slate-500'}`}>
          {children}
        </p>
      )}
    </div>
  );
}
