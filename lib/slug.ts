// Common Latin letters that don't decompose into an ASCII base and accents.
const LATIN_EQUIVALENTS: Record<string, string> = {
  æ: "ae",
  ð: "d",
  đ: "d",
  ħ: "h",
  ı: "i",
  ł: "l",
  ø: "o",
  œ: "oe",
  ß: "ss",
  þ: "th",
};

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .normalize("NFD")
    .replace(/[^a-z0-9\s-]/g, (char) => LATIN_EQUIVALENTS[char] ?? "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

// Matches every non-empty slug that `slugify` can produce. Rejects crawler
// probes like `/sitemap.xml` or `/wp-login.php` before hitting Convex.
const EVENT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidEventSlug(slug: string): boolean {
  return EVENT_SLUG_PATTERN.test(slug);
}
