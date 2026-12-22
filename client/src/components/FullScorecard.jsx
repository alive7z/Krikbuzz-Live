import TeamFlag from './TeamFlag.jsx';

function ScorecardSkeleton() {
  return (
    <div className="space-y-[var(--kb-space-4)] animate-pulse" aria-busy="true" aria-label="Loading full scorecard">
      <div className="h-10 w-52 kb-surface-card" />
      <div className="kb-surface-card p-[var(--kb-space-4)] space-y-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-5 w-full rounded" style={{ backgroundColor: 'var(--kb-skeleton)' }} />
        ))}
      </div>
      <div className="kb-surface-card p-[var(--kb-space-4)] space-y-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-5 w-full rounded" style={{ backgroundColor: 'var(--kb-skeleton)' }} />
        ))}
      </div>
    </div>
  );
}

export default function FullScorecard({
  data,
  loading = false,
  error = '',
  onRetry,
  selectedInnings = 1,
  onSelectInnings,
  match = null,
}) {
  const isRealData = match?.source === 'cricketdata';
  const apiScores = Array.isArray(match?.apiScores) ? match.apiScores : [];
  const homeShort = match?.teams?.home?.shortName || 'Inn 1';
  const awayShort = match?.teams?.away?.shortName || 'Inn 2';

  const inningsSwitch = (
    <div className="inline-flex items-center gap-[var(--kb-space-1)] p-1 kb-surface-card" role="tablist" aria-label="Select innings scorecard">
      {[1, 2].map((inn) => {
        const isActive = selectedInnings === inn;
        const team = inn === 1 ? match?.teams?.home : match?.teams?.away;
        const label = inn === 1 ? `${homeShort} · Inn 1` : `${awayShort} · Inn 2`;
        return (
          <button
            key={inn}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onSelectInnings?.(inn)}
            className={`kb-focusable px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 ${
              isActive ? 'kb-tab-active' : 'kb-tab-idle'
            }`}
            style={{
              minHeight: '2.25rem',
              borderRadius: 'var(--kb-radius-md)',
              border: 'none',
              cursor: 'pointer',
              transition: 'all var(--kb-transition-fast)',
            }}
          >
            <TeamFlag team={team} size="xs" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );

  if (loading && !data) {
    return <ScorecardSkeleton />;
  }

  if (error) {
    return (
      <div className="space-y-[var(--kb-space-3)]">
        {inningsSwitch}
        <div className="kb-notice flex flex-wrap items-center justify-between gap-[var(--kb-space-3)]" role="alert">
          <span>{error}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="kb-btn-secondary"
              style={{ padding: 'var(--kb-space-1) var(--kb-space-3)', fontSize: '0.8125rem' }}
            >
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!data || data.available === false) {
    return (
      <div className="space-y-[var(--kb-space-4)]">
        {inningsSwitch}
        {apiScores.length > 0 && (
          <section className="kb-surface-card p-[var(--kb-space-4)] space-y-2" aria-label="Innings totals">
            <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
              Reported totals
            </h3>
            {apiScores.map((s, idx) => (
              <div key={idx} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-medium truncate" style={{ color: 'var(--kb-text-secondary)' }}>
                  {s.inning || `Innings ${idx + 1}`}
                </span>
                <span className="font-bold shrink-0" style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}>
                  {s.runs}/{s.wickets} ({s.overs} ov)
                </span>
              </div>
            ))}
          </section>
        )}
        <div className="kb-surface-card p-[var(--kb-space-8)] text-center space-y-2">
          <h2 className="text-lg font-bold tracking-tight" style={{ color: 'var(--kb-text)' }}>
            {selectedInnings === 2 && data?.reason?.includes('not started')
              ? 'Innings 2 not started'
              : 'Detailed scorecard unavailable'}
          </h2>
          <p className="text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
            {data?.reason ||
              (isRealData
                ? 'Detailed batting and bowling figures are not provided by the API for this match.'
                : 'No deliveries recorded for this innings yet.')}
          </p>
        </div>
      </div>
    );
  }

  const batting = (data.batting || []).filter((b) => b && b.name && b.name !== '—');
  const bowling = (data.bowling || []).filter((bw) => bw && bw.name && bw.name !== '—');
  const extras = data.extras ?? { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 };
  const fow = Array.isArray(data.fow) ? data.fow : [];
  const yetToBat = Array.isArray(data.yetToBat) ? data.yetToBat : [];
  const total = data.total ?? null;

  return (
    <div className="space-y-[var(--kb-space-4)] min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]">
        {inningsSwitch}
        {total && (
          <span
            className="text-sm font-extrabold"
            style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
          >
            {total.runs}/{total.wickets}{' '}
            <span className="text-xs font-medium" style={{ color: 'var(--kb-text-secondary)' }}>
              ({total.overs} ov · RR {Number(total.runRate ?? 0).toFixed(2)})
            </span>
          </span>
        )}
      </div>

      {/* Batting Table */}
      <section className="kb-surface-card overflow-hidden" aria-label="Batting scorecard">
        <div className="overflow-x-auto kb-dark-scroll">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr
                className="border-b text-[11px] uppercase tracking-wider"
                style={{
                  borderColor: 'var(--kb-border)',
                  backgroundColor: 'var(--kb-surface-inset-soft)',
                  color: 'var(--kb-text-muted)',
                }}
              >
                <th scope="col" className="text-left font-semibold px-[var(--kb-space-3)] py-[var(--kb-space-2)]">
                  Batter
                </th>
                <th scope="col" className="text-right font-semibold px-2 py-[var(--kb-space-2)]">R</th>
                <th scope="col" className="text-right font-semibold px-2 py-[var(--kb-space-2)]">B</th>
                <th scope="col" className="text-right font-semibold px-2 py-[var(--kb-space-2)]">4s</th>
                <th scope="col" className="text-right font-semibold px-2 py-[var(--kb-space-2)]">6s</th>
                <th scope="col" className="text-right font-semibold px-[var(--kb-space-3)] py-[var(--kb-space-2)]">SR</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--kb-border)' }}>
              {batting.map((b) => {
                const isInn2 = selectedInnings === 2;
                const accent = isInn2 ? 'var(--kb-accent-violet)' : 'var(--kb-accent-blue)';
                const tint = isInn2 ? 'var(--kb-bowl-tint)' : 'var(--kb-bat-tint)';
                const badgeBorder = isInn2 ? 'var(--kb-bowl-border)' : 'var(--kb-bat-border)';
                const badgeText = isInn2 ? 'var(--kb-bowl-text)' : 'var(--kb-bat-text)';
                return (
                <tr
                  key={b.name}
                  style={{
                    borderColor: 'var(--kb-border)',
                    ...(b.onStrike
                      ? {
                          backgroundColor: tint,
                          boxShadow: `inset 2px 0 0 ${accent}`,
                        }
                      : null),
                  }}
                >
                  <td className="px-[var(--kb-space-3)] py-[var(--kb-space-2)] min-w-[8.5rem]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="font-semibold truncate"
                        style={{ color: 'var(--kb-text)' }}
                      >
                        {b.name}
                      </span>
                      {b.onStrike && (
                        <span
                          className="shrink-0 inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full leading-none"
                          style={{
                            backgroundColor: tint,
                            border: `1px solid ${badgeBorder}`,
                            color: badgeText,
                          }}
                          aria-label="On strike"
                        >
                          <span
                            className="inline-block w-1 h-1 rounded-full"
                            style={{ backgroundColor: accent }}
                            aria-hidden="true"
                          />
                          Strike
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[11px] truncate"
                      style={{
                        color: b.dismissal === 'not out' ? 'var(--kb-text-muted)' : 'var(--kb-text-secondary)',
                      }}
                    >
                      {b.dismissal}
                    </div>
                  </td>
                  <td className="text-right px-2 py-[var(--kb-space-2)] font-bold" style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}>
                    {b.runs}
                  </td>
                  <td className="text-right px-2 py-[var(--kb-space-2)]" style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                    {b.balls}
                  </td>
                  <td className="text-right px-2 py-[var(--kb-space-2)]" style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                    {b.fours}
                  </td>
                  <td className="text-right px-2 py-[var(--kb-space-2)]" style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                    {b.sixes}
                  </td>
                  <td className="text-right px-[var(--kb-space-3)] py-[var(--kb-space-2)]" style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                    {Number(b.strikeRate ?? 0).toFixed(1)}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Extras */}
        <div
          className="px-[var(--kb-space-3)] py-[var(--kb-space-2)] border-t flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-secondary)' }}
        >
          <span className="font-semibold" style={{ color: 'var(--kb-text)' }}>Extras</span>
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
            <strong style={{ color: 'var(--kb-text)' }}>{extras.total}</strong>{' '}
            (w {extras.wide}, nb {extras.noball}, b {extras.bye}, lb {extras.legbye})
          </span>
        </div>

        {/* Yet to Bat */}
        {yetToBat.length > 0 && (
          <div
            className="px-[var(--kb-space-3)] py-[var(--kb-space-2)] border-t text-xs"
            style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-secondary)' }}
          >
            <span className="font-semibold mr-2" style={{ color: 'var(--kb-text)' }}>Yet to bat:</span>
            <span>{yetToBat.join(', ')}</span>
          </div>
        )}
      </section>

      {/* Fall of Wickets */}
      {fow.length > 0 && (
        <section className="kb-surface-card p-[var(--kb-space-4)] space-y-2.5" aria-label="Fall of wickets">
          <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
            Fall of wickets
          </h3>
          <div className="flex flex-wrap gap-2">
            {fow.map((item) => (
              <span
                key={`${item.wicketNumber}-${item.playerOut}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium"
                style={{
                  backgroundColor: 'var(--kb-wicket-tint)',
                  border: '1px solid var(--kb-wicket-border)',
                  color: 'var(--kb-text)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <strong style={{ color: 'var(--kb-wicket-text-soft)' }}>{item.wicketNumber}-{item.teamRuns}</strong>
                <span>{item.playerOut}</span>
                <span style={{ color: 'var(--kb-text-secondary)' }}>({item.overLabel})</span>
              </span>
            ))}
          </div>
        </section>
      )}

      {/* Bowling Table */}
      <section className="kb-surface-card overflow-hidden" aria-label="Bowling scorecard">
        <div className="overflow-x-auto kb-dark-scroll">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr
                className="border-b text-[11px] uppercase tracking-wider"
                style={{
                  borderColor: 'var(--kb-border)',
                  backgroundColor: 'var(--kb-surface-inset-soft)',
                  color: 'var(--kb-text-muted)',
                }}
              >
                <th scope="col" className="text-left font-semibold px-[var(--kb-space-3)] py-[var(--kb-space-2)]">
                  Bowler
                </th>
                <th scope="col" className="text-right font-semibold px-2 py-[var(--kb-space-2)]">O</th>
                <th scope="col" className="text-right font-semibold px-2 py-[var(--kb-space-2)]">M</th>
                <th scope="col" className="text-right font-semibold px-2 py-[var(--kb-space-2)]">R</th>
                <th scope="col" className="text-right font-semibold px-2 py-[var(--kb-space-2)]">W</th>
                <th scope="col" className="text-right font-semibold px-[var(--kb-space-3)] py-[var(--kb-space-2)]">Econ</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--kb-border)' }}>
              {bowling.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-[var(--kb-space-3)] py-4 text-center text-xs" style={{ color: 'var(--kb-text-muted)' }}>
                    No overs bowled yet.
                  </td>
                </tr>
              ) : (
                bowling.map((bw) => (
                  <tr key={bw.name} style={{ borderColor: 'var(--kb-border)' }}>
                    <td className="px-[var(--kb-space-3)] py-[var(--kb-space-2)] font-semibold min-w-[8.5rem] truncate" style={{ color: 'var(--kb-text)' }}>
                      {bw.name}
                    </td>
                    <td className="text-right px-2 py-[var(--kb-space-2)]" style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                      {bw.overs}
                    </td>
                    <td className="text-right px-2 py-[var(--kb-space-2)]" style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                      {bw.maidens}
                    </td>
                    <td className="text-right px-2 py-[var(--kb-space-2)]" style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                      {bw.runs}
                    </td>
                    <td className="text-right px-2 py-[var(--kb-space-2)] font-bold" style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}>
                      {bw.wickets}
                    </td>
                    <td className="text-right px-[var(--kb-space-3)] py-[var(--kb-space-2)]" style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                      {Number(bw.economy ?? 0).toFixed(2)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
