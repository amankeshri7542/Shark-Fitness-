import { z } from 'zod';

/* ============================================================================
   S09 data exchange (builder B): CSV import and export with external ids,
   sync with other gym software and its conflict queue, the accounting
   export, and staff and branch calendar feeds.

   Request schemas are imported from '@shark/contracts/data-exchange' (the API
   and the console screens that send them); the index re-exports types only,
   so the member app's main chunk does not grow (K-61).
   ========================================================================= */

export const DATA_ENTITIES = ['members', 'memberships', 'attendance'] as const;
export const DataEntity = z.enum(DATA_ENTITIES);
export type DataEntity = z.infer<typeof DataEntity>;

/**
 * The columns each entity reads and writes, in export order. The export's
 * header row uses these names, so an exported file maps itself on import.
 * `externalSource` on a row overrides the run's source (an export mixes
 * records imported from elsewhere with ones made here, source `shark`).
 */
export const DATA_FIELDS = {
  members: ['externalSource', 'externalId', 'firstName', 'lastName', 'email', 'phone', 'dob', 'addressLine', 'joinedOn'],
  memberships: ['externalSource', 'externalId', 'memberExternalSource', 'memberExternalId', 'planId', 'plan', 'state', 'startedOn', 'endsOn'],
  attendance: ['externalSource', 'externalId', 'memberExternalSource', 'memberExternalId', 'enteredAt', 'exitedAt'],
} as const satisfies Record<DataEntity, readonly string[]>;
export type DataField<E extends DataEntity = DataEntity> = (typeof DATA_FIELDS)[E][number];

/** Fields a row must have a value for. */
export const DATA_REQUIRED_FIELDS: Record<DataEntity, readonly string[]> = {
  members: ['externalId', 'firstName'],
  memberships: ['externalId', 'memberExternalId', 'state', 'startedOn'],
  attendance: ['externalId', 'memberExternalId', 'enteredAt'],
};

/** Membership states an import or a sync may set. Anything else is a row error. */
export const IMPORTABLE_MEMBERSHIP_STATES = ['active', 'frozen', 'expired', 'cancelled'] as const;

/**
 * The source of records made in Shark Fitness itself. An export writes it
 * with the record's own id; an import under it finds that record by id and
 * never creates one.
 */
export const NATIVE_SOURCE = 'shark';

/** A software name as a slug: `legacy-app`, `other_gym_2`. */
export const ExternalSource = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{1,39}$/, 'Use 2 to 40 letters, digits, - or _, starting with a letter or digit.');

/** The engineering caps on one import (docs/phases/S09/PHASE-NOTES-data-exchange.md). */
export const DATA_IMPORT_LIMITS = {
  /** UTF-8 bytes of CSV. The JSON body that carries it stays under the API's 1 MB cap. */
  maxBytes: 750_000,
  /** Data rows, not counting the header. */
  maxRows: 5_000,
  maxColumns: 40,
  maxFieldLength: 1_000,
} as const;

const Header = z.string().trim().min(1).max(100);
const Mapping = z.record(z.string().max(40), Header).refine((value) => Object.keys(value).length <= 20, 'Map at most 20 fields.');
const LabelMap = z
  .record(z.string().trim().min(1).max(100), z.string().trim().min(1).max(64))
  .refine((value) => Object.keys(value).length <= 100, 'At most 100 entries.');

export const DataImportInput = z
  .object({
    entity: DataEntity,
    branchId: z.string().min(1).max(64),
    externalSource: ExternalSource,
    csv: z.string().min(1).max(DATA_IMPORT_LIMITS.maxBytes),
    mapping: Mapping.default({}),
    planMap: LabelMap.default({}),
    stateMap: LabelMap.default({}),
  })
  .strict();
export type DataImportInput = z.input<typeof DataImportInput>;

export const DataImportCommit = DataImportInput.extend({
  previewToken: z.string().min(1).max(300),
  confirmed: z.literal(true),
}).strict();
export type DataImportCommit = z.input<typeof DataImportCommit>;

export type DataRowAction = 'create' | 'update' | 'unchanged' | 'rejected' | 'skipped';

