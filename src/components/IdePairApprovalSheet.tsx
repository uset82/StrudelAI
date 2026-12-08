'use client';

import { useState } from 'react';
import type { HostedPendingPairRequestView } from '@/lib/studio/hosted/types';
import styles from './IdePairApprovalSheet.module.css';

export interface IdePairApprovalDecision {
    grantControl: boolean;
    performerMinutes: number;
}

function formatCountdown(remainingMs: number): string {
    const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
}

function IdePairApprovalCard({
    req,
    nowMs,
    busy,
    onApprove,
    onDeny,
}: {
    req: HostedPendingPairRequestView;
    nowMs: number;
    busy: boolean;
    onApprove: (req: HostedPendingPairRequestView, decision: IdePairApprovalDecision) => Promise<void>;
    onDeny: (req: HostedPendingPairRequestView) => Promise<void>;
}) {
    // Phase 5: Performer mode is strictly opt-in and ALWAYS unticked by default.
    const [grantControl, setGrantControl] = useState(false);
    const [performerMinutes, setPerformerMinutes] = useState(() =>
        typeof req.performerMinutes === 'number' && req.performerMinutes >= 5 && req.performerMinutes <= 60
            ? req.performerMinutes
            : 15,
    );
    const [error, setError] = useState('');
    const [pendingAction, setPendingAction] = useState<'approve' | 'deny' | null>(null);
    const isBusy = busy || pendingAction !== null;
    const clientLabel = req.clientLabel || 'Paired IDE';
    const remainingMs = Math.max(0, req.expiresAt - nowMs);
    const baseScopes = req.scopes.filter((scope) => scope !== 'control');
    const ideAskedForControl = req.scopes.includes('control');

    const handleApprove = async () => {
        if (isBusy) return;
        setError('');
        setPendingAction('approve');
        const clampedMinutes = Math.max(5, Math.min(60, Math.round(Number.isFinite(performerMinutes) ? performerMinutes : 15)));
        try {
            await onApprove(req, { grantControl, performerMinutes: clampedMinutes });
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not approve pairing request.');
            setPendingAction(null);
        }
    };

    const handleDeny = async () => {
        if (isBusy) return;
        setError('');
        setPendingAction('deny');
        try {
            await onDeny(req);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not deny pairing request.');
            setPendingAction(null);
        }
    };

    return (
        <article
            className={styles.card}
            role="region"
            aria-label={`Pairing request from ${clientLabel}`}
            data-ide-pair-card={req.requestId}
        >
            <div className={styles.header}>
                <span className={styles.badge}>
                    <i className={styles.dot} aria-hidden="true" />
                    IDE pairing request
                </span>
                <span className={styles.countdown} data-ide-pair-countdown={req.requestId}>
                    Expires in {formatCountdown(remainingMs)}
                </span>
            </div>

            <div className={styles.titleRow}>
                <span className={styles.clientName}>{clientLabel}</span>
                <code className={styles.phrase} data-ide-pair-phrase={req.requestId}>{req.phrase}</code>
            </div>

            <p className={styles.scopes}>
                Review-gated scopes: <strong>{baseScopes.length ? baseScopes.join(', ') : 'read'}</strong>
                {req.room ? <> · Room: <code>{req.room}</code></> : null}
                {ideAskedForControl ? ' · requested Performer mode (opt-in below)' : ''}
            </p>

            <div className={styles.performerBox}>
                <label className={styles.performerToggle}>
                    <input
                        id={`pair-performer-toggle-${req.requestId}`}
                        name={`pair-performer-toggle-${req.requestId}`}
                        type="checkbox"
                        checked={grantControl}
                        disabled={isBusy}
                        data-ide-pair-performer-toggle={req.requestId}
                        onChange={(event) => setGrantControl(event.target.checked)}
                    />
                    <span>
                        Performer mode: let <strong>{clientLabel}</strong> play live for
                    </span>
                    <input
                        id={`pair-performer-minutes-${req.requestId}`}
                        name={`pair-performer-minutes-${req.requestId}`}
                        type="number"
                        min={5}
                        max={60}
                        step={1}
                        value={performerMinutes}
                        disabled={isBusy}
                        aria-label="Performer mode duration in minutes"
                        className={styles.minutesInput}
                        data-ide-pair-performer-minutes={req.requestId}
                        onChange={(event) => {
                            const next = event.target.valueAsNumber;
                            if (Number.isFinite(next)) setPerformerMinutes(next);
                        }}
                    />
                    <span>minutes</span>
                </label>
                <p className={styles.performerHint}>
                    Off by default. Behind the &minus;1 dBFS limiter, Strudel validator, and per-bar rate caps. Press <strong>Esc</strong> or <strong>Stop AI</strong> anytime.
                </p>
            </div>

            {error && (
                <p role="alert" className={styles.error} data-ide-pair-error={req.requestId}>
                    {error}
                </p>
            )}

            <div className={styles.actions}>
                <button
                    type="button"
                    className="optical-key optical-key--secondary"
                    disabled={isBusy}
                    data-ide-pair-deny={req.requestId}
                    onClick={() => void handleDeny()}
                >
                    {pendingAction === 'deny' ? 'Denying…' : 'Deny'}
                </button>
                <button
                    type="button"
                    className="optical-key optical-key--commit"
                    disabled={isBusy || remainingMs <= 0}
                    data-ide-pair-approve={req.requestId}
                    onClick={() => void handleApprove()}
                >
                    {pendingAction === 'approve' ? 'Approving…' : (grantControl ? 'Approve Performer' : 'Approve')}
                </button>
            </div>
        </article>
    );
}

/**
 * F-030: Root-mounted IDE pairing approval sheet.
 * Lives outside every dropdown/popover and never dismisses on outside clicks.
 */
export function IdePairApprovalSheet({
    requests,
    nowMs,
    busyRequestId,
    onApprove,
    onDeny,
}: {
    requests: HostedPendingPairRequestView[];
    nowMs: number;
    busyRequestId: string | null;
    onApprove: (req: HostedPendingPairRequestView, decision: IdePairApprovalDecision) => Promise<void>;
    onDeny: (req: HostedPendingPairRequestView) => Promise<void>;
}) {
    const active = requests.filter((req) => req.expiresAt > nowMs);
    if (active.length === 0) return null;

    return (
        <div
            className={styles.sheetStack}
            aria-live="polite"
            aria-label="Pending IDE pairing approvals"
            data-ide-pair-sheet="true"
        >
            {active.map((req) => (
                <IdePairApprovalCard
                    key={req.requestId}
                    req={req}
                    nowMs={nowMs}
                    busy={busyRequestId === req.requestId}
                    onApprove={onApprove}
                    onDeny={onDeny}
                />
            ))}
        </div>
    );
}
