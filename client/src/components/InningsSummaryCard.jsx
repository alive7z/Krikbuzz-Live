export default function InningsSummaryCard({
  summary,
  currentCycle = null,
  currentInnings = null,
}) {
  if (!summary || !Array.isArray(summary.highlights) || summary.highlights.length === 0) {
    return null;
  }

  const inningsLabel = summary.innings === 2 ? '2nd Innings' : '1st Innings';
  const isPreviousMatch =
    typeof currentCycle === 'number' &&
    typeof summary.cycle === 'number' &&
    summary.cycle < currentCycle;
  const isPreviousInnings =
    !isPreviousMatch &&
    typeof currentInnings === 'number' &&
    typeof summary.innings === 'number' &&
    summary.innings < currentInnings;
  const score = summary.score;

  return (
    <section
      className="kb-surface-card kb-panel-enter p-[var(--kb-space-4)] sm:p-[var(--kb-space-5)] space-y-[var(--kb-space-3)]"
      aria-label={
        isPreviousMatch
          ? `Previous match ${inningsLabel} summary`
          : isPreviousInnings
            ? `Previous Innings ${inningsLabel} summary`
            : `${inningsLabel} summary`
      }
      style={{
        background:
          'radial-gradient(circle at 10% 0%, rgba(37, 99, 235, 0.16), transparent 55%), var(--kb-card)',
        borderColor: 'var(--kb-border-strong)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]">
        <div className="flex flex-wrap items-center gap-[var(--kb-space-2)]">
          <span
            className="inline-flex items-center px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider"
            style={{
              backgroundImage: 'var(--kb-accent-gradient)',
              color: 'var(--kb-text)',
            }}
          >
            {inningsLabel} Summary
          </span>

          {isPreviousMatch && (
            <span className="kb-status-pill">Previous match</span>
          )}
          {isPreviousInnings && (
            <span className="kb-status-pill">Previous Innings</span>
          )}
        </div>

        {score && (
          <span
            className="text-xs font-bold"
            style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
          >
            {score.runs}/{score.wickets} ({score.overs} ov)
          </span>
        )}
      </div>

      <h2
        className="text-base font-bold leading-snug"
        style={{ color: 'var(--kb-text)', overflowWrap: 'anywhere' }}
      >
        {summary.headline}
      </h2>

      <ul className="space-y-[var(--kb-space-2)] list-none m-0 p-0">
        {summary.highlights.slice(0, 3).map((line, index) => (
          <li
            key={index}
            className="flex items-start gap-[var(--kb-space-2)] text-sm leading-snug"
            style={{ color: 'var(--kb-text-secondary)' }}
          >
            <span
              className="inline-flex items-center justify-center shrink-0 w-5 h-5 rounded-full text-[11px] font-bold mt-0.5"
              style={{
                backgroundColor: 'var(--kb-bg-elevated)',
                border: '1px solid var(--kb-border-strong)',
                color: 'var(--kb-text)',
                fontVariantNumeric: 'tabular-nums',
              }}
              aria-hidden="true"
            >
              {index + 1}
            </span>
            <span style={{ color: 'var(--kb-text)', overflowWrap: 'anywhere' }}>
              {line}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
