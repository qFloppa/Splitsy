// Inline SVGs for brands and protocol marks — crisp at any size, tintable via
// currentColor, zero raster blur. Lucide covers email + wallet at call sites.
// Discord path matches HomeClient's.

export function XIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" fill="currentColor" height={size} viewBox="0 0 24 24" width={size}>
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

export function DiscordIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" fill="currentColor" height={size} viewBox="0 0 127.14 96.36" width={size}>
      <path d="M107.7 8.07A105.15 105.15 0 0 0 81.47 0a72.06 72.06 0 0 0-3.36 6.83 97.68 97.68 0 0 0-29.11 0A72.37 72.37 0 0 0 45.64 0a105.89 105.89 0 0 0-26.25 8.09C2.79 32.65-1.71 56.6.54 80.21a105.73 105.73 0 0 0 32.17 16.15 77.7 77.7 0 0 0 6.89-11.11 68.42 68.42 0 0 1-10.85-5.18c.91-.66 1.8-1.34 2.66-2a75.57 75.57 0 0 0 64.32 0c.87.71 1.76 1.39 2.66 2a68.68 68.68 0 0 1-10.87 5.19 77 77 0 0 0 6.89 11.1 105.25 105.25 0 0 0 32.19-16.14c2.64-27.38-4.51-51.11-18.9-72.15ZM42.45 65.69C36.18 65.69 31 60 31 53s5-12.74 11.43-12.74S54 46 53.89 53s-5.05 12.69-11.44 12.69Zm42.24 0C78.41 65.69 73.25 60 73.25 53s5-12.74 11.44-12.74S96.23 46 96.12 53s-5.04 12.69-11.43 12.69Z" />
    </svg>
  );
}

/** Base geometric square-cut circle mark. */
export function BaseIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" fill="currentColor" height={size} viewBox="0 0 24 24" width={size}>
      <path d="M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2Zm0 17.5a7.5 7.5 0 0 1-7.434-6.5H13.5v-2H4.566A7.501 7.501 0 1 1 12 19.5Z" />
    </svg>
  );
}

/** Arc geometric arch mark. */
export function ArcIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" fill="none" height={size} stroke="currentColor" strokeWidth="2.1" viewBox="0 0 24 24" width={size}>
      <path d="M4 18a8 8 0 0 1 16 0" strokeLinecap="round" />
      <path d="M8.5 18a3.5 3.5 0 0 1 7 0" strokeLinecap="round" />
      <circle cx="12" cy="18" fill="currentColor" r="1.2" stroke="none" />
    </svg>
  );
}

/** Coinbase C-ring mark. */
export function CoinbaseIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" fill="currentColor" height={size} viewBox="0 0 24 24" width={size}>
      <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 15.2a5.2 5.2 0 1 1 4.86-7.05h-3.1a2.4 2.4 0 1 0 0 3.7h3.1A5.2 5.2 0 0 1 12 17.2Z" />
    </svg>
  );
}

/** Circle concentric-ring mark. */
export function CircleIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" fill="none" height={size} stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" width={size}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4" />
    </svg>
  );
}

/** Privy dual-dot / key mark. */
export function PrivyIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" fill="currentColor" height={size} viewBox="0 0 24 24" width={size}>
      <circle cx="9" cy="12" r="5" />
      <circle cx="17.5" cy="12" fillOpacity="0.45" r="3" />
    </svg>
  );
}

/** Ethereum / ERC standard octahedron mark. */
export function ErcIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" fill="currentColor" height={size} viewBox="0 0 24 24" width={size}>
      <path d="M12 2 5.5 12.2 12 16l6.5-3.8L12 2Zm0 15.6L5.5 13.8 12 22l6.5-8.2-6.5 3.8Z" />
    </svg>
  );
}
