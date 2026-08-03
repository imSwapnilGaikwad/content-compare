import dns from 'node:dns/promises';
import ipaddr from 'ipaddr.js';

/**
 * URL validation to prevent SSRF against internal/private IP ranges
 * (BRD NFR: Security). Only public http/https URLs are permitted.
 */

export class UrlValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UrlValidationError';
  }
}

function isPublicAddress(ip) {
  try {
    const addr = ipaddr.parse(ip);
    const range = addr.range();
    // ipaddr.js classifies public addresses as 'unicast'. Everything else
    // (loopback, private, linkLocal, uniqueLocal, reserved, etc.) is rejected.
    return range === 'unicast';
  } catch {
    return false;
  }
}

/**
 * Validate a user-supplied URL and confirm it resolves only to public IPs.
 * @param {string} rawUrl
 * @returns {Promise<URL>} the parsed URL
 */
export async function assertSafeUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UrlValidationError('Invalid URL. Please enter a full URL including http(s)://');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UrlValidationError('Only http and https URLs are supported.');
  }

  const hostname = url.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new UrlValidationError('Refusing to fetch localhost.');
  }

  // If the host is already a literal IP, check it directly.
  if (ipaddr.isValid(hostname)) {
    if (!isPublicAddress(hostname)) {
      throw new UrlValidationError('Refusing to fetch a private/internal IP address.');
    }
    return url;
  }

  // Otherwise resolve DNS and ensure every resolved address is public.
  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true });
  } catch {
    throw new UrlValidationError(`Could not resolve host: ${hostname}`);
  }

  if (!addresses.length) {
    throw new UrlValidationError(`Could not resolve host: ${hostname}`);
  }

  for (const { address } of addresses) {
    if (!isPublicAddress(address)) {
      throw new UrlValidationError('Refusing to fetch a host that resolves to a private/internal IP address.');
    }
  }

  return url;
}
