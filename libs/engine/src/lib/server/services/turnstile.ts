/**
 * Turnstile Server-Side Verification (Shade)
 *
 * Validates Turnstile tokens with Cloudflare's siteverify endpoint.
 * Part of Grove's Shade AI protection system.
 */

const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface TurnstileVerifyResult {
  success: boolean;
  challenge_ts?: string;
  hostname?: string;
  "error-codes"?: string[];
  action?: string;
  cdata?: string;
}

export interface TurnstileVerifyOptions {
  /** The Turnstile token from the client */
  token: string;
  /** The secret key from Cloudflare Dashboard */
  secretKey: string;
  /** Optional: The user's IP address for additional validation */
  remoteip?: string;
}

/**
 * Verify a Turnstile token server-side
 *
 * @example
 * const result = await verifyTurnstileToken({
 *   token: formData.get('cf-turnstile-response'),
 *   secretKey: platform.env.TURNSTILE_SECRET_KEY,
 *   remoteip: request.headers.get('CF-Connecting-IP')
 * });
 *
 * if (!result.success) {
 *   throw error(403, 'Human verification failed');
 * }
 */
export async function verifyTurnstileToken(
  options: TurnstileVerifyOptions,
): Promise<TurnstileVerifyResult> {
  const { token, secretKey, remoteip } = options;

  if (!token) {
    return {
      success: false,
      "error-codes": ["missing-input-response"],
    };
  }

  if (!secretKey) {
    console.error("Turnstile: Missing secret key");
    return {
      success: false,
      "error-codes": ["missing-input-secret"],
    };
  }

  const formData = new FormData();
  formData.append("secret", secretKey);
  formData.append("response", token);

  if (remoteip) {
    formData.append("remoteip", remoteip);
  }

  try {
    const response = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      body: formData,
    });

    if (!response.ok) {
      console.error("Turnstile: Verification request failed", response.status);
      return {
        success: false,
        "error-codes": ["request-failed"],
      };
    }

    const result: TurnstileVerifyResult = await response.json();
    return result;
  } catch (err) {
    console.error("Turnstile: Verification error", err);
    return {
      success: false,
      "error-codes": ["network-error"],
    };
  }
}

/**
 * Cookie name for tracking Turnstile verification status
 */
export const TURNSTILE_COOKIE_NAME = "grove_verified";

/**
 * Where the shared verification cookie lives, so a human who solves one
 * challenge is trusted by every Grove app (plant, login, aspen).
 */
export const TURNSTILE_COOKIE_DOMAIN = ".grove.place";

/**
 * Cookie max age (30 days in seconds)
 */
export const TURNSTILE_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

/**
 * Create the verification cookie value (signed timestamp)
 * Format: timestamp:signature
 * Uses HMAC-SHA256 for cryptographically secure signing
 */
export async function createVerificationCookie(
  secretKey: string,
): Promise<string> {
  const timestamp = Date.now().toString();
  const signature = await signCookie(timestamp, secretKey);
  return `${timestamp}:${signature}`;
}

/**
 * Undo the percent-encoding some writers add to the cookie value.
 *
 * The cookie is stored two ways: a hand-built `Set-Cookie` header keeps
 * `timestamp:signature` verbatim, while anything that goes through SvelteKit's
 * `cookies.set()` percent-encodes the colon as `%3A`. SvelteKit's `cookies.get()`
 * decodes that on the way back in, but the raw `Cookie:` header a hooks file
 * reads does not — so the same cookie passed in one place and failed in the
 * other, and /verify bounced the visitor back to a page that bounced them
 * right back to /verify (#1997). Accept both forms here, so a reader can never
 * disagree with a writer.
 */
function decodeCookieValue(cookie: string): string {
  if (!cookie.includes("%")) return cookie;
  try {
    return decodeURIComponent(cookie);
  } catch {
    // Malformed escaping is not a credential; hand it on unchanged and let the
    // signature check reject it.
    return cookie;
  }
}

/** Anything with SvelteKit's `cookies.set` — keeps this service free of a kit import. */
interface CookieWriter {
  set(
    name: string,
    value: string,
    options: ReturnType<typeof getVerificationCookieOptions>,
  ): void;
}

/**
 * Write the shared verification cookie.
 *
 * The one place a passed human check becomes a cookie. Plant and aspen used to
 * build this themselves and drifted — one percent-encoded the value, the other
 * did not — so keep both on this door (#1997).
 */
export async function writeVerificationCookie(
  cookies: CookieWriter,
  secretKey: string,
): Promise<void> {
  const value = await createVerificationCookie(secretKey);
  cookies.set(
    TURNSTILE_COOKIE_NAME,
    value,
    getVerificationCookieOptions(TURNSTILE_COOKIE_DOMAIN),
  );
}

/**
 * Validate a verification cookie
 * Returns true if valid and not expired
 * Uses HMAC-SHA256 for cryptographically secure verification
 */
export async function validateVerificationCookie(
  cookie: string | undefined,
  secretKey: string,
  maxAgeMs: number = TURNSTILE_COOKIE_MAX_AGE * 1000,
): Promise<boolean> {
  if (!cookie) return false;

  const parts = decodeCookieValue(cookie).split(":");
  if (parts.length !== 2) return false;

  const [timestamp, signature] = parts;
  const timestampNum = parseInt(timestamp, 10);

  if (isNaN(timestampNum)) return false;

  // Check expiration
  if (Date.now() - timestampNum > maxAgeMs) return false;

  // Verify signature
  return await verifyCookie(timestamp, signature, secretKey);
}

/**
 * Sign a value using HMAC-SHA256 for secure cookie signing
 * Uses Web Crypto API for cryptographically secure signing
 */
async function signCookie(value: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(value),
  );
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Verify a signed cookie value using HMAC-SHA256
 * Returns true if the signature matches
 */
async function verifyCookie(
  value: string,
  signature: string,
  secret: string,
): Promise<boolean> {
  const expectedSignature = await signCookie(value, secret);
  return signature === expectedSignature;
}

/**
 * Get cookie options for the verification cookie
 */
export function getVerificationCookieOptions(domain?: string) {
  return {
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "lax" as const,
    maxAge: TURNSTILE_COOKIE_MAX_AGE,
    // Set domain to .grove.place to work across subdomains
    ...(domain ? { domain } : {}),
  };
}
