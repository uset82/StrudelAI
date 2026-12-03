'use client';

import { useState, type ChangeEvent } from 'react';
import { Check, Upload, X } from 'lucide-react';
import type { Clip, Lane } from '@/types/sonic';
import { validateStrudelDraft } from '@/lib/studio/strudelDraft';
import { registerImportedAudioAsset } from '@/lib/audio/arrangementAudioBus';

interface ArrangementClipInspectorPopoverProps {
    clip: Clip;
    lane: Lane;
    onApply: (updates: { name: string; source: string; gain: number; audioAssetId?: string; waveformPeaks?: number[] }) => void;
    onClose: () => void;
}

export function ArrangementClipInspectorPopover({
    clip,
    lane,
    onApply,
    onClose,
}: ArrangementClipInspectorPopoverProps) {
    const [name, setName] = useState(clip.name);
    const [source, setSource] = useState(clip.pattern);
    const [gain, setGain] = useState(clip.gain ?? 1);
    const [audioAssetId, setAudioAssetId] = useState(clip.audioAssetId);
    const [waveformPeaks, setWaveformPeaks] = useState(clip.waveformPeaks);
    const [audioStatus, setAudioStatus] = useState('');
    const [error, setError] = useState('');

    const handleAudioFile = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setAudioStatus(`Decoding ${file.name}…`);
        setError('');
        try {
            const arrayBuf = await file.arrayBuffer();
            const ctx = new AudioContext();
            try {
                const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
                const asset = registerImportedAudioAsset(file.name, decoded, 140);
                setAudioAssetId(asset.id);
                setWaveformPeaks(asset.peaks);
                setName(file.name.replace(/\.[^.]+$/, '').slice(0, 48));
                setAudioStatus(`Loaded ${file.name} (${asset.durationSec.toFixed(1)}s)`);
            } finally {
                await ctx.close();
            }
        } catch {
            setError('Could not decode this audio file. Try a standard WAV, MP3, or OGG recording.');
            setAudioStatus('');
        }
    };

    const commit = () => {
        const trimmedName = name.trim() || clip.name;
        const checked = validateStrudelDraft(source);
        if (!checked.ok) {
            setError(checked.diagnostics[0]?.message ?? 'Enter a supported Strudel pattern.');
            return;
        }
        onApply({
            name: trimmedName,
            source: checked.code,
            gain,
            audioAssetId,
            waveformPeaks,
        });
        onClose();
    };

    const gainDb = gain <= 0.001 ? '-∞ dB' : `${(20 * Math.log10(gain)).toFixed(1)} dB`;

    return (
        <div
            className="playlist-inspector-backdrop"
            role="dialog"
            aria-label={`Inspect clip ${clip.name}`}
            onClick={onClose}
        >
            <div className="playlist-inspector-card" onClick={(e) => e.stopPropagation()}>
                <header className="playlist-inspector-head">
                    <div>
                        <strong>{lane.name} · Clip inspector</strong>
                        <span>Bars {clip.startBar + 1}–{clip.startBar + clip.lengthBars}</span>
                    </div>
                    <button type="button" onClick={onClose} aria-label="Close clip inspector">
                        <X size={15} />
                    </button>
                </header>

                <label className="playlist-inspector-field">
                    <span>Clip name</span>
                    <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
                </label>

                <label className="playlist-inspector-field">
                    <span>Strudel pattern / notes</span>
                    <textarea
                        rows={4}
                        value={source}
                        onChange={(e) => {
                            setSource(e.target.value);
                            setError('');
                        }}
                        spellCheck={false}
                    />
                </label>

                <div className="playlist-inspector-row">
                    <label className="playlist-inspector-field">
                        <span>Clip gain ({gainDb})</span>
                        <input
                            type="range"
                            min={0}
                            max={1.5}
                            step={0.02}
                            value={gain}
                            onChange={(e) => setGain(Number(e.target.value))}
                        />
                    </label>
                    <label className="playlist-inspector-upload">
                        <Upload size={14} />
                        <span>Attach WAV/MP3</span>
                        <input type="file" accept="audio/*" hidden onChange={(e) => void handleAudioFile(e)} />
                    </label>
                </div>

                {audioStatus && <p className="playlist-inspector-status" role="status">{audioStatus}</p>}
                {error && <p className="playlist-inspector-error" role="alert">{error}</p>}

                <footer className="playlist-inspector-actions">
                    <button type="button" className="optical-key optical-key--secondary" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="button" className="optical-key optical-key--commit" onClick={commit}>
                        <Check size={14} />
                        <span>Apply clip</span>
                    </button>
                </footer>
            </div>
        </div>
    );
}
