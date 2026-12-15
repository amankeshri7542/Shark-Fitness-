import { dirname, resolve as resolvePath } from 'node:path';
import { z } from 'zod';

const LOCAL_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  // The public website's dev server (apps/website).
  'http://localhost:5175',
  'http://127.0.0.1:5175',
  'http://localhost:8787',
  'http://127.0.0.1:8787',
] as const;

const DEVELOPMENT_PASS_SECRET = 'development-only-pass-secret-change-before-deploying';
/** 32 bytes, published here on purpose: it protects nothing but local and test
 * databases. Production refuses to start without its own key. */
const DEVELOPMENT_MFA_ENCRYPTION_KEY = Buffer.from('shark-development-only-mfa-key!!', 'utf8');
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/**
 * S11: production refuses a secret that is published (the development
 * defaults above, the `.env.example` placeholders) or so repetitive that it
 * cannot be random. Length alone let `aaaa…` and the development pass secret
 * (52 bytes) through. A secret of n random characters from base64 has far more
 * than 12 distinct characters once n reaches 32; a person's phrase usually too,
 * so this refuses only what is plainly not a secret.
 */
const PLACEHOLDER_SECRET = /replace-with|change-?me|example|not-for-production|development-only/i;
const MIN_DISTINCT_CHARACTERS = 12;
const MIN_DISTINCT_KEY_BYTES = 16;

export function weakSecretReason(value: string): string | null {
  if (value === DEVELOPMENT_PASS_SECRET) return 'is the published development default';
  if (PLACEHOLDER_SECRET.test(value)) return 'looks like a placeholder, not a generated secret';
  if (new Set(value).size < MIN_DISTINCT_CHARACTERS) return `has fewer than ${MIN_DISTINCT_CHARACTERS} distinct characters`;
  return null;
}

export function weakKeyReason(key: Buffer): string | null {
  if (key.equals(DEVELOPMENT_MFA_ENCRYPTION_KEY)) return 'is the published development key';
  if (new Set(key).size < MIN_DISTINCT_KEY_BYTES) return `has fewer than ${MIN_DISTINCT_KEY_BYTES} distinct bytes, so it is not random`;
  return null;
}

const ExactBoolean = z.enum(['true', 'false']).transform((value) => value === 'true');
const Port = z
  .string()
  .regex(/^\d+$/, 'PORT must be an integer between 1 and 65535.')
  .transform(Number)
  .refine((value) => value >= 1 && value <= 65_535, 'PORT must be between 1 and 65535.');
const TrustedProxyHops = z
  .string()
  .regex(/^\d+$/, 'SHARK_TRUST_PROXY_HOPS must be an integer between 0 and 5.')
  .transform(Number)
  .refine((value) => value <= 5, 'SHARK_TRUST_PROXY_HOPS must be between 0 and 5.');

function boundedInteger(variable: string, minimum: number, maximum: number) {
  return z
    .string()
    .regex(/^\d+$/, `${variable} must be an integer between ${minimum} and ${maximum}.`)
    .transform(Number)
    .refine((value) => value >= minimum && value <= maximum, `${variable} must be between ${minimum} and ${maximum}.`);
}

const Origin = z.string().trim().min(1).transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Use a valid HTTP or HTTPS origin.' });
    return z.NEVER;
  }

  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Use an exact HTTP or HTTPS origin without a path.' });
    return z.NEVER;
  }
  return url.origin;
});

const OptionalOrigin = Origin.optional();
const HttpEndpoint = z.string().trim().min(1).transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Use a valid HTTP or HTTPS URL.' });
    return z.NEVER;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Use an HTTP or HTTPS URL without embedded credentials.' });
    return z.NEVER;
  }
  return url.toString();
});
const OriginList = z.preprocess(
  (value) => {
    if (value === undefined) return [];
    if (typeof value !== 'string') return value;
    if (value.trim() === '') return [];
    return value.split(',');
  },
  z.array(Origin),
);

/** Optional values that historically treated an empty assignment (`KEY=`) as
 * "not set". The OTP variables shipped that way in .env.example, so they keep it. */
const blankAsUnset = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value);
const OptionalText = z.preprocess(blankAsUnset, z.string().trim().min(1).optional());

function providerName<const T extends readonly [string, ...string[]]>(variable: string, names: T) {
  return z.preprocess(
    blankAsUnset,
    z
      .enum(names, {
        errorMap: (_issue, ctx) => ({
          message: `Unknown ${variable} "${String(ctx.data).slice(0, 40)}". Use ${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}.`,
        }),
      })
      .optional(),
  );
}

export const ERROR_REPORTERS = ['auto', 'none', 'console', 'http', 'sentry'] as const;
export type ErrorReporterName = Exclude<(typeof ERROR_REPORTERS)[number], 'auto'>;

/** A Sentry-protocol DSN: `https://<public key>@<host>[/<path>]/<project id>`.
 * Any Sentry-compatible collector (Sentry, GlitchTip, self-hosted) issues one. */
export interface ErrorDsn {
  dsn: string;
  publicKey: string;
  envelopeUrl: string;
  protocol: 'http:' | 'https:';
  hostname: string;
}

const Dsn = z.string().trim().min(1).transform((value, ctx): ErrorDsn => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'SHARK_ERROR_DSN is not a valid DSN URL.' });
    return z.NEVER;
  }
  const segments = url.pathname.split('/').filter(Boolean);
  const projectId = segments.pop();
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username === '' ||
    !projectId ||
    !/^\d+$/.test(projectId) ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'SHARK_ERROR_DSN must look like https://<public key>@<host>/<numeric project id>.',
    });
    return z.NEVER;
  }
  const prefix = segments.length > 0 ? `/${segments.join('/')}` : '';
  return {
    dsn: url.toString(),
    publicKey: decodeURIComponent(url.username),
    envelopeUrl: `${url.protocol}//${url.host}${prefix}/api/${projectId}/envelope/`,
    protocol: url.protocol,
    hostname: url.hostname,
  };
});

