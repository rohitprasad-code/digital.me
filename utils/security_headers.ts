/**
 * Browser rules sent with every page. The owner's token sits in the browser's
 * localStorage, so the page may only talk to this site: a script that got in
 * couldn't fetch() the token out to another one.
 *
 * Next.js puts small inline scripts in its pages, so inline scripts stay
 * allowed. The development server also needs eval and a websocket, so the
 * content policy and HTTPS rule are sent in production only.
 */
const CONTENT_POLICY = [
  "default-src 'self'",
  // Cloudflare adds its visitor-stats script to pages it serves. The script
  // reports to this site's own /cdn-cgi/rum, so connect-src needs no exception.
  "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export function securityHeaders(production: boolean): { key: string; value: string }[] {
  const headers = [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // The microphone is for voice questions.
    { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self)" },
  ];
  if (!production) return headers;
  return [
    ...headers,
    { key: "Content-Security-Policy", value: CONTENT_POLICY },
    // Browsers ignore this one over plain HTTP, so localhost keeps working.
    { key: "Strict-Transport-Security", value: "max-age=31536000" },
  ];
}
