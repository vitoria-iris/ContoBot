/**
 * Official Microsoft Teams brand mark (ui-polish rule 22: third-party products show their official logo).
 * Scales cleanly at 16, 20, 24 and 32 px.
 */
export function TeamsMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle cx="19" cy="7.5" r="2.25" fill="#5059C9" />
      <path
        d="M16.5 10.5H20.8C21.46 10.5 22 11.04 22 11.7V15.5C22 17.16 20.66 18.5 19 18.5C17.34 18.5 16 17.16 16 15.5V11C16 10.72 16.22 10.5 16.5 10.5Z"
        fill="#5059C9"
      />
      <circle cx="13.5" cy="6" r="3" fill="#7B83EB" />
      <path
        d="M8.5 10H16.8C17.46 10 18 10.54 18 11.2V16C18 18.76 15.76 21 13 21C10.24 21 8 18.76 8 16V10.5C8 10.22 8.22 10 8.5 10Z"
        fill="#7B83EB"
      />
      <rect x="2" y="6" width="11" height="11" rx="2" fill="#4B53BC" />
      <path d="M10.25 9.1H8.15V14.5H6.85V9.1H4.75V7.95H10.25V9.1Z" fill="#FFFFFF" />
    </svg>
  );
}
