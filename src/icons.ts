// Line icons from the Claude Design file (24×24 grid, stroke based).

const line = (d: string, size = 17, stroke = "currentColor", width = 1.6) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const P = {
  logo: '<rect x="4" y="3" width="13" height="18" rx="2.5"/><path d="M10 12h10M17 9l3 3-3 3"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4h4"/><path d="M12 8v4l3 2"/>',
  shield: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6z"/><path d="M9 12l2 2 4-4"/>',
  sliders: '<path d="M5 7h9M18 7h1M5 17h3M12 17h7"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.4M12 17h.01"/>',
  bolt: '<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  key: '<circle cx="8" cy="15" r="3.5"/><path d="M10.5 12.5L19 4M16 7l2.5 2.5"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  mesh: '<circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="6" r="2.2"/><circle cx="12" cy="18" r="2.2"/><path d="M7.6 7.6l3.2 8.2M16.4 7.6l-3.2 8.2M8.2 6h7.6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  power: '<path d="M12 3v8"/><path d="M6.3 7.3a8 8 0 1 0 11.4 0"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4h-4"/>',
  window: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18"/>',
  warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
};

export const icon = (name: keyof typeof P, size = 17, stroke = "currentColor", width = 1.6) =>
  line(P[name], size, stroke, width);

export const windowsLogo =
  '<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="2" width="9" height="9" fill="#8a8c91"/><rect x="13" y="2" width="9" height="9" fill="#8a8c91"/><rect x="2" y="13" width="9" height="9" fill="#8a8c91"/><rect x="13" y="13" width="9" height="9" fill="#8a8c91"/></svg>';

export const monitorArt = `
<svg class="monitor" width="340" height="252" viewBox="0 0 340 252" aria-hidden="true">
  <defs>
    <linearGradient id="wp" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0a1a3f"/><stop offset="1" stop-color="#06102a"/></linearGradient>
    <radialGradient id="w1" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#58acf1"/><stop offset=".6" stop-color="#216ee1"/><stop offset="1" stop-color="#2047a6" stop-opacity="0"/></radialGradient>
    <radialGradient id="w2" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#8fc8ff"/><stop offset=".55" stop-color="#3b82f6"/><stop offset="1" stop-color="#1d4ed8" stop-opacity="0"/></radialGradient>
    <linearGradient id="st" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2a2b2f"/><stop offset=".5" stop-color="#4a4c52"/><stop offset="1" stop-color="#2a2b2f"/></linearGradient>
    <clipPath id="scr"><rect x="14" y="12" width="312" height="176" rx="4"/></clipPath>
  </defs>
  <rect x="6" y="4" width="328" height="192" rx="10" fill="#0c0d0f" stroke="#3a3c41" stroke-width="1.5"/>
  <g clip-path="url(#scr)">
    <rect x="14" y="12" width="312" height="176" fill="url(#wp)"/>
    <ellipse cx="200" cy="150" rx="140" ry="95" fill="url(#w1)" opacity=".95"/>
    <ellipse cx="250" cy="120" rx="95" ry="70" fill="url(#w2)" opacity=".85"/>
    <ellipse cx="150" cy="175" rx="110" ry="55" fill="url(#w2)" opacity=".55"/>
    <rect x="14" y="174" width="312" height="14" fill="#0f1523" opacity=".92"/>
    <rect x="150" y="177" width="8" height="8" rx="2" fill="#58acf1"/><rect x="162" y="177" width="8" height="8" rx="2" fill="#8a8c91"/><rect x="174" y="177" width="8" height="8" rx="2" fill="#8a8c91"/><rect x="186" y="177" width="8" height="8" rx="2" fill="#8a8c91"/>
  </g>
  <path d="M150 196h40l6 40h-52z" fill="url(#st)"/>
  <rect x="110" y="234" width="120" height="6" rx="3" fill="url(#st)"/>
  <ellipse cx="170" cy="246" rx="96" ry="4" fill="#000" opacity=".5"/>
</svg>`;

export const wallpaper = `
<svg class="wall" viewBox="0 0 1440 864" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
  <defs>
    <linearGradient id="dw" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0a1a3f"/><stop offset="1" stop-color="#06102a"/></linearGradient>
    <radialGradient id="d1" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#58acf1"/><stop offset=".6" stop-color="#216ee1"/><stop offset="1" stop-color="#2047a6" stop-opacity="0"/></radialGradient>
    <radialGradient id="d2" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#8fc8ff"/><stop offset=".55" stop-color="#3b82f6"/><stop offset="1" stop-color="#1d4ed8" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="1440" height="864" fill="url(#dw)"/>
  <ellipse cx="900" cy="640" rx="640" ry="420" fill="url(#d1)" opacity=".9"/>
  <ellipse cx="1120" cy="480" rx="420" ry="300" fill="url(#d2)" opacity=".8"/>
  <ellipse cx="640" cy="760" rx="520" ry="240" fill="url(#d2)" opacity=".5"/>
</svg>`;
