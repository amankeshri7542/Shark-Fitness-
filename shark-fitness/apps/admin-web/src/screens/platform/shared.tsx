import type { ReactNode } from 'react';

/** One labelled block of the customer dialog: a heading strip and its content. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-b border-line">
      <h3 className="border-b border-line bg-hull px-4 py-2 font-utility text-[10px] font-semibold uppercase tracking-[0.18em] text-foam-45">
        {title}
      </h3>
      <div className="flex flex-col gap-3 px-4 py-3">{children}</div>
    </section>
  );
}

/** A refusal or failure from the server, in its own words. */
export function Alert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="border border-chum bg-wash-chum px-3 py-2 text-[12px] leading-relaxed text-foam-80">
      {children}
    </p>
  );
}
