/** Keep exception/log text useful without allowing common credential or PII
 * shapes to cross an observability boundary. */
export function redactSensitiveText(value: string, maximumLength = 500): string {
  return value
    // Webhook signing secrets and authenticator set-up URIs (P06), before the
    // generic token rule could leave a short tail of either behind.
    // Standard base64 since S09 (+, / and =), base64url before.
    .replace(/whsec_[A-Za-z0-9+/=_-]+/g, '[redacted-webhook-secret]')
    // Public API keys (S09).
    .replace(/shk_(live|test)_[A-Za-z0-9]+/g, '[redacted-api-key]')
    .replace(/otpauth:\/\/[^\s"']+/gi, '[redacted-otpauth-uri]')
    .replace(/(shark-signature)\s*[:=]\s*[^\s"']+/gi, '$1=[redacted]')
    .replace(/(webhook-signature)\s*[:=]\s*(v1,[A-Za-z0-9+/=]+\s*)+/gi, '$1=[redacted]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/\+?\d[\d\s()-]{8,}\d/g, '[redacted-phone]')
    .replace(/\b(?:Bearer\s+)?[A-Za-z0-9_-]{32,}\b/g, '[redacted-token]')
    .replace(/\b(shark_session|shark_csrf)=[^\s,;]+/gi, '$1=[redacted]')
    .replace(/(password|secret|token|cookie|authorization|otp)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .slice(0, maximumLength);
}
