import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Checks for addresses track0 must never be made to fetch on someone's
 * behalf (webhooks, SSO discovery): loopback, private networks,
 * link-local (where cloud metadata lives), carrier-grade NAT, multicast
 * and reserved ranges.
 */

function ipv4Number(address: string): number {
  return address
    .split(".")
    .reduce((total, part) => total * 256 + Number(part), 0);
}

const PRIVATE_V4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function isPrivateV4(address: string) {
  const value = ipv4Number(address);
  return PRIVATE_V4.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    const start = ipv4Number(base);
    return value >= start && value < start + size;
  });
}

const MAPPED_V4 = /^::ffff:(?<v4>\d+\.\d+\.\d+\.\d+)$/iu;

/**
 * Loopback, private, link-local (cloud metadata lives there), carrier-grade
 * NAT, multicast and reserved addresses: places a webhook shouldn't reach.
 */
export function isPrivateAddress(address: string): boolean {
  const lower = address.toLowerCase();
  const mapped = MAPPED_V4.exec(lower)?.groups?.v4;
  if (mapped) {
    return isPrivateV4(mapped);
  }
  if (isIP(lower) === 4) {
    return isPrivateV4(lower);
  }
  return (
    lower === "::" ||
    lower === "::1" ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe8") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb") ||
    lower.startsWith("ff")
  );
}

const BRACKETS = /^\[|\]$/gu;

/**
 * True when a host name, or every address it resolves to, is public. A
 * name that resolves to nothing, or to any private address, isn't.
 */
export async function isPublicHost(hostname: string): Promise<boolean> {
  const host = hostname.replace(BRACKETS, "");
  const addresses = isIP(host)
    ? [host]
    : (await lookup(host, { all: true }).catch(() => [])).map(
        (entry) => entry.address
      );
  return addresses.length > 0 && !addresses.some(isPrivateAddress);
}
