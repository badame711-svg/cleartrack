'use client';
// Phase 5C §0: shared primitives promoted from the 5A/5B treatments.
// 5C pages REUSE these — never re-implement the patterns locally.
import React from 'react';

/**
 * PageHeader — 19px Syne (font-heading) title with inline 12px muted subtitle,
 * actions right-aligned. Total height ≤56px.
 */
export function PageHeader({ title, subtitle, actions, afterTitle }: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  /** Optional control rendered directly after the title, before the subtitle (Phase 79 §1.1). */
  afterTitle?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 mb-6 min-h-[40px] max-h-[56px]">
      <div className="flex items-baseline gap-2.5 min-w-0 flex-wrap sm:flex-nowrap">
        <h1 className="font-heading text-[19px] font-bold tracking-tight text-[#1E2A45] leading-tight truncate">{title}</h1>
        {afterTitle && <div className="flex-shrink-0 self-center">{afterTitle}</div>}
        {subtitle && (
          <p className="text-xs text-gray-400 leading-tight truncate hidden sm:block">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 flex-shrink-0">{actions}</div>}
    </div>
  );
}

/** Card — the 5A/5B surface: white, hairline border, 12px radius. */
export function Card({ children, className = '', style }: {
  children: React.ReactNode; className?: string; style?: React.CSSProperties;
}) {
  return (
    <div className={`bg-white border border-gray-200/70 rounded-xl ${className}`} style={style}>
      {children}
    </div>
  );
}

/** FilterChip — 26px-tall pill; active = solid navy (5B own-bubble navy). */
export function FilterChip({ active, onClick, children, title }: {
  active: boolean; onClick: () => void; children: React.ReactNode; title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`inline-flex items-center gap-1 h-[26px] px-3 rounded-full text-xs font-medium border transition-colors whitespace-nowrap ${
        active
          ? 'bg-[#1E2A45] text-white border-[#1E2A45]'
          : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300 hover:bg-gray-50'
      }`}
    >
      {children}
    </button>
  );
}

/** GhostButton — quiet secondary action (5A rail actions). */
export function GhostButton({ onClick, disabled, children, title, className = '' }: {
  onClick?: (e: React.MouseEvent) => void; disabled?: boolean;
  children: React.ReactNode; title?: string; className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`inline-flex items-center gap-1.5 px-2.5 h-[28px] rounded-lg text-xs font-medium text-gray-600 bg-gray-100 hover:bg-gray-200 transition-colors disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}

/** PrimaryButton — 32px navy primary (5C header actions). */
export function PrimaryButton({ onClick, disabled, children, className = '', ...rest }: {
  onClick?: (e: React.MouseEvent) => void; disabled?: boolean;
  children: React.ReactNode; className?: string;
} & Pick<React.ButtonHTMLAttributes<HTMLButtonElement>, 'aria-haspopup' | 'aria-expanded' | 'aria-controls'>) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      {...rest}
      className={`inline-flex items-center gap-1.5 h-8 px-3.5 bg-[#1E2A45] text-white rounded-lg text-[13px] font-medium hover:bg-[#2a3a5a] transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
    >
      {children}
    </button>
  );
}

/** LabelOverValue — the 5A field pattern: 10.5px uppercase label over value. */
export function LabelOverValue({ label, children, className = '' }: {
  label: string; children: React.ReactNode; className?: string;
}) {
  return (
    <div className={className}>
      <p className="text-[10.5px] uppercase tracking-wider text-gray-400 font-medium mb-0.5 leading-tight">{label}</p>
      {children}
    </div>
  );
}
