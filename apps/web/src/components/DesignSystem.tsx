import type { ReactNode } from "react";

type PageFrameProps = Readonly<{
  kind: "table" | "settings" | "analytics" | "workbench" | "form";
  label: string;
  children: ReactNode;
}>;

export function PageFrame({ kind, label, children }: PageFrameProps) {
  return <section className="ds-page-frame" data-frame={kind} aria-label={label}>{children}</section>;
}

type SummaryBandProps = Readonly<{
  items: readonly Readonly<{ label: string; value: ReactNode }>[];
}>;

export function SummaryBand({ items }: SummaryBandProps) {
  if (!items.length) return null;
  return <dl className="ds-summary-band">
    {items.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

export function BrandMark({ compact = false }: Readonly<{ compact?: boolean }>) {
  return <span className={compact ? "brand-mark ds-brand-compact" : "brand-mark"} aria-hidden="true">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src="/brand/socialtask-mark.svg" alt="" width={compact ? 20 : 22} height={compact ? 20 : 22} />
  </span>;
}