/** Razorpay's own API, or a loopback fake (integration tests, the E2E
 * harness). Never any other host: the key secret travels in every request. */
const RAZORPAY_API_BASE = 'https://api.razorpay.com/v1';
const RazorpayApiBase = HttpEndpoint.transform((value, ctx) => {
  const url = new URL(value);
  const normalized = value.replace(/\/$/, '');
  if (normalized === RAZORPAY_API_BASE || isLoopback(url.hostname)) return normalized;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    message: `SHARK_RAZORPAY_API_BASE must be ${RAZORPAY_API_BASE} or a loopback URL for a local fake.`,
  });
  return z.NEVER;
});

/** Test mode only for this release (PHASE-PLAN decision 5). */
export const RAZORPAY_TEST_KEY_PATTERN = /^rzp_test_[A-Za-z0-9]+$/;
/* — Web Push (VAPID) and Android app links ————————————————— */

function base64UrlBytes(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return null;
  return Buffer.from(value.replace(/=+$/, ''), 'base64url');
}

/** Uncompressed P-256 public key: 65 bytes, first byte 0x04. */
const VapidPublicKey = z.preprocess(
  blankAsUnset,
  z
    .string()
    .trim()
    .refine((value) => {
      const bytes = base64UrlBytes(value);
      return bytes !== null && bytes.length === 65 && bytes[0] === 4;
    }, 'SHARK_VAPID_PUBLIC_KEY must be a URL-safe base64 uncompressed P-256 public key (65 bytes). Generate one with `pnpm -F @shark/api vapid:keys`.')
    .optional(),
);
const VapidPrivateKey = z.preprocess(
  blankAsUnset,
  z
    .string()
    .trim()
    .refine((value) => base64UrlBytes(value)?.length === 32, 'SHARK_VAPID_PRIVATE_KEY must be a URL-safe base64 P-256 private key (32 bytes).')
    .optional(),
);
const VapidSubject = z.preprocess(
  blankAsUnset,
  z
    .string()
    .trim()
    .refine(
      (value) => /^mailto:[^@\s]+@[^@\s]+$/.test(value) || /^https:\/\/[^\s]+$/.test(value),
      'SHARK_VAPID_SUBJECT must be a mailto: address or an https: URL push services can contact.',
    )
    .optional(),
);

/** Reverse-DNS Android application id, e.g. in.sharkfitness.member. */
const AndroidPackage = z.preprocess(
  blankAsUnset,
  z
    .string()
    .trim()
    .regex(/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/, 'SHARK_ANDROID_PACKAGE must be an Android application id such as in.sharkfitness.member.')
    .optional(),
);
/** Comma-separated SHA-256 signing-certificate fingerprints, AA:BB:… (32 pairs). */
const AndroidCertFingerprints = z.preprocess(
  blankAsUnset,
  z
    .string()
    .transform((value, ctx) => {
      const items = value.split(',').map((item) => item.trim().toUpperCase()).filter(Boolean);
      const bad = items.filter((item) => !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(item));
      if (items.length === 0 || bad.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'SHARK_ANDROID_CERT_SHA256 must be one or more SHA-256 fingerprints like 14:6D:E9:…:B4 (32 colon-separated hex pairs), comma-separated.',
        });
        return z.NEVER;
      }
      return [...new Set(items)];
    })
    .optional(),
);

const Reader = z.object({
  key: z.string().min(16),
  tenantSlug: z.string().trim().min(1).refine((value) => value !== '*', 'must identify one tenant'),
  branchSlugs: z.array(z.string().trim().min(1)).min(1),
}).strict();

const ReaderKeys = z.preprocess(
  (value) => {
    if (value === undefined) return {};
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  },
  z.record(Reader),
);

