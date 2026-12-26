/**
 * Browser clients that may drive this server. A request without an Origin is a
 * native client and always allowed.
 *
 * The list guards against foreign pages, it is not the sign-in: /mcp reads
 * only the Authorization header, never a cookie, so a listed origin gains no
 * rights by itself. Exact hosts, wildcards only for domains of one operator.
 */
const ALLOWED_HOSTS: readonly RegExp[] = [
  /^(?:www\.|platform\.)?claude\.(?:ai|com)$/,
  /^(?:www\.)?chatgpt\.com$/, /^chat\.openai\.com$/,
  /^(?:www\.)?grok\.com$/, /^(?:www\.|console\.)?x\.ai$/,
  /^(?:[a-z0-9-]+\.)?cursor\.(?:com|sh)$/,
  /^(?:insiders\.)?vscode\.dev$/,
  /^(?:[a-z0-9-]+\.)?studiomeyer\.(?:academy|io)$/,
];

export function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  let url: URL;
  try { url = new URL(origin); } catch { return false; }
  // An Origin header is scheme, host and port. Anything else is not from a browser.
  if (url.origin !== origin) return false;
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return url.protocol === "http:" || url.protocol === "https:";
  return url.protocol === "https:" && url.port === "" && ALLOWED_HOSTS.some(host => host.test(url.hostname));
}
/** Discovery documents are public and carry no personal data, so any page may read them. */
export function isPublicDocument(pathname: string): boolean {
  return pathname.startsWith("/.well-known/") || pathname === "/health";
}
