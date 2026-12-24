import TeamFlag from './TeamFlag.jsx';

// Shows the match win probability split calculated by the backend model.
export default function WinProbBar({ winProbability, innings = 1 }) {
  if (
    !winProbability ||
    typeof winProbability.homePct !== 'number' ||
    typeof winProbability.awayPct !== 'number'
  ) {
    return null;
  }

  const { homeTeam, awayTeam, homePct, awayPct, label, isFinal } = winProbability;
  const homeBatting = innings !== 2;
  const homeBarColor = homeBatting ? 'var(--kb-win-bat)' : 'var(--kb-win-bowl)';
  const awayBarColor = homeBatting ? 'var(--kb-win-bowl)' : 'var(--kb-win-bat)';
  const homeTextColor = homeBatting ? 'var(--kb-win-bat-text)' : 'var(--kb-win-bowl-text)';
  const awayTextColor = homeBatting ? 'var(--kb-win-bowl-text)' : 'var(--kb-win-bat-text)';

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
            style={{ backgroundColor: homeBarColor }}
            aria-hidden="true"
          />
          <TeamFlag team={homeTeam} size="xs" />
          <span className="truncate">{homeTeam}</span>
          <span style={{ color: homeTextColor }}>{homePct}%</span>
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
          <span style={{ color: awayTextColor }}>{awayPct}%</span>
          <TeamFlag team={awayTeam} size="xs" />
          <span className="truncate">{awayTeam}</span>
          <span
            className="inline-block w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: awayBarColor }}
            aria-hidden="true"
          />
        </span>
      </div>

      <div
        className="w-full h-2.5 rounded-full overflow-hidden flex"
        style={{ backgroundColor: 'var(--kb-skeleton)' }}
        role="img"
        aria-label={`${homeTeam} ${homePct}% versus ${awayTeam} ${awayPct}%`}
      >
        <div
          style={{
            width: `${homePct}%`,
            backgroundColor: homeBarColor,
            transition: 'width var(--kb-transition-base)',
          }}
        />
        <div
          style={{
            width: `${awayPct}%`,
            backgroundColor: awayBarColor,
            borderLeft:
              homePct > 0 && awayPct > 0 ? '2px solid var(--kb-card)' : 'none',
            transition: 'width var(--kb-transition-base)',
          }}
        />
      </div>
    </section>
  );
}