const RuntimeEnvironmentShape = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).optional(),
    PORT: Port.optional(),
    SHARK_DB: z.string().trim().min(1).optional(),
    SHARK_SERVE_STATIC: ExactBoolean.optional(),
    SHARK_DISABLE_JOBS: ExactBoolean.optional(),
    SHARK_PASS_SECRET: z.string().trim().min(1).optional(),
    SHARK_PUBLIC_ORIGIN: OptionalOrigin,
    SHARK_ALLOWED_ORIGINS: OriginList,
    SHARK_ECHO_OTP: ExactBoolean.optional(),
    // Read as a plain string on purpose: only the exact value 'true' turns it
    // on (see e2eFixtures below), and anything else, a typo included, is off.
    SHARK_E2E_FIXTURES: z.string().optional(),
    SHARK_ALLOW_BEARER_AUTH: ExactBoolean.optional(),
    SHARK_TRUST_PROXY_HOPS: TrustedProxyHops.optional(),
    SHARK_READER_KEYS_JSON: ReaderKeys,
    SHARK_DEMO_READER_KEY: z.string().min(1).optional(),
    SHARK_MEDIA_BUCKET: z.string().transform((value) => value.trim()).optional(),
    /** Private media on local disk: progress photos (P05) and message
     *  attachments (P07). Must sit outside every static root. Optional outside
     *  production (defaults to a `media` folder beside SHARK_DB); in
     *  production, uploads stay off until it is set. */
    SHARK_MEDIA_DIR: z.preprocess(blankAsUnset, z.string().trim().min(1).optional()),
    SHARK_MEDIA_QUOTA_MB: z.preprocess(blankAsUnset, boundedInteger('SHARK_MEDIA_QUOTA_MB', 1, 1_000_000).optional()),
    SHARK_ERROR_REPORTING_ENDPOINT: HttpEndpoint.optional(),
    SHARK_ERROR_REPORTER: providerName('SHARK_ERROR_REPORTER', ERROR_REPORTERS),
    SHARK_ERROR_DSN: Dsn.optional(),
    SHARK_METRICS_TOKEN: z.string().min(1).optional(),
    SHARK_PAYMENT_PROVIDER: providerName('SHARK_PAYMENT_PROVIDER', ['none', 'razorpay'] as const),
    SHARK_RAZORPAY_KEY_ID: OptionalText,
    SHARK_RAZORPAY_KEY_SECRET: OptionalText,
    SHARK_RAZORPAY_WEBHOOK_SECRET: OptionalText,
    SHARK_RAZORPAY_API_BASE: z.preprocess(blankAsUnset, RazorpayApiBase.optional()),
    /** AES-256-GCM key for TOTP and webhook secrets at rest: 32 bytes, base64. */
    SHARK_MFA_ENCRYPTION_KEY: z.preprocess(
      blankAsUnset,
      z
        .string()
        .trim()
        .transform((value, ctx) => {
          const key = /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? Buffer.from(value, 'base64') : Buffer.alloc(0);
          if (key.length !== 32) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: 'SHARK_MFA_ENCRYPTION_KEY must be 32 random bytes, base64-encoded (openssl rand -base64 32).',
            });
            return z.NEVER;
          }
          return key;
        })
        .optional(),
    ),
    /** Send the Content-Security-Policy as report-only (rollout and debugging). */
    SHARK_CSP_REPORT_ONLY: ExactBoolean.optional(),
    SHARK_OTP_SMS_PROVIDER: providerName('SHARK_OTP_SMS_PROVIDER', ['log', 'msg91', 'twilio'] as const),
    SHARK_OTP_EMAIL_PROVIDER: providerName('SHARK_OTP_EMAIL_PROVIDER', ['log', 'resend'] as const),
    SHARK_OTP_DEFAULT_COUNTRY_CODE: z.preprocess(
      blankAsUnset,
      z.string().regex(/^[1-9]\d{0,2}$/, 'SHARK_OTP_DEFAULT_COUNTRY_CODE must be 1 to 3 digits, without +.').optional(),
    ),
    SHARK_MSG91_AUTH_KEY: OptionalText,
    SHARK_MSG91_TEMPLATE_ID: OptionalText,
    SHARK_TWILIO_ACCOUNT_SID: OptionalText,
    SHARK_TWILIO_AUTH_TOKEN: OptionalText,
    SHARK_TWILIO_FROM: OptionalText,
    SHARK_TWILIO_CHANNEL: providerName('SHARK_TWILIO_CHANNEL', ['sms', 'whatsapp'] as const),
    SHARK_TWILIO_CONTENT_SID: OptionalText,
    SHARK_RESEND_API_KEY: OptionalText,
    SHARK_OTP_EMAIL_FROM: OptionalText,
    SHARK_OTP_RESEND_COOLDOWN_SEC: z.preprocess(blankAsUnset, boundedInteger('SHARK_OTP_RESEND_COOLDOWN_SEC', 1, 3_600).optional()),
    SHARK_OTP_MAX_PER_DESTINATION_PER_DAY: z.preprocess(
      blankAsUnset,
      boundedInteger('SHARK_OTP_MAX_PER_DESTINATION_PER_DAY', 1, 1_000).optional(),
    ),
    SHARK_OTP_MAX_PER_IP_PER_HOUR: z.preprocess(blankAsUnset, boundedInteger('SHARK_OTP_MAX_PER_IP_PER_HOUR', 1, 10_000).optional()),
    /* Member notification channels (P07). Every channel defaults to `log`:
       the attempt is recorded as "logged, not delivered" and nothing leaves
       the server. Provider credentials are shared with the OTP senders. */
    SHARK_NOTIFY_EMAIL_DRIVER: providerName('SHARK_NOTIFY_EMAIL_DRIVER', ['log', 'resend'] as const),
    SHARK_NOTIFY_EMAIL_FROM: OptionalText,
    SHARK_NOTIFY_SMS_DRIVER: providerName('SHARK_NOTIFY_SMS_DRIVER', ['log', 'msg91', 'twilio'] as const),
    /** MSG91 Flow (DLT template) used when a message names no template of its own. */
    SHARK_MSG91_NOTIFY_FLOW_ID: OptionalText,
    SHARK_NOTIFY_WHATSAPP_DRIVER: providerName('SHARK_NOTIFY_WHATSAPP_DRIVER', ['log', 'cloud'] as const),
    SHARK_WHATSAPP_ACCESS_TOKEN: OptionalText,
    SHARK_WHATSAPP_PHONE_NUMBER_ID: OptionalText,
    SHARK_WHATSAPP_TEMPLATE_LANGUAGE: z.preprocess(
      blankAsUnset,
      z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'SHARK_WHATSAPP_TEMPLATE_LANGUAGE must look like en or en_US.').optional(),
    ),
    SHARK_IDEMPOTENCY_RETENTION_DAYS: boundedInteger('SHARK_IDEMPOTENCY_RETENTION_DAYS', 7, 365).optional(),
    SHARK_OUTBOX_RETENTION_DAYS: boundedInteger('SHARK_OUTBOX_RETENTION_DAYS', 7, 365).optional(),
    SHARK_SESSION_RETENTION_DAYS: boundedInteger('SHARK_SESSION_RETENTION_DAYS', 1, 365).optional(),
    SHARK_OTP_RETENTION_HOURS: boundedInteger('SHARK_OTP_RETENTION_HOURS', 1, 168).optional(),
    SHARK_ACCESS_WINDOW_RETENTION_HOURS: boundedInteger('SHARK_ACCESS_WINDOW_RETENTION_HOURS', 1, 168).optional(),
    SHARK_AUTOMATION_RETENTION_DAYS: boundedInteger('SHARK_AUTOMATION_RETENTION_DAYS', 7, 730).optional(),
    SHARK_JOB_RUN_RETENTION_DAYS: boundedInteger('SHARK_JOB_RUN_RETENTION_DAYS', 7, 365).optional(),
    SHARK_PRUNE_BATCH_SIZE: boundedInteger('SHARK_PRUNE_BATCH_SIZE', 1, 1_000).optional(),
    SHARK_PRUNE_MAX_BATCHES: boundedInteger('SHARK_PRUNE_MAX_BATCHES', 1, 10).optional(),
    SHARK_RELEASE: z.string().trim().min(1).max(200).optional(),
    SHARK_VAPID_PUBLIC_KEY: VapidPublicKey,
    SHARK_VAPID_PRIVATE_KEY: VapidPrivateKey,
    SHARK_VAPID_SUBJECT: VapidSubject,
    SHARK_PUSH_EXTRA_ENDPOINT_ORIGINS: OriginList,
    SHARK_ANDROID_PACKAGE: AndroidPackage,
    SHARK_ANDROID_CERT_SHA256: AndroidCertFingerprints,
    RENDER_EXTERNAL_URL: OptionalOrigin,
    RENDER_GIT_COMMIT: z.string().trim().optional(),
    GITHUB_SHA: z.string().trim().optional(),
  });

