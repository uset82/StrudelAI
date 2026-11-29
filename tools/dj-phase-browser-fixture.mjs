// Executed only through the loopback browser QA harness. Returns measured PCM
// alignment, not the requested scheduling times.
export async function renderDjPhaseFixtures(AudioDeck, planDjPhaseAlignment) {
    const reports = [];
    for (const sampleRate of [44_100, 48_000]) {
        const bars = 32;
        const beats = bars * 4;
        const offline = new OfflineAudioContext(2, Math.ceil(65 * sampleRate), sampleRate);
        const tracks = [
            { bpm: 120, downbeatSec: 0.2, playbackRate: 1 },
            { bpm: 130, downbeatSec: 0.33, playbackRate: 120 / 130 },
        ];
        const merge = offline.createChannelMerger(2);
        merge.connect(offline.destination);
        const decks = tracks.map((track, channel) => {
            const bus = offline.createGain();
            bus.connect(merge, 0, channel);
            const deck = new AudioDeck(offline, bus);
            const buffer = offline.createBuffer(1, Math.ceil(66 * sampleRate), sampleRate);
            const pcm = buffer.getChannelData(0);
            for (let beat = track.downbeatSec; beat < buffer.duration; beat += 60 / track.bpm) {
                const index = Math.round(beat * sampleRate);
                pcm.fill(0.8, index, index + 48);
            }
            deck.load(buffer);
            deck.setPlaybackRate(track.playbackRate);
            deck.play();
            return deck;
        });
        const timeline = (track, deck) => ({ ...track, positionSec: deck.getCurrentTimeSec(), durationSec: deck.getDurationSec() });
        const scheduled = planDjPhaseAlignment(0, timeline(tracks[0], decks[0]), timeline(tracks[1], decks[1]));
        if (!scheduled || !decks[1].scheduleSeek(scheduled.when, scheduled.followerOffsetSec)) {
            throw new Error('The audio graph refused the phase fixture.');
        }
        const rendered = await offline.startRendering();
        const leader = rendered.getChannelData(0);
        const follower = rendered.getChannelData(1);
        let maxDeviationFrames = 0;
        const window = Math.round(sampleRate * 0.012);
        const attack = (pcm, near) => {
            for (let sample = near - window; sample <= near + window; sample++) {
                if (Math.abs(pcm[sample]) >= 0.4) return sample;
            }
            return -1;
        };
        for (let i = 0; i < beats; i++) {
            const center = Math.round((scheduled.when + i * 0.5) * sampleRate);
            const a = attack(leader, center);
            const b = attack(follower, center);
            if (a < 0 || b < 0) throw new Error(`Missing ${sampleRate} Hz impulse on beat ${i + 1}.`);
            maxDeviationFrames = Math.max(maxDeviationFrames, Math.abs(a - b));
        }
        reports.push({ sampleRate, bars, beats, maxDeviationMs: maxDeviationFrames / sampleRate * 1000 });
    }
    return reports;
}

export async function renderDjTransitionFixture({ planDjTransition, scheduleDjTransition, cancelDjTransition }) {
    const sampleRate = 48_000;
    const timeline = { bpm: 120, downbeatSec: 0.5, positionSec: 0, durationSec: 50, playbackRate: 1, playing: true, looping: false };
    const result = planDjTransition({ version: 1, from: 'A', bars: 8 }, {
        now: 0, crossfadeFraction: 0, leader: timeline, follower: timeline,
    });
    if (!result.ok) throw new Error(result.message);
    const { plan } = result;
    async function render(shouldCancel) {
        const ctx = new OfflineAudioContext(2, Math.ceil((plan.end + 1) * sampleRate), sampleRate);
        const merger = ctx.createChannelMerger(2);
        merger.connect(ctx.destination);
        const gains = [ctx.createGain(), ctx.createGain()];
        for (const [channel, gain] of gains.entries()) {
            gain.gain.value = channel === 0 ? 1 : 0;
            const tone = ctx.createConstantSource();
            tone.offset.value = 0.5;
            tone.connect(gain).connect(merger, 0, channel);
            tone.start();
        }
        scheduleDjTransition(plan, gains[0].gain, gains[1].gain);
        let heldFraction = null;
        if (shouldCancel) {
            await Promise.all([
                ctx.suspend(plan.when + plan.duration / 2).then(() => {
                    heldFraction = cancelDjTransition(plan, gains[0].gain, gains[1].gain, ctx.currentTime);
                    return ctx.resume();
                }),
                ctx.startRendering().then((buffer) => { ctx.rendered = buffer; }),
            ]);
        }
        const pcm = shouldCancel ? ctx.rendered : await ctx.startRendering();
        const pair = (sec) => [pcm.getChannelData(0)[Math.round(sampleRate * sec)], pcm.getChannelData(1)[Math.round(sampleRate * sec)]];
        return {
            start: pair(plan.when / 2),
            middle: pair(plan.when + plan.duration / 2),
            after: pair(plan.end + 0.4),
            heldFraction,
        };
    }
    return { duration: plan.duration, finished: await render(false), cancelled: await render(true) };
}
