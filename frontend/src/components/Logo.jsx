// HastaVani logo: an open hand with sound waves. Pure SVG, no image file needed.
export default function Logo({ size = 36 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" role="img" aria-label="HastaVani" focusable="false">
      <rect width="48" height="48" rx="13" fill="#2b2a6e" />
      <path d="M17 31V19.5a2 2 0 0 1 4 0V25m0-8.5a2 2 0 0 1 4 0V25m0-6a2 2 0 0 1 4 0V26m0-4a2 2 0 0 1 4 0v8.5c0 4.5-3.2 8-8 8h-1.5c-3 0-4.7-1.4-6.2-3.6L13 28.5a2 2 0 0 1 3.3-2.2L17 27.4"
        fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M36 11.5a8 8 0 0 1 0 8" fill="none" stroke="#f4b400" strokeWidth="2" strokeLinecap="round" />
      <path d="M40 8.5a12 12 0 0 1 0 14" fill="none" stroke="#f2882b" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
