function getTeamCode(team) {
  if (!team) return null;
  const raw =
    typeof team === 'string'
      ? team
      : `${team.shortName || ''} ${team.name || ''}`;
  const upper = raw.toUpperCase().trim();
  if (/\bIND\b|\bINDIA\b/.test(upper)) return 'IND';
  if (/\bAUS\b|\bAUSTRALIA\b/.test(upper)) return 'AUS';
  if (/\bPAK\b|\bPAKISTAN\b/.test(upper)) return 'PAK';
  return null;
}

export default function TeamFlag({ team, size = 'sm', className = '' }) {
  const code = getTeamCode(team);
  if (!code) return null;

  const width = size === 'xs' ? 14 : 18;
  const height = size === 'xs' ? 10 : 12;

  if (code === 'IND') {
    return (
      <svg
        width={width}
        height={height}
        viewBox="0 0 18 12"
        className={`inline-block shrink-0 rounded-[2px] ${className}`}
        style={{ boxShadow: '0 0 0 1px rgba(255, 255, 255, 0.18)' }}
        aria-hidden="true"
      >
        <rect width="18" height="4" y="0" fill="#FF9933" />
        <rect width="18" height="4" y="4" fill="#FFFFFF" />
        <rect width="18" height="4" y="8" fill="#138808" />
        <circle cx="9" cy="6" r="1.45" fill="none" stroke="#000080" strokeWidth="0.55" />
        <circle cx="9" cy="6" r="0.35" fill="#000080" />
      </svg>
    );
  }

  if (code === 'AUS') {
    return (
      <svg
        width={width}
        height={height}
        viewBox="0 0 18 12"
        className={`inline-block shrink-0 rounded-[2px] ${className}`}
        style={{ boxShadow: '0 0 0 1px rgba(255, 255, 255, 0.18)' }}
        aria-hidden="true"
      >
        <rect width="18" height="12" fill="#012169" />
        {/* Union Jack canton */}
        <path d="M0 0 L9 6 M9 0 L0 6" stroke="#FFFFFF" strokeWidth="1.2" />
        <path d="M0 0 L9 6 M9 0 L0 6" stroke="#C8102E" strokeWidth="0.6" />
        <path d="M4.5 0 V6 M0 3 H9" stroke="#FFFFFF" strokeWidth="1.9" />
        <path d="M4.5 0 V6 M0 3 H9" stroke="#C8102E" strokeWidth="1.1" />
        {/* Commonwealth & Southern Cross stars */}
        <circle cx="4.5" cy="9.2" r="1.05" fill="#FFFFFF" />
        <circle cx="13.5" cy="2.6" r="0.6" fill="#FFFFFF" />
        <circle cx="15.8" cy="5.0" r="0.55" fill="#FFFFFF" />
        <circle cx="11.5" cy="5.6" r="0.55" fill="#FFFFFF" />
        <circle cx="13.6" cy="9.4" r="0.6" fill="#FFFFFF" />
        <circle cx="14.9" cy="6.9" r="0.38" fill="#FFFFFF" />
      </svg>
    );
  }

  if (code === 'PAK') {
    return (
      <svg
        width={width}
        height={height}
        viewBox="0 0 18 12"
        className={`inline-block shrink-0 rounded-[2px] ${className}`}
        style={{ boxShadow: '0 0 0 1px rgba(255, 255, 255, 0.18)' }}
        aria-hidden="true"
      >
        <rect width="18" height="12" fill="#01411C" />
        <rect width="4.5" height="12" fill="#FFFFFF" />
        {/* Crescent */}
        <circle cx="11.4" cy="6" r="3.1" fill="#FFFFFF" />
        <circle cx="12.35" cy="5.45" r="2.6" fill="#01411C" />
        {/* Five-point star */}
        <polygon
          points="13.4,3.45 13.7,4.35 14.65,4.35 13.9,4.9 14.2,5.8 13.4,5.25 12.6,5.8 12.9,4.9 12.15,4.35 13.1,4.35"
          fill="#FFFFFF"
        />
      </svg>
    );
  }

  return null;
}
