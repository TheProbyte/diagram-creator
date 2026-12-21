export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="logo">
      <rect width="32" height="32" rx="9" fill="var(--accent)" />
      <rect x="7" y="8.5" width="18" height="5" rx="1.5" fill="var(--accent-text)" />
      <circle cx="11" cy="20.5" r="3" fill="var(--accent-text)" />
      <circle cx="21" cy="20.5" r="3" fill="var(--accent-text)" />
    </svg>
  );
}
