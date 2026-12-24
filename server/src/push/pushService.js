import * as webPush from 'web-push';
import { Ball } from '../models/Ball.js';
import { PushSubscription } from '../models/PushSubscription.js';

const DEFAULT_COOLDOWN_MS = 10_000;

function isValidVapidSubject(subject) {
  return (
    typeof subject === 'string' &&
    (subject.startsWith('mailto:') || subject.startsWith('https://'))
  );
}

export function createPushService({
  env = process.env,
  webPushImpl = webPush,
  clockFn = Date.now,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  SubscriptionModel = PushSubscription,
  BallModel = Ball,
} = {}) {
  const publicKey = String(env.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = String(env.VAPID_PRIVATE_KEY ?? '').trim();
  const subject = String(env.VAPID_SUBJECT ?? '').trim();

  let enabled = false;
  if (publicKey && privateKey && isValidVapidSubject(subject)) {
    try {
      webPushImpl.setVapidDetails(subject, publicKey, privateKey);
      enabled = true;
    } catch (err) {
      console.warn('[push] Disabled due to invalid VAPID configuration:', err?.message || 'invalid keys');
      enabled = false;
    }
  }

  const sentKeysByMatch = new Map(); // matchId -> Set<string>
  const lastSentAtByMatch = new Map(); // matchId -> epoch ms
  const batterRunsByMatch = new Map(); // matchId -> { cycle, innings, totals: Map<string, number> }

  function getSentKeys(matchId) {
    let set = sentKeysByMatch.get(matchId);
    if (!set) {
      set = new Set();
      sentKeysByMatch.set(matchId, set);
    }
    return set;
  }

  function resetCycle(matchId) {
    if (!matchId) return;
    sentKeysByMatch.delete(matchId);
    lastSentAtByMatch.delete(matchId);
    batterRunsByMatch.delete(matchId);
  }

  async function ensureBatterTotals(matchId, cycle, innings, currentSeq) {
    let entry = batterRunsByMatch.get(matchId);
    if (entry && entry.cycle === cycle && entry.innings === innings) {
      return entry;
    }

    const totals = new Map();
    // Hydrate prior batter runs in case the server restarted mid-innings.
    if (BallModel && typeof BallModel.find === 'function') {
      try {
        const filter = { matchId, cycle, innings };
        if (typeof currentSeq === 'number' && Number.isFinite(currentSeq)) {
          filter.seq = { $lt: currentSeq };
        }
        const prior = await BallModel.find(filter)
          .select('batter batRuns')
          .lean();
        for (const b of prior || []) {
          if (!b?.batter) continue;
          totals.set(b.batter, (totals.get(b.batter) ?? 0) + Number(b.batRuns ?? 0));
        }
      } catch {
        // Non-fatal: start fresh from 0 rather than blocking anything.
      }
    }

    entry = { cycle, innings, totals };
    batterRunsByMatch.set(matchId, entry);
    return entry;
  }

  async function sendToPref(prefField, payload) {
    if (!enabled) return 0;

    let subs = [];
    try {
      subs = await SubscriptionModel.find({ [`prefs.${prefField}`]: true }).lean();
    } catch (err) {
      console.warn('[push] Failed to load subscriptions:', err?.message || 'db error');
      return 0;
    }

    if (!subs.length) return 0;

    const json = JSON.stringify({
      title: payload.title,
      body: payload.body,
      tag: payload.tag,
      url: '/',
    });

    let delivered = 0;
    await Promise.all(
      subs.map(async (sub) => {
        try {
          await webPushImpl.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.keys?.p256dh,
                auth: sub.keys?.auth,
              },
            },
            json,
            { TTL: 60 }
          );
          delivered += 1;
        } catch (err) {
          const status = err?.statusCode;
          if (status === 404 || status === 410) {
            try {
              await SubscriptionModel.deleteOne({ _id: sub._id });
            } catch {
              // Ignore cleanup failure.
            }
          } else {
            console.warn('[push] delivery failed', status ? `(http_${status})` : '(network_error)');
          }
        }
      })
    );
    return delivered;
  }

  async function dispatchAlert({ matchId, prefField, dedupeKey, bypassCooldown = false, payload }) {
    if (!enabled || !matchId) return { sent: false, reason: 'disabled' };

    const sentKeys = getSentKeys(matchId);
    if (sentKeys.has(dedupeKey)) {
      return { sent: false, reason: 'duplicate' };
    }

    const now = clockFn();
    const lastSentAt = lastSentAtByMatch.get(matchId);
    // Back-to-back wickets inside 10s at 7–8s cadence are throttled cleanly; inningsEnd is exempt.
    if (!bypassCooldown && lastSentAt !== undefined && now - lastSentAt < cooldownMs) {
      return { sent: false, reason: 'cooldown' };
    }

    sentKeys.add(dedupeKey);
    if (!bypassCooldown) {
      lastSentAtByMatch.set(matchId, now);
    }

    const delivered = await sendToPref(prefField, payload);
    return { sent: true, delivered };
  }

  async function handleBall(ball) {
    if (!enabled || !ball || !ball.matchId) return [];

    const matchId = ball.matchId;
    const cycle = ball.cycle ?? 1;
    const innings = ball.innings ?? 1;
    const batter = ball.batter;
    const batRuns = Number(ball.batRuns ?? 0);
    const results = [];

    try {
      // Compute cumulative batter runs in this cycle+innings (wides/byes/leg-byes have batRuns === 0).
      let prevRuns = 0;
      let newRuns = 0;
      if (batter && batter !== '—') {
        const entry = await ensureBatterTotals(matchId, cycle, innings, ball.seq);
        prevRuns = entry.totals.get(batter) ?? 0;
        newRuns = prevRuns + batRuns;
        entry.totals.set(batter, newRuns);
      }

      const crossed100 = batRuns > 0 && prevRuns < 100 && newRuns >= 100;
      const crossed50 = !crossed100 && batRuns > 0 && prevRuns < 50 && newRuns >= 50;

      if (ball.wicket) {
        const playerOut = ball.wicket.playerOut || batter || 'Batter';
        const kind = String(ball.wicket.kind || 'out').replace('_', ' ');
        const scoreLabel = ball.score
          ? ` (${ball.score.runs}/${ball.score.wickets})`
          : '';
        results.push(
          await dispatchAlert({
            matchId,
            prefField: 'wickets',
            dedupeKey: `wicket:${cycle}:${innings}:${ball.seq}`,
            payload: {
              title: 'WICKET!',
              body: `${playerOut} out (${kind})${scoreLabel}`,
              tag: `kb-wicket-${matchId}-${cycle}-${innings}-${ball.seq}`,
            },
          })
        );
      }

      if (crossed100 || crossed50) {
        const milestone = crossed100 ? 100 : 50;
        results.push(
          await dispatchAlert({
            matchId,
            prefField: 'milestones',
            dedupeKey: `milestone:${cycle}:${innings}:${batter}:${milestone}`,
            payload: {
              title: milestone === 100 ? 'CENTURY!' : 'FIFTY!',
              body: `${batter} reaches ${newRuns} runs!`,
              tag: `kb-milestone-${matchId}-${cycle}-${innings}-${batter}-${milestone}`,
            },
          })
        );
      }
    } catch (err) {
      console.warn('[push] handleBall error:', err?.message || 'unknown');
    }

    return results;
  }

  async function handleInningsEnd({ matchId, cycle, innings }) {
    if (!enabled || !matchId) return { sent: false, reason: 'disabled' };
    try {
      return await dispatchAlert({
        matchId,
        prefField: 'inningsEnd',
        dedupeKey: `inningsEnd:${cycle}:${innings}`,
        bypassCooldown: true,
        payload: {
          title: innings === 2 ? 'Match Complete' : 'Innings Complete',
          body:
            innings === 2
              ? 'Full scorecard and match highlights are ready.'
              : '1st innings wrapped up — tap to see the chase.',
          tag: `kb-innings-${matchId}-${cycle}-${innings}`,
        },
      });
    } catch (err) {
      console.warn('[push] handleInningsEnd error:', err?.message || 'unknown');
      return { sent: false, reason: 'error' };
    }
  }

  return {
    isEnabled: () => enabled,
    getPublicKeyInfo: () => ({
      enabled,
      publicKey: enabled ? publicKey : null,
    }),
    handleBall,
    handleInningsEnd,
    resetCycle,
    sentKeysCount: (matchId) => sentKeysByMatch.get(matchId)?.size ?? 0,
  };
}