export interface DataRowResult {
  /** 1-based line of the file, the header being line 1. */
  row: number;
  externalSource: string | null;
  externalId: string | null;
  action: DataRowAction;
  /** Fields this row would change (update), with our value now and the file's. */
  changes: Array<{ field: string; from: string | null; to: string | null }>;
  messages: string[];
  /** Set after commit, for created or updated rows. */
  localId?: string;
}

export interface DataImportSummary {
  create: number;
  update: number;
  unchanged: number;
  rejected: number;
  skipped: number;
}

export interface DataImportPreview {
  entity: DataEntity;
  headers: string[];
  /** The mapping used: what was sent, plus columns named exactly like a field. */
  mapping: Record<string, string>;
  rows: DataRowResult[];
  summary: DataImportSummary;
  previewToken: string;
  expiresAt: string;
}

export interface DataImportResult {
  importId: string;
  entity: DataEntity;
  rows: DataRowResult[];
  summary: DataImportSummary;
}

export interface DataImportRunView {
  id: string;
  entity: DataEntity;
  branchId: string;
  externalSource: string;
  actorName: string | null;
  rowCount: number;
  summary: DataImportSummary;
  createdAt: string;
}

/* ——— Saved mappings ————————————————————————————————————————— */

export const DataMappingInput = z
  .object({
    entity: DataEntity,
    name: z.string().trim().min(1).max(60),
    externalSource: ExternalSource,
    mapping: Mapping,
    planMap: LabelMap.default({}),
    stateMap: LabelMap.default({}),
  })
  .strict();
export type DataMappingInput = z.input<typeof DataMappingInput>;

export interface DataMappingView {
  id: string;
  entity: DataEntity;
  name: string;
  externalSource: string;
  mapping: Record<string, string>;
  planMap: Record<string, string>;
  stateMap: Record<string, string>;
  updatedAt: string;
}

/* ——— Export ———————————————————————————————————————————————— */

export const DataExportInput = z
  .object({
    entity: DataEntity,
    /** Null: every branch the caller may see. */
    branchId: z.string().min(1).max(64).nullable().default(null),
    /** Attendance only: visits on or after / on or before these branch-local days. */
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  })
  .strict();
export type DataExportInput = z.input<typeof DataExportInput>;

/** The most rows one export file holds (ENGINEERING-STANDARDS §3: 20k rows). */
export const DATA_EXPORT_MAX_ROWS = 20_000;

/* ——— Sync ———————————————————————————————————————————————— */

export const SYNC_ADAPTERS = ['mock_gym_software'] as const;
export const SyncAdapterKind = z.enum(SYNC_ADAPTERS);
export type SyncAdapterKind = z.infer<typeof SyncAdapterKind>;

export const SyncConnectionInput = z
  .object({
    adapter: SyncAdapterKind,
    label: z.string().trim().min(1).max(60),
    externalSource: ExternalSource.refine((value) => value !== NATIVE_SOURCE, 'That name is reserved for records made here.'),
    branchId: z.string().min(1).max(64),
  })
  .strict();
export type SyncConnectionInput = z.input<typeof SyncConnectionInput>;

export const SyncConnectionPatch = z
  .object({
    label: z.string().trim().min(1).max(60).optional(),
    state: z.enum(['active', 'paused']).optional(),
    scheduleEnabled: z.boolean().optional(),
    planMap: LabelMap.optional(),
  })
  .strict();
export type SyncConnectionPatch = z.input<typeof SyncConnectionPatch>;

