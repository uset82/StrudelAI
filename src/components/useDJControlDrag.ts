import { useRef, type PointerEvent } from 'react';
import { computeKnobAngleValue } from '@/lib/dj/strudelDeckPerformance';

type ControlPointer = PointerEvent<HTMLDivElement>;

/** Each control holds its own pointer, so both hands can operate the mixer. */
function useDJControlDrag<T>(
    begin: (event: ControlPointer) => T,
    move: (event: ControlPointer, origin: T) => void,
    end?: (event: ControlPointer, origin: T, cancelled: boolean) => void,
) {
    const drag = useRef<{ pointerId: number; origin: T } | null>(null);
    const finish = (cancelled: boolean) => (event: ControlPointer) => {
        if (drag.current?.pointerId === event.pointerId) {
            const origin = drag.current.origin;
            drag.current = null;
            end?.(event, origin, cancelled);
        }
    };

    return {
        onPointerDown(event: ControlPointer) {
            if (event.button !== 0 || drag.current) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { pointerId: event.pointerId, origin: begin(event) };
        },
        onPointerMove(event: ControlPointer) {
            if (drag.current?.pointerId === event.pointerId) move(event, drag.current.origin);
        },
        onPointerUp: finish(false),
        onPointerCancel: finish(true),
        onLostPointerCapture: finish(true),
    };
}

const clampUnit = (value: number) => Math.min(1, Math.max(0, value));

export function useDJKnobDrag(value: number, onChange: (value: number) => void, enableRingTap = true) {
    type Origin = {
        x: number;
        y: number;
        value: number;
        moved: boolean;
        rect: { left: number; top: number; width: number; height: number };
        axis?: 'x' | 'y';
    };
    return useDJControlDrag<Origin>(
        event => {
            const r = event.currentTarget.getBoundingClientRect();
            return {
                x: event.clientX,
                y: event.clientY,
                value,
                moved: false,
                rect: { left: r.left, top: r.top, width: r.width, height: r.height },
            };
        },
        (event, origin) => {
            const dx = event.clientX - origin.x;
            const dy = origin.y - event.clientY;
            if (!origin.axis) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) < 3) return;
                origin.moved = true;
                origin.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
            } else {
                origin.moved = true;
            }
            const distance = origin.axis === 'x' ? dx : dy;
            onChange(clampUnit(origin.value + distance / 180));
        },
        (event, origin, cancelled) => {
            if (cancelled || !enableRingTap || origin.moved) return;
            const dx = event.clientX - origin.x;
            const dy = event.clientY - origin.y;
            if (Math.max(Math.abs(dx), Math.abs(dy)) >= 3) return;
            const polar = computeKnobAngleValue(event.clientX, event.clientY, origin.rect);
            if (polar.normRadius >= 0.36) {
                onChange(Number(polar.value.toFixed(3)));
            }
        },
    );
}

export function useDJFaderDrag(vertical: boolean, value: number, onChange: (value: number) => void) {
    const position = (event: ControlPointer) => vertical ? -event.clientY : event.clientX;
    return useDJControlDrag(
        event => {
            const rail = event.currentTarget;
            const rect = rail.getBoundingClientRect();
            const inset = parseFloat(getComputedStyle(rail).getPropertyValue('--dj-fader-end-stop'));
            const travel = Math.max(1, (vertical ? rail.clientHeight : rail.clientWidth) - 2 * inset);
            const railStart = vertical ? -(rect.top + rail.clientTop + rail.clientHeight - inset)
                : rect.left + rail.clientLeft + inset;
            const pointer = position(event);
            const thumbCenter = railStart + value * travel;
            // A grab anywhere on the cap keeps its offset. A press on the rail seeks there.
            if (Math.abs(pointer - thumbCenter) <= inset) return { start: pointer - value * travel, travel };
            onChange(clampUnit((pointer - railStart) / travel));
            return { start: railStart, travel };
        },
        (event, { start, travel }) => onChange(clampUnit((position(event) - start) / travel)),
    );
}
