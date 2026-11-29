// Collapses an IP address to the network one subscriber typically controls, so a single person
// can't look like many reporters by cycling addresses (BB-05):
//   IPv4 -> /24, IPv6 -> /64 (IPv4-mapped IPv6 is treated as IPv4).

function expandIpv6(ip: string): number[] | null {
  const [head, tail, ...rest] = ip.split("::");
  if (rest.length) return null;
  const part = (s: string | undefined) => (s ? s.split(":") : []);
  let left = part(head);
  let right = part(tail);
  // An embedded IPv4 tail (e.g. ::ffff:1.2.3.4) is handled by the caller.
  if ([...left, ...right].some((h) => !/^[0-9a-f]{1,4}$/i.test(h))) return null;
  if (tail === undefined) {
    if (left.length !== 8) return null;
    right = [];
  } else if (left.length + right.length > 7) {
    return null;
  }
  const zeros = Array(8 - left.length - right.length).fill("0");
  left = [...left, ...(tail === undefined ? [] : zeros), ...right];
  return left.map((h) => parseInt(h, 16));
}

export function ipNetwork(raw: string): string {
  let ip = raw.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const mapped = /^(?:0{0,4}:){0,5}(?:0{0,4}:)?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip) ?? /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) ip = mapped[1]!;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const octets = v4.slice(1, 4).map(Number);
    if (octets.every((o) => o <= 255) && Number(v4[4]) <= 255) return `${octets.join(".")}.0/24`;
    return ip;
  }
  if (ip.includes(":")) {
    const groups = expandIpv6(ip);
    if (groups) return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
  }
  return ip || "unknown";
}
