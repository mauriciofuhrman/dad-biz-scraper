import * as cheerio from "cheerio";

export interface ScanResult {
  emails: string[];
  phones: string[];
  contactPageUrl: string;
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE =
  /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g;

const FALSE_POSITIVE_DOMAINS = [
  "example.com",
  "wixpress.com",
  "sentry.io",
  "schema.org",
  "googleapis.com",
  "w3.org",
  "facebook.com",
  "twitter.com",
  "instagram.com",
  "youtube.com",
];

// Domains that should not be scanned — they never contain useful contact info
// and their HTML is full of numeric IDs that trigger false positive phone matches
const SKIP_SCAN_DOMAINS = [
  "instagram.com",
  "facebook.com",
  "twitter.com",
  "x.com",
  "youtube.com",
  "tiktok.com",
  "linkedin.com",
  "yelp.com",
  "pinterest.com",
];

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"];

const CONTACT_PATH_RE = /\/(contact|contact-us|about|about-us)(\/|$|\?|#)/i;

const USER_AGENT =
  "LocalBusinessFinder/1.0 (personal research tool; contact info lookup)";

const MAX_BODY_SIZE = 1_000_000; // 1MB

export function createLimiter(concurrency: number) {
  let active = 0;
  const queue: Array<() => void> = [];

  function next() {
    if (queue.length > 0 && active < concurrency) {
      active++;
      const resolve = queue.shift()!;
      resolve();
    }
  }

  return async function limit<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= concurrency) {
      await new Promise<void>((resolve) => {
        queue.push(resolve);
      });
    } else {
      active++;
    }
    try {
      return await fn();
    } finally {
      active--;
      next();
    }
  };
}

async function fetchPage(
  url: string,
  timeoutMs: number
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": USER_AGENT },
      redirect: "follow",
    });

    if (!res.ok) return null;

    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html")) return null;

    // Read up to MAX_BODY_SIZE
    const reader = res.body?.getReader();
    if (!reader) return null;

    const chunks: Uint8Array[] = [];
    let totalSize = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      totalSize += value.length;
      if (totalSize > MAX_BODY_SIZE) break;
    }

    reader.cancel();
    const decoder = new TextDecoder();
    return chunks.map((c) => decoder.decode(c, { stream: true })).join("");
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isValidEmail(email: string): boolean {
  const lower = email.toLowerCase();
  if (FALSE_POSITIVE_DOMAINS.some((d) => lower.endsWith("@" + d))) return false;
  if (IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return false;
  if (lower.includes("..")) return false;
  return true;
}

function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  // Handle US numbers (10 or 11 digits starting with 1)
  const d = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (d.length === 10) {
    return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  }
  return raw.trim();
}

function extractEmails(html: string, $: cheerio.CheerioAPI): string[] {
  const emails = new Set<string>();

  // From mailto: links
  $('a[href^="mailto:"]').each((_, el) => {
    const href = $(el).attr("href") ?? "";
    const addr = href.replace(/^mailto:/i, "").split("?")[0].trim();
    if (addr && EMAIL_RE.test(addr)) {
      emails.add(addr.toLowerCase());
    }
    EMAIL_RE.lastIndex = 0;
  });

  // From body text
  const matches = html.match(EMAIL_RE) ?? [];
  for (const m of matches) {
    emails.add(m.toLowerCase());
  }

  return [...emails].filter(isValidEmail);
}

function extractPhones(html: string, $: cheerio.CheerioAPI): string[] {
  const phones = new Set<string>();

  // From tel: links (highest confidence)
  $('a[href^="tel:"]').each((_, el) => {
    const href = $(el).attr("href") ?? "";
    const num = href.replace(/^tel:/i, "").trim();
    if (num) {
      phones.add(normalizePhone(num));
    }
  });

  // From visible body text only — remove script/style to avoid matching numeric IDs
  const $clone = $.root().clone();
  $clone.find("script, style, noscript").remove();
  const textContent = $clone.find("body").text();
  const matches = textContent.match(PHONE_RE) ?? [];
  for (const m of matches) {
    const normalized = normalizePhone(m);
    const digits = normalized.replace(/\D/g, "");
    // Must be 10 digits and have a valid US area code (2-9 as first digit)
    if (digits.length === 10 && digits[0] >= "2") {
      phones.add(normalized);
    }
  }

  // Cap at 10 to avoid noise — a real business won't have more than a few numbers
  return [...phones].slice(0, 10);
}

function findContactPageUrl(
  $: cheerio.CheerioAPI,
  baseUrl: string
): string {
  let contactHref = "";

  $("a[href]").each((_, el) => {
    if (contactHref) return;
    const href = $(el).attr("href") ?? "";
    if (CONTACT_PATH_RE.test(href)) {
      contactHref = href;
      return false; // break
    }
  });

  if (!contactHref) return "";

  try {
    return new URL(contactHref, baseUrl).href;
  } catch {
    return "";
  }
}

export async function scanWebsite(
  url: string,
  timeoutMs?: number
): Promise<ScanResult> {
  const timeout = timeoutMs ?? parseInt(process.env.APP_WEBSITE_TIMEOUT_MS ?? "5000", 10);
  const empty: ScanResult = { emails: [], phones: [], contactPageUrl: "" };

  // Normalize URL
  let normalizedUrl = url;
  if (!normalizedUrl.startsWith("http")) {
    normalizedUrl = "https://" + normalizedUrl;
  }

  // Skip social media / known-noisy domains
  try {
    const hostname = new URL(normalizedUrl).hostname.toLowerCase();
    if (SKIP_SCAN_DOMAINS.some((d) => hostname === d || hostname.endsWith("." + d))) {
      return empty;
    }
  } catch {
    return empty;
  }

  // Fetch homepage
  const homeHtml = await fetchPage(normalizedUrl, timeout);
  if (!homeHtml) return empty;

  const $home = cheerio.load(homeHtml);
  const allEmails = new Set(extractEmails(homeHtml, $home));
  const allPhones = new Set(extractPhones(homeHtml, $home));

  // Find and fetch contact page
  const contactPageUrl = findContactPageUrl($home, normalizedUrl);

  if (contactPageUrl) {
    const contactHtml = await fetchPage(contactPageUrl, timeout);
    if (contactHtml) {
      const $contact = cheerio.load(contactHtml);
      for (const e of extractEmails(contactHtml, $contact)) allEmails.add(e);
      for (const p of extractPhones(contactHtml, $contact)) allPhones.add(p);
    }
  }

  return {
    emails: [...allEmails],
    phones: [...allPhones],
    contactPageUrl,
  };
}