/** Every environment variable the API reads. A unit test keeps
 * shark-fitness/.env.example in step with this list, and another refuses
 * `process.env` anywhere else under src/. */
export const RUNTIME_ENV_KEYS = Object.keys(RuntimeEnvironmentShape.shape) as Array<keyof typeof RuntimeEnvironmentShape.shape>;

const OTP_CREDENTIALS = {
  msg91: ['SHARK_MSG91_AUTH_KEY', 'SHARK_MSG91_TEMPLATE_ID'],
  twilio: ['SHARK_TWILIO_ACCOUNT_SID', 'SHARK_TWILIO_AUTH_TOKEN', 'SHARK_TWILIO_FROM'],
  resend: ['SHARK_RESEND_API_KEY', 'SHARK_OTP_EMAIL_FROM'],
} as const;

const NOTIFY_CREDENTIALS = {
  SHARK_NOTIFY_EMAIL_DRIVER: { resend: ['SHARK_RESEND_API_KEY', 'SHARK_NOTIFY_EMAIL_FROM'] },
  SHARK_NOTIFY_SMS_DRIVER: {
    msg91: ['SHARK_MSG91_AUTH_KEY'],
    twilio: ['SHARK_TWILIO_ACCOUNT_SID', 'SHARK_TWILIO_AUTH_TOKEN', 'SHARK_TWILIO_FROM'],
  },
  SHARK_NOTIFY_WHATSAPP_DRIVER: { cloud: ['SHARK_WHATSAPP_ACCESS_TOKEN', 'SHARK_WHATSAPP_PHONE_NUMBER_ID'] },
} as const;

