export default function WinProbBar({ winProbability }) {
  if (
    !winProbability ||
    typeof winProbability.homePct !== 'number' ||
    typeof winProbability.awayPct !== 'number'
  ) {
    return null;
  }

  const { homeTeam, awayTeam, homePct, awayPct, label, isFinal } = winProbability;

  return (
    <section
      className="kb-surface-card px-[var(--kb-space-4)] py-[var(--kb-space-3)] space-y-2"
      aria-label={`Win probability: ${homeTeam} ${homePct}%, ${awayTeam} ${awayPct}%`}
    >
      <div className="flex items-center justify-between gap-2 text-xs font-semibold">
        <span
          className="inline-flex items-center gap-1.5 min-w-0 truncate"
          style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
        >
          <span
            className="inline-block w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: 'var(--kb-accent-blue)' }}
            aria-hidden="true"
          />
          <span className="truncate">{homeTeam}</span>
          <span style={{ color: '#93c5fd' }}>{homePct}%</span>
        </span>

        <span
          className="text-[10px] font-bold uppercase tracking-wider shrink-0"
          style={{ color: isFinal ? 'var(--kb-text)' : 'var(--kb-text-muted)' }}
        >
          {label || (isFinal ? 'Result' : 'Model estimate')}
        </span>

        <span
          className="inline-flex items-center gap-1.5 min-w-0 truncate"
          style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
        >
          <span style={{ color: '#f9a8d4' }}>{awayPct}%</span>
          <span className="truncate">{awayTeam}</span>
          <span
            className="inline-block w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: 'var(--kb-accent-pink)' }}
            aria-hidden="true"
          />
        </span>
      </div>

      <div
        className="w-full h-2.5 rounded-full overflow-hidden flex"
        style={{ backgroundColor: 'rgba(148, 163, 184, 0.14)' }}
        role="img"
        aria-label={`${homeTeam} ${homePct}% versus ${awayTeam} ${awayPct}%`}
      >
        <div
          style={{
            width: `${homePct}%`,
            backgroundColor: 'var(--kb-accent-blue)',
            transition: 'width var(--kb-transition-base)',
          }}
        />
        <div
          style={{
            width: `${awayPct}%`,
            backgroundColor: 'var(--kb-accent-pink)',
            transition: 'width var(--kb-transition-base)',
          }}
        />
      </div>
    </section>
  );
}
