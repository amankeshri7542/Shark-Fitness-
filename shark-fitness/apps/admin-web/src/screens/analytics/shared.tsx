import type { ReactNode } from 'react';
import type { AnalyticsChildRef, AnalyticsMeta } from '@shark/contracts/analytics';
import { addMonths, lastDayOfMonth, monthOfDay, shiftDay } from '@shark/domain';
import { formatBasisPoints, formatMoney, formatNumber } from '@shark/domain/format';
import type { T } from '../../lib/i18n';
import { Label, Table, TableScroll, TD, TH, THead, TR } from '../../ui/console';

/* ============================================================================
   Pieces every analytics view shares: how a figure is written, the strip of
   headline figures, and the table of the level below with its drill links.

   A figure the caller may not see arrives as null and is written "Hidden",
   never 0; a rate with nothing to divide by is a dash.
   ========================================================================= */

export interface Scope {
  regionId?: string;
  branchId?: string;
}

export type Drill = (next: Scope) => void;

export const money = (t: T, minor: number | null, currency: string): string => (minor === null ? t('analytics.withheld') : formatMoney(minor, currency));
export const count = (value: number): string => formatNumber(value);
export const rate = (t: T, bp: number | null): string => (bp === null ? t('analytics.none') : formatBasisPoints(bp));

/** The query string for a period and a scope. */
export function scopeQuery(from: string, to: string, scope: Scope): string {
  const params = new URLSearchParams({ from, to });
  if (scope.regionId) params.set('regionId', scope.regionId);
  if (scope.branchId) params.set('branchId', scope.branchId);
  return params.toString();
}

/** The period presets, each ending today in the console's time zone. */
export function presetRange(preset: 'month' | 'lastMonth' | 'quarter' | 'year', today: string): { from: string; to: string } {
  const month = monthOfDay(today);
  switch (preset) {
    case 'month':
      return { from: `${month}-01`, to: today };
    case 'lastMonth': {
      const last = addMonths(month, -1);
      return { from: `${last}-01`, to: lastDayOfMonth(last) };
    }
    case 'quarter':
      return { from: shiftDay(today, -89), to: today };
    case 'year':
      return { from: `${addMonths(month, -11)}-01`, to: today };
  }
}

/** What a child row opens: a region opens the region, a branch opens the branch. */
export const childScope = (child: AnalyticsChildRef): Scope =>
  child.level === 'region' ? { regionId: child.regionId ?? undefined } : { branchId: child.branchId ?? undefined };

export function Figures({ items }: { items: Array<{ label: string; value: string; hint?: string }> }) {
  return (
    <dl className="grid grid-cols-2 gap-px bg-line sm:grid-cols-4 xl:grid-cols-6">
      {items.map((item) => (
        <div key={item.label} className="bg-panel p-3">
          <dt className="text-[11px] text-foam-50">{item.label}</dt>
          <dd className="text-[18px] tabular-nums">{item.value}</dd>
          {item.hint ? <dd className="text-[11px] text-foam-45">{item.hint}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

/** Notes under a view: partial scope, withheld money, time zones, other currencies. */
export function MetaNotes({ t, meta, definition }: { t: T; meta: AnalyticsMeta; definition?: string }) {
  const notes = [
    definition,
    meta.scope.partial ? t('analytics.partial') : null,
    meta.restricted.length ? t('analytics.withheldHint') : null,
    meta.otherCurrencyInvoices ? t('analytics.otherCurrency', { count: meta.otherCurrencyInvoices }) : null,
    meta.timeZones.length > 1 ? t('analytics.timeZones', { zones: meta.timeZones.join(', ') }) : null,
  ].filter((note): note is string => Boolean(note));
  if (!notes.length) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-[11px] text-foam-45">
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}

/**
 * The level below as a table: one row per region or branch, its name a
 * button that drills into it. A child the caller only partly sees says so.
 */
export function ChildTable<C extends AnalyticsChildRef>({
  t,
  title,
  rows,
  columns,
  onDrill,
}: {
  t: T;
  title: string;
  rows: C[];
  columns: Array<{ label: string; cell: (row: C) => string }>;
  onDrill: Drill;
}) {
  if (!rows.length) return null;
  return (
    <section aria-label={title}>
      <Label>{title}</Label>
      <TableScroll>
        <Table label={title}>
          <THead>
            <TH>{t('analytics.name')}</TH>
            {columns.map((column) => (
              <TH key={column.label} numeric>
                {column.label}
              </TH>
            ))}
          </THead>
          <tbody>
            {rows.map((row) => (
              <TR key={`${row.level}:${row.regionId ?? ''}:${row.branchId ?? ''}`}>
                <TD>
                  <button
                    type="button"
                    className="min-h-6 cursor-pointer text-left text-sonar underline-offset-2 hover:underline"
                    aria-label={t('analytics.drill', { name: row.name })}
                    onClick={() => onDrill(childScope(row))}
                  >
                    {row.name}
                  </button>
                  <span className="ml-2 font-utility text-[10px] uppercase tracking-[0.12em] text-foam-45">
                    {row.level === 'region' ? t('analytics.level.region') : t('analytics.level.branch')}
                  </span>
                  {row.partial ? <span className="ml-2 text-[10px] text-foam-45">{t('analytics.partialBadge')}</span> : null}
                </TD>
                {columns.map((column) => (
                  <TD key={column.label} numeric>
                    {column.cell(row)}
                  </TD>
                ))}
              </TR>
            ))}
          </tbody>
        </Table>
      </TableScroll>
    </section>
  );
}

/** A labelled table with plain rows, for breakdowns that do not drill. */
export function PlainTable({ title, headers, rows, first = 1 }: { title: string; headers: string[]; rows: Array<{ key: string; cells: ReactNode[] }>; first?: number }) {
  if (!rows.length) return null;
  return (
    <section aria-label={title}>
      <Label>{title}</Label>
      <TableScroll>
        <Table label={title}>
          <THead>
            {headers.map((header, i) => (
              <TH key={header} numeric={i >= first}>
                {header}
              </TH>
            ))}
          </THead>
          <tbody>
            {rows.map((row) => (
              <TR key={row.key}>
                {row.cells.map((cell, i) => (
                  <TD key={i} numeric={i >= first}>
                    {cell}
                  </TD>
                ))}
              </TR>
            ))}
          </tbody>
        </Table>
      </TableScroll>
    </section>
  );
}
