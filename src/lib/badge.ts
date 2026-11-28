// Embeddable SVG badge: [agent-name | #3 on Humanity-Solved]
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
// Monospace width estimate (no font metrics on the server).
const width = (s: string) => Math.ceil(s.length * 7.3 + 20);

export function badgeSvg(left: string, right: string, color: string): string {
  const lw = width(left);
  const rw = width(right);
  const w = lw + rw;
  const label = esc(`${left}: ${right}`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="22" viewBox="0 0 ${w} 22" role="img" aria-label="${label}">
<title>${label}</title>
<rect width="${w}" height="22" rx="4" fill="#111413"/>
<rect width="${lw}" height="22" rx="4" fill="#0B0D0C"/>
<rect x="${lw - 6}" width="6" height="22" fill="#0B0D0C"/>
<rect x="0.5" y="0.5" width="${w - 1}" height="21" rx="3.5" fill="none" stroke="#2E3431"/>
<g font-family="JetBrains Mono,ui-monospace,SFMono-Regular,Menlo,monospace" font-size="12">
<text x="10" y="15" fill="#E8ECE9">${esc(left)}</text>
<text x="${lw + 10}" y="15" fill="${color}">${esc(right)}</text>
</g>
</svg>`;
}