export interface SyncRunView {
  id: string;
  trigger: 'manual' | 'schedule';
  state: 'running' | 'succeeded' | 'failed';
  counts: Record<string, number>;
  problems: Array<{ entity: string; externalId: string; reason: string }>;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SyncConnectionView {
  id: string;
  adapter: SyncAdapterKind;
  adapterLabel: string;
  label: string;
  externalSource: string;
  branchId: string;
  state: 'active' | 'paused';
  scheduleEnabled: boolean;
  planMap: Record<string, string>;
  lastSyncedAt: string | null;
  openConflicts: number;
  lastRun: SyncRunView | null;
}

export const SYNC_CONFLICT_STATES = ['open', 'resolved', 'dismissed'] as const;

export interface SyncConflictView {
  id: string;
  connectionId: string;
  connectionLabel: string;
  entity: DataEntity;
  externalId: string;
  localId: string;
  /** A name or a short label for the record, from our side. */
  label: string;
  reason: 'first_link' | 'both_changed';
  fields: Array<{ field: string; base: string | null; ours: string | null; theirs: string | null }>;
  state: (typeof SYNC_CONFLICT_STATES)[number];
  resolution: 'keep_ours' | 'take_theirs' | 'merge' | null;
  createdAt: string;
  resolvedAt: string | null;
}

export const SyncConflictResolution = z.discriminatedUnion('resolution', [
  z.object({ resolution: z.literal('keep_ours') }).strict(),
  z.object({ resolution: z.literal('take_theirs') }).strict(),
  z
    .object({
      resolution: z.literal('merge'),
      /** Field → whose value to keep. Every conflicting field must be named. */
      choices: z.record(z.string().max(40), z.enum(['ours', 'theirs'])).refine((value) => Object.keys(value).length <= 20, 'Too many fields.'),
    })
    .strict(),
]);
export type SyncConflictResolution = z.infer<typeof SyncConflictResolution>;

/* ——— Accounting export ————————————————————————————————————————— */

/**
 * Ledger names, as the gym's accounts call them. Every one is the owner's to
 * set and starts empty: the export never invents a ledger name and says
 * which ones are missing.
 */
/**
 * `debtors` is the party ledger every sale is booked against (the Tally
 * layout names the member in the narration); `online` takes payments
 * collected through the online gateway; `other` takes wallets and vouchers.
 */
export const ACCOUNTING_LEDGERS = ['sales', 'debtors', 'cgst', 'sgst', 'igst', 'cash', 'card', 'upi', 'bank', 'online', 'other'] as const;
export type AccountingLedger = (typeof ACCOUNTING_LEDGERS)[number];

const LedgerName = z.string().trim().min(1).max(100).nullable();
export const AccountingSettingsInput = z
  .object({ ledgers: z.object(Object.fromEntries(ACCOUNTING_LEDGERS.map((key) => [key, LedgerName])) as Record<AccountingLedger, typeof LedgerName>).strict() })
  .strict();
export type AccountingSettingsInput = z.infer<typeof AccountingSettingsInput>;

export interface AccountingSettingsView {
  ledgers: Record<AccountingLedger, string | null>;
}

export const ACCOUNTING_LAYOUTS = ['tally', 'generic'] as const;
export const AccountingExportInput = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** Null: every branch the caller may see. */
    branchId: z.string().min(1).max(64).nullable().default(null),
    layout: z.enum(ACCOUNTING_LAYOUTS),
  })
  .strict();
export type AccountingExportInput = z.input<typeof AccountingExportInput>;

export interface AccountingTotals {
  invoices: number;
  creditNotes: number;
  payments: number;
  refunds: number;
  /** Invoices left out because they were voided. */
  voidedExcluded: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  invoiceTotalMinor: number;
  creditNoteTotalMinor: number;
  paymentsMinor: number;
  refundsMinor: number;
}

export interface AccountingExportResult {
  filename: string;
  csv: string;
  layout: (typeof ACCOUNTING_LAYOUTS)[number];
  totals: AccountingTotals;
  /** Ledger settings this export needed and found empty: the cells are left blank. */
  missingLedgers: AccountingLedger[];
}

/* ——— Calendar feeds ————————————————————————————————————————— */

export interface ScheduleFeedView {
  active: boolean;
  createdAt: string | null;
  lastUsedAt: string | null;
  /** Present only in the answer that made the address. */
  path?: string;
}

export interface ScheduleFeedsView {
  /** The caller's own schedule (classes they teach, PT sessions and shifts). Null when they are not staff. */
  mine: ScheduleFeedView | null;
  /** Branch class timetables, for callers who manage the schedule. */
  branches: Array<{ branchId: string; name: string } & ScheduleFeedView>;
}