const RuntimeEnvironment = RuntimeEnvironmentShape.superRefine((environment, ctx) => {
    for (const [variable, drivers] of Object.entries(NOTIFY_CREDENTIALS) as Array<
      [keyof typeof NOTIFY_CREDENTIALS, Record<string, readonly (keyof typeof environment)[]>]
    >) {
      const driver = environment[variable];
      if (!driver || driver === 'log') continue;
      for (const key of drivers[driver] ?? []) {
        if (!environment[key]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${String(key)} is required when ${variable}=${driver}.`,
          });
        }
      }
    }
    if (environment.SHARK_MEDIA_BUCKET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_MEDIA_BUCKET'],
        message: 'SHARK_MEDIA_BUCKET is not supported until an object-storage upload provider is implemented.',
      });
    }
    for (const [variable, provider] of [
      ['SHARK_OTP_SMS_PROVIDER', environment.SHARK_OTP_SMS_PROVIDER],
      ['SHARK_OTP_EMAIL_PROVIDER', environment.SHARK_OTP_EMAIL_PROVIDER],
    ] as const) {
      if (!provider || provider === 'log') continue;
      for (const key of OTP_CREDENTIALS[provider]) {
        if (!environment[key]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} is required when ${variable}=${provider}.`,
          });
        }
      }
    }
    if (environment.SHARK_RAZORPAY_KEY_ID && !RAZORPAY_TEST_KEY_PATTERN.test(environment.SHARK_RAZORPAY_KEY_ID)) {
      // Refused in every environment, whatever SHARK_PAYMENT_PROVIDER says:
      // a live key sitting in an env file is one edit away from charging people.
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_RAZORPAY_KEY_ID'],
        message:
          'SHARK_RAZORPAY_KEY_ID must be a Razorpay test key (rzp_test_…). Live mode is out of scope for this release; see "Going live" in docs/PAYMENTS-RAZORPAY.md.',
      });
    }
    if (environment.SHARK_PAYMENT_PROVIDER === 'razorpay') {
      for (const key of ['SHARK_RAZORPAY_KEY_ID', 'SHARK_RAZORPAY_KEY_SECRET', 'SHARK_RAZORPAY_WEBHOOK_SECRET'] as const) {
        if (!environment[key]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} is required when SHARK_PAYMENT_PROVIDER=razorpay.`,
          });
        }
      }
    }
    const vapid = ['SHARK_VAPID_PUBLIC_KEY', 'SHARK_VAPID_PRIVATE_KEY', 'SHARK_VAPID_SUBJECT'] as const;
    const vapidSet = vapid.filter((key) => environment[key] !== undefined);
    if (vapidSet.length > 0 && vapidSet.length < vapid.length) {
      for (const key of vapid.filter((key) => environment[key] === undefined)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `Web Push needs all of ${vapid.join(', ')}; ${key} is missing. Leave all three unset to switch push off.`,
        });
      }
    }
    if (Boolean(environment.SHARK_ANDROID_PACKAGE) !== Boolean(environment.SHARK_ANDROID_CERT_SHA256)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [environment.SHARK_ANDROID_PACKAGE ? 'SHARK_ANDROID_CERT_SHA256' : 'SHARK_ANDROID_PACKAGE'],
        message: 'Android app links need both SHARK_ANDROID_PACKAGE and SHARK_ANDROID_CERT_SHA256 (or neither).',
      });
    }
    if (environment.SHARK_ERROR_REPORTER === 'sentry' && !environment.SHARK_ERROR_DSN) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_ERROR_DSN'],
        message: 'SHARK_ERROR_REPORTER=sentry needs SHARK_ERROR_DSN.',
      });
    }
    if (environment.SHARK_ERROR_REPORTER === 'http' && !environment.SHARK_ERROR_REPORTING_ENDPOINT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_ERROR_REPORTING_ENDPOINT'],
        message: 'SHARK_ERROR_REPORTER=http needs SHARK_ERROR_REPORTING_ENDPOINT.',
      });
    }
    if (environment.NODE_ENV !== 'production') return;

    if (!environment.SHARK_DB) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['SHARK_DB'], message: 'SHARK_DB is required in production.' });
    }
    if (!environment.SHARK_PASS_SECRET || Buffer.byteLength(environment.SHARK_PASS_SECRET, 'utf8') < 48) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_PASS_SECRET'],
        message: 'SHARK_PASS_SECRET must contain at least 48 bytes in production.',
      });
    }
    const weakIssue = (path: Array<string>, variable: string, reason: string | null) => {
      if (reason) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `${variable} ${reason}; generate one (openssl rand -base64 48) before starting in production.` });
    };
    if (environment.SHARK_PASS_SECRET) weakIssue(['SHARK_PASS_SECRET'], 'SHARK_PASS_SECRET', weakSecretReason(environment.SHARK_PASS_SECRET));
    // A key that failed its own format check is already reported; only a parsed key is judged here.
    if (Buffer.isBuffer(environment.SHARK_MFA_ENCRYPTION_KEY)) weakIssue(['SHARK_MFA_ENCRYPTION_KEY'], 'SHARK_MFA_ENCRYPTION_KEY', weakKeyReason(environment.SHARK_MFA_ENCRYPTION_KEY));
    if (environment.SHARK_METRICS_TOKEN) weakIssue(['SHARK_METRICS_TOKEN'], 'SHARK_METRICS_TOKEN', weakSecretReason(environment.SHARK_METRICS_TOKEN));
    if (environment.SHARK_RAZORPAY_WEBHOOK_SECRET) weakIssue(['SHARK_RAZORPAY_WEBHOOK_SECRET'], 'SHARK_RAZORPAY_WEBHOOK_SECRET', weakSecretReason(environment.SHARK_RAZORPAY_WEBHOOK_SECRET));
    for (const [readerId, reader] of Object.entries(environment.SHARK_READER_KEYS_JSON)) {
      weakIssue(['SHARK_READER_KEYS_JSON', readerId, 'key'], `The key of reader ${readerId.slice(0, 40)}`, weakSecretReason(reader.key));
    }
    if (environment.SHARK_E2E_FIXTURES === 'true') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_E2E_FIXTURES'],
        message: 'SHARK_E2E_FIXTURES is for the end-to-end harness only and must not be set in production.',
      });
    }

    const originSources = [
      ...environment.SHARK_ALLOWED_ORIGINS.map((origin) => ({ origin, variable: 'SHARK_ALLOWED_ORIGINS' })),
      ...(environment.SHARK_PUBLIC_ORIGIN
        ? [{ origin: environment.SHARK_PUBLIC_ORIGIN, variable: 'SHARK_PUBLIC_ORIGIN' }]
        : []),
      ...(environment.RENDER_EXTERNAL_URL
        ? [{ origin: environment.RENDER_EXTERNAL_URL, variable: 'RENDER_EXTERNAL_URL' }]
        : []),
    ];
    if (originSources.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_PUBLIC_ORIGIN'],
        message: 'Configure SHARK_PUBLIC_ORIGIN, SHARK_ALLOWED_ORIGINS, or RENDER_EXTERNAL_URL in production.',
      });
    }
    for (const { origin, variable } of originSources) {
      const url = new URL(origin);
      if (url.protocol !== 'https:' && !isLoopback(url.hostname)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [variable],
          message: `Production origin ${origin} must use HTTPS.`,
        });
      }
    }

    if (!environment.SHARK_MFA_ENCRYPTION_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_MFA_ENCRYPTION_KEY'],
        message: 'SHARK_MFA_ENCRYPTION_KEY is required in production (openssl rand -base64 32).',
      });
    }

    if (environment.SHARK_ECHO_OTP === true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_ECHO_OTP'],
        message: 'SHARK_ECHO_OTP must be false in production.',
      });
    }
    if (environment.SHARK_ALLOW_BEARER_AUTH === true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_ALLOW_BEARER_AUTH'],
        message: 'SHARK_ALLOW_BEARER_AUTH is a development-only switch and must be false in production.',
      });
    }
    for (const readerId of Object.keys(environment.SHARK_READER_KEYS_JSON)) {
      const reader = environment.SHARK_READER_KEYS_JSON[readerId]!;
      if (Buffer.byteLength(reader.key, 'utf8') < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SHARK_READER_KEYS_JSON', readerId, 'key'],
          message: 'Production reader keys must contain at least 32 bytes.',
        });
      }
    }
    if (environment.SHARK_ERROR_REPORTING_ENDPOINT) {
      const url = new URL(environment.SHARK_ERROR_REPORTING_ENDPOINT);
      if (url.protocol !== 'https:' && !isLoopback(url.hostname)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SHARK_ERROR_REPORTING_ENDPOINT'],
          message: 'SHARK_ERROR_REPORTING_ENDPOINT must use HTTPS in production.',
        });
      }
    }
    if (environment.SHARK_ERROR_DSN && environment.SHARK_ERROR_DSN.protocol !== 'https:') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_ERROR_DSN'],
        message: 'SHARK_ERROR_DSN must use HTTPS in production.',
      });
    }
    if (environment.SHARK_PAYMENT_PROVIDER === 'razorpay' && (environment.SHARK_RAZORPAY_WEBHOOK_SECRET?.length ?? 0) < 16) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_RAZORPAY_WEBHOOK_SECRET'],
        message: 'SHARK_RAZORPAY_WEBHOOK_SECRET must be at least 16 characters in production.',
      });
    }
    if (environment.SHARK_METRICS_TOKEN !== undefined && environment.SHARK_METRICS_TOKEN.length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHARK_METRICS_TOKEN'],
        message: 'SHARK_METRICS_TOKEN must be at least 32 characters in production.',
      });
    }
  });

export interface ReaderConfig {
  key: string;
  /** Exact customer tenant. The development-only demo reader uses `*`. */
  tenantSlug: string;
  branchSlugs: string[];
}

export interface RuntimeConfig {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  databasePath: string;
  serveStatic: boolean;
  disableJobs: boolean;
  passSecret: string;
  allowedOrigins: string[];
  echoOtp: boolean;
  /** Set only by e2e/global-setup.ts for its fixture scripts (db/e2e-accounts.ts); never by the server. */
  e2eFixtures: boolean;
  allowBearerAuth: boolean;
  trustedProxyHops: number;
  readerKeys: Record<string, ReaderConfig>;
  demoReaderKey: string;
  mediaBucket: string | null;
  /** Where private uploads (progress photos) live, outside every static root.
   *  Null in production unless SHARK_MEDIA_DIR is set: uploads are then off. */
  mediaDir: string | null;
  /** Fallback per-tenant upload quota when the tenant row has none. */
  mediaQuotaMb: number;
  errorReportingEndpoint: string | null;
  errorDsn: ErrorDsn | null;
  /** The reporter `auto` resolved to: DSN, then endpoint, then console in
   * development, otherwise none. */
  errorReporter: ErrorReporterName;
  /** Bearer token for GET /metrics. Null disables the endpoint (404). */
  metricsToken: string | null;
  /** 32-byte key for field encryption (TOTP and webhook secrets). */
  mfaEncryptionKey: Buffer;
  cspReportOnly: boolean;
  otp: OtpConfig;
  /** Null unless SHARK_PAYMENT_PROVIDER=razorpay with every credential set. */
  payments: { provider: 'razorpay'; razorpay: RazorpayConfig } | null;
  /** Web Push. `vapid` null means push is off: no push UI, nothing queued. */
  push: {
    vapid: { publicKey: string; privateKey: string; subject: string } | null;
    /** Push endpoints outside the known browser push services that may be
     *  used anyway: local fake push services in tests. Empty in production. */
    extraEndpointOrigins: string[];
  };
  /** Digital Asset Links for the Android TWA. Null serves 404. */
  androidAppLinks: { packageName: string; sha256CertFingerprints: string[] } | null;
  notify: NotifyConfig;
  release: string;
  retention: {
    idempotencyKeysMs: number;
    outboxEventsMs: number;
    sessionsMs: number;
    otpChallengesMs: number;
    usedAccessWindowsMs: number;
    automationHistoryMs: number;
    jobRunsMs: number;
  };
  pruning: { batchSize: number; maxBatches: number };
}

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  apiBase: string;
}

export interface OtpConfig {
  smsProvider: 'log' | 'msg91' | 'twilio';
  emailProvider: 'log' | 'resend';
  /** Used when a stored phone number has no + prefix. */
  defaultCountryCode: string;
  msg91: { authKey: string; templateId: string } | null;
  twilio: { accountSid: string; authToken: string; from: string; channel: 'sms' | 'whatsapp'; contentSid: string | null } | null;
  resend: { apiKey: string; from: string } | null;
  limits: { resendCooldownMs: number; perDestinationPerDay: number; perIpPerHour: number };
}

/**
 * Private media directory. Outside development it must be stated: a guess in
 * production could land photos somewhere a backup, or a static server, does
 * not expect. In development and tests it sits beside the database.
 */
function resolveMediaDir(configured: string | undefined, databasePath: string, production: boolean): string | null {
  if (configured) {
    const absolute = resolvePath(configured);
    const appsRoot = resolvePath(import.meta.dirname, '../../..');
    for (const staticRoot of ['member-pwa/dist', 'admin-web/dist', 'website/dist']) {
      const root = resolvePath(appsRoot, staticRoot);
      if (absolute === root || absolute.startsWith(`${root}/`)) {
        throw new Error(`SHARK_MEDIA_DIR must not be inside a static web root (${root}). Private photos would be served to anyone.`);
      }
    }
    return absolute;
  }
  if (production) return null;
  return resolvePath(dirname(resolvePath(databasePath)), 'media');
}

/** Member notification drivers (P07). `log` unless chosen and credentialed. */
export interface NotifyConfig {
  emailDriver: 'log' | 'resend';
  smsDriver: 'log' | 'msg91' | 'twilio';
  whatsappDriver: 'log' | 'cloud';
  resend: { apiKey: string; from: string } | null;
  msg91: { authKey: string; defaultFlowId: string | null } | null;
  twilio: { accountSid: string; authToken: string; from: string } | null;
  whatsapp: { accessToken: string; phoneNumberId: string; language: string } | null;
}

export function parseRuntimeConfig(environment: Record<string, string | undefined>): RuntimeConfig {
  const parsed = RuntimeEnvironment.parse(environment);
  const nodeEnv = parsed.NODE_ENV ?? 'development';
  const configuredOrigins = [
    ...parsed.SHARK_ALLOWED_ORIGINS,
    parsed.SHARK_PUBLIC_ORIGIN,
    parsed.RENDER_EXTERNAL_URL,
    ...(nodeEnv === 'production' ? [] : LOCAL_ORIGINS),
  ].filter((origin): origin is string => Boolean(origin));

  return {
    nodeEnv,
    isProduction: nodeEnv === 'production',
    port: parsed.PORT ?? 8787,
    databasePath: parsed.SHARK_DB ?? 'data/shark.db',
    serveStatic: parsed.SHARK_SERVE_STATIC ?? false,
    disableJobs: parsed.SHARK_DISABLE_JOBS ?? false,
    passSecret: parsed.SHARK_PASS_SECRET ?? DEVELOPMENT_PASS_SECRET,
    allowedOrigins: [...new Set(configuredOrigins)],
    echoOtp: parsed.SHARK_ECHO_OTP ?? false,
    e2eFixtures: parsed.SHARK_E2E_FIXTURES === 'true',
    allowBearerAuth: parsed.SHARK_ALLOW_BEARER_AUTH ?? false,
    trustedProxyHops: parsed.SHARK_TRUST_PROXY_HOPS ?? 0,
    readerKeys: parsed.SHARK_READER_KEYS_JSON,
    demoReaderKey: parsed.SHARK_DEMO_READER_KEY ?? 'demo-reader-secret-change-me',
    mediaBucket: parsed.SHARK_MEDIA_BUCKET || null,
    mediaDir: resolveMediaDir(parsed.SHARK_MEDIA_DIR, parsed.SHARK_DB ?? 'data/shark.db', nodeEnv === 'production'),
    mediaQuotaMb: parsed.SHARK_MEDIA_QUOTA_MB ?? 2_048,
    errorReportingEndpoint: parsed.SHARK_ERROR_REPORTING_ENDPOINT ?? null,
    errorDsn: parsed.SHARK_ERROR_DSN ?? null,
    errorReporter: resolveErrorReporter(parsed.SHARK_ERROR_REPORTER ?? 'auto', {
      dsn: Boolean(parsed.SHARK_ERROR_DSN),
      endpoint: Boolean(parsed.SHARK_ERROR_REPORTING_ENDPOINT),
      nodeEnv,
    }),
    metricsToken: parsed.SHARK_METRICS_TOKEN ?? null,
    mfaEncryptionKey: parsed.SHARK_MFA_ENCRYPTION_KEY ?? DEVELOPMENT_MFA_ENCRYPTION_KEY,
    cspReportOnly: parsed.SHARK_CSP_REPORT_ONLY ?? false,
    otp: {
      smsProvider: parsed.SHARK_OTP_SMS_PROVIDER ?? 'log',
      emailProvider: parsed.SHARK_OTP_EMAIL_PROVIDER ?? 'log',
      defaultCountryCode: parsed.SHARK_OTP_DEFAULT_COUNTRY_CODE ?? '91',
      msg91:
        parsed.SHARK_MSG91_AUTH_KEY && parsed.SHARK_MSG91_TEMPLATE_ID
          ? { authKey: parsed.SHARK_MSG91_AUTH_KEY, templateId: parsed.SHARK_MSG91_TEMPLATE_ID }
          : null,
      twilio:
        parsed.SHARK_TWILIO_ACCOUNT_SID && parsed.SHARK_TWILIO_AUTH_TOKEN && parsed.SHARK_TWILIO_FROM
          ? {
              accountSid: parsed.SHARK_TWILIO_ACCOUNT_SID,
              authToken: parsed.SHARK_TWILIO_AUTH_TOKEN,
              from: parsed.SHARK_TWILIO_FROM,
              channel: parsed.SHARK_TWILIO_CHANNEL ?? 'sms',
              contentSid: parsed.SHARK_TWILIO_CONTENT_SID ?? null,
            }
          : null,
      resend:
        parsed.SHARK_RESEND_API_KEY && parsed.SHARK_OTP_EMAIL_FROM
          ? { apiKey: parsed.SHARK_RESEND_API_KEY, from: parsed.SHARK_OTP_EMAIL_FROM }
          : null,
      limits: {
        resendCooldownMs: (parsed.SHARK_OTP_RESEND_COOLDOWN_SEC ?? 30) * 1_000,
        perDestinationPerDay: parsed.SHARK_OTP_MAX_PER_DESTINATION_PER_DAY ?? 10,
        perIpPerHour: parsed.SHARK_OTP_MAX_PER_IP_PER_HOUR ?? 30,
      },
    },
    payments:
      parsed.SHARK_PAYMENT_PROVIDER === 'razorpay' &&
      parsed.SHARK_RAZORPAY_KEY_ID &&
      parsed.SHARK_RAZORPAY_KEY_SECRET &&
      parsed.SHARK_RAZORPAY_WEBHOOK_SECRET
        ? {
            provider: 'razorpay',
            razorpay: {
              keyId: parsed.SHARK_RAZORPAY_KEY_ID,
              keySecret: parsed.SHARK_RAZORPAY_KEY_SECRET,
              webhookSecret: parsed.SHARK_RAZORPAY_WEBHOOK_SECRET,
              apiBase: parsed.SHARK_RAZORPAY_API_BASE ?? RAZORPAY_API_BASE,
            },
          }
        : null,
    push: {
      vapid:
        parsed.SHARK_VAPID_PUBLIC_KEY && parsed.SHARK_VAPID_PRIVATE_KEY && parsed.SHARK_VAPID_SUBJECT
          ? {
              publicKey: parsed.SHARK_VAPID_PUBLIC_KEY.replace(/=+$/, ''),
              privateKey: parsed.SHARK_VAPID_PRIVATE_KEY.replace(/=+$/, ''),
              subject: parsed.SHARK_VAPID_SUBJECT,
            }
          : null,
      extraEndpointOrigins: parsed.SHARK_PUSH_EXTRA_ENDPOINT_ORIGINS,
    },
    androidAppLinks:
      parsed.SHARK_ANDROID_PACKAGE && parsed.SHARK_ANDROID_CERT_SHA256
        ? { packageName: parsed.SHARK_ANDROID_PACKAGE, sha256CertFingerprints: parsed.SHARK_ANDROID_CERT_SHA256 }
        : null,
    notify: {
      emailDriver: parsed.SHARK_NOTIFY_EMAIL_DRIVER ?? 'log',
      smsDriver: parsed.SHARK_NOTIFY_SMS_DRIVER ?? 'log',
      whatsappDriver: parsed.SHARK_NOTIFY_WHATSAPP_DRIVER ?? 'log',
      resend:
        parsed.SHARK_RESEND_API_KEY && parsed.SHARK_NOTIFY_EMAIL_FROM
          ? { apiKey: parsed.SHARK_RESEND_API_KEY, from: parsed.SHARK_NOTIFY_EMAIL_FROM }
          : null,
      msg91: parsed.SHARK_MSG91_AUTH_KEY
        ? { authKey: parsed.SHARK_MSG91_AUTH_KEY, defaultFlowId: parsed.SHARK_MSG91_NOTIFY_FLOW_ID ?? null }
        : null,
      twilio:
        parsed.SHARK_TWILIO_ACCOUNT_SID && parsed.SHARK_TWILIO_AUTH_TOKEN && parsed.SHARK_TWILIO_FROM
          ? { accountSid: parsed.SHARK_TWILIO_ACCOUNT_SID, authToken: parsed.SHARK_TWILIO_AUTH_TOKEN, from: parsed.SHARK_TWILIO_FROM }
          : null,
      whatsapp:
        parsed.SHARK_WHATSAPP_ACCESS_TOKEN && parsed.SHARK_WHATSAPP_PHONE_NUMBER_ID
          ? {
              accessToken: parsed.SHARK_WHATSAPP_ACCESS_TOKEN,
              phoneNumberId: parsed.SHARK_WHATSAPP_PHONE_NUMBER_ID,
              language: parsed.SHARK_WHATSAPP_TEMPLATE_LANGUAGE ?? 'en',
            }
          : null,
    },
    release: parsed.SHARK_RELEASE || parsed.RENDER_GIT_COMMIT || parsed.GITHUB_SHA || 'local',
    retention: {
      idempotencyKeysMs: (parsed.SHARK_IDEMPOTENCY_RETENTION_DAYS ?? 30) * DAY_MS,
      outboxEventsMs: (parsed.SHARK_OUTBOX_RETENTION_DAYS ?? 7) * DAY_MS,
      sessionsMs: (parsed.SHARK_SESSION_RETENTION_DAYS ?? 30) * DAY_MS,
      otpChallengesMs: (parsed.SHARK_OTP_RETENTION_HOURS ?? 24) * HOUR_MS,
      usedAccessWindowsMs: (parsed.SHARK_ACCESS_WINDOW_RETENTION_HOURS ?? 24) * HOUR_MS,
      automationHistoryMs: (parsed.SHARK_AUTOMATION_RETENTION_DAYS ?? 90) * DAY_MS,
      jobRunsMs: (parsed.SHARK_JOB_RUN_RETENTION_DAYS ?? 30) * DAY_MS,
    },
    pruning: {
      batchSize: parsed.SHARK_PRUNE_BATCH_SIZE ?? 1_000,
      maxBatches: parsed.SHARK_PRUNE_MAX_BATCHES ?? 10,
    },
  };
}

function resolveErrorReporter(
  choice: (typeof ERROR_REPORTERS)[number],
  available: { dsn: boolean; endpoint: boolean; nodeEnv: RuntimeConfig['nodeEnv'] },
): ErrorReporterName {
  if (choice !== 'auto') return choice;
  if (available.dsn) return 'sentry';
  if (available.endpoint) return 'http';
  return available.nodeEnv === 'development' ? 'console' : 'none';
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

export const runtimeConfig = parseRuntimeConfig(process.env);
