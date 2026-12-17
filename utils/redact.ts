/**
 * Removes personal data and secrets from text before it is logged or traced:
 * emails, phone numbers (Indian +91 and international), API and GitHub
 * tokens, bearer tokens and JWTs, and secrets carried in URLs.
 *
 * Patterns lean towards catching too much: a lost digit string in a log is
 * cheap, a leaked visitor phone number or key is not. REDACT=off disables it
 * (for local debugging only).
 */

export const REDACTED = "[REDACTED]";

type Rule = { name: string; pattern: RegExp; replace: string | ((match: string, ...groups: string[]) => string) };

/** Query parameters whose value is a secret. */
const SECRET_PARAMS =
  "access_token|refresh_token|id_token|token|api_key|apikey|api-key|key|secret|client_secret|password|passwd|pwd|auth|signature|sig|code|session|sessionid";

const RULES: Rule[] = [
  // Secrets inside URLs first, so the URL rules see them before the token rules.
  {
    name: "url-userinfo",
    // https://user:pass@host → https://[REDACTED]@host
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi,
    replace: (_m, scheme: string) => `${scheme}${REDACTED}@`,
  },
  {
    name: "url-secret-param",
    pattern: new RegExp(`([?&#](?:${SECRET_PARAMS})=)[^&#\\s"'<>]+`, "gi"),
    replace: (_m, prefix: string) => `${prefix}${REDACTED}`,
  },
  {
    name: "bearer",
    pattern: /\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{16,}/g,
    replace: (_m, kind: string) => `${kind} ${REDACTED}`,
  },
  {
    name: "jwt",
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
    replace: REDACTED,
  },
  {
    name: "github-token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g,
    replace: REDACTED,
  },
  {
    name: "api-key",
    // Anthropic / OpenAI (sk-…), Groq (gsk_…), Google (AIza…), Slack (xox?-…),
    // AWS access keys (AKIA…), Hugging Face (hf_…), Stripe (sk_live_/rk_live_).
    pattern:
      /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|gsk_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|hf_[A-Za-z0-9]{30,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,})\b/g,
    replace: REDACTED,
  },
  {
    name: "email",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replace: "[EMAIL]",
  },
  {
    name: "phone-in",
    // Indian mobiles: +91 / 91 / 0 prefix optional, 10 digits starting 6-9,
    // with optional space or dash after the prefix and in the middle.
    pattern: /(?<![\w+-])(?:(?:\+|00)?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?![\w-])/g,
    replace: "[PHONE]",
  },
  {
    name: "phone-intl",
    // +<country code> then 6–14 more digits, spaces/dashes/brackets allowed.
    pattern: /(?<![\w+])\+\d{1,3}[\s-]?(?:\(?\d{1,4}\)?[\s-]?){2,5}\d{2,4}(?![\w-])/g,
    replace: "[PHONE]",
  },
];

const PERSONAL_RULES = new Set(["email", "phone-in", "phone-intl"]);

/**
 * `personal: false` keeps emails and phone numbers and removes only secrets
 * (for answers to the owner, who may see their own contact details).
 */
export function redact(text: string, { personal = true }: { personal?: boolean } = {}): string {
  if (!text || process.env.REDACT === "off") return text;
  let out = text;
  for (const rule of RULES) {
    if (!personal && PERSONAL_RULES.has(rule.name)) continue;
    out = typeof rule.replace === "string"
      ? out.replace(rule.pattern, rule.replace)
      : out.replace(rule.pattern, rule.replace as (m: string, ...g: string[]) => string);
  }
  return out;
}

/** Redacts every string inside a value (for log metadata and errors). */
export function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redact(value);
  if (value instanceof Error) {
    const copy = new Error(redact(value.message));
    copy.name = value.name;
    copy.stack = value.stack ? redact(value.stack) : undefined;
    return copy;
  }
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactValue(v)]));
  }
  return value;
}
