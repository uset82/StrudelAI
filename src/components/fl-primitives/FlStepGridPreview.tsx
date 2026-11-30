import React from 'react';
import styles from './FlVisualPrimitives.module.css';

export interface FlStepGridPreviewProps {
  steps: ReadonlyArray<boolean>;
  activeStep?: number;
  trackLabel: string;
  hasSampleWarning?: boolean;
}

export function normalizeSixteenSteps(steps: ReadonlyArray<boolean>): boolean[] {
  return Array.from({ length: 16 }, (_, index) => Boolean(steps[index]));
}

export function FlStepGridPreview({
  steps,
  activeStep,
  trackLabel,
  hasSampleWarning = false,
}: FlStepGridPreviewProps) {
  const normalized = normalizeSixteenSteps(steps);

  return (
    <div
      role="img"
      aria-label={`${trackLabel} 16-step pattern`}
      className={styles.stepGrid}
    >
      {normalized.map((isHit, index) => {
        const isSlateGroup = index < 4 || (index >= 8 && index < 12);
        const classNames = [
          styles.stepCell,
          isSlateGroup ? styles.groupSlate : styles.groupTaupe,
          isHit ? styles.stepActive : '',
          activeStep === index ? styles.stepPlayhead : '',
        ]
          .filter(Boolean)
          .join(' ');

        return (
          <span
            key={index}
            data-step={index}
            data-hit={isHit || undefined}
            data-beat-break={index > 0 && index % 4 === 0 ? 'true' : undefined}
            className={classNames}
          />
        );
      })}
      {hasSampleWarning && (
        <span
          className={styles.sampleWarning}
          title="Missing or unknown sample"
          aria-label="Missing or unknown sample"
        >
          !
        </span>
      )}
    </div>
  );
}
