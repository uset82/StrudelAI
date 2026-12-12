'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent } from 'react';
import { ArrowLeft, Brain, ChevronDown, Menu } from 'lucide-react';
import '@/styles/optical-key.css';
import styles from './SsnnLabMenus.module.css';

type MenuGroup = 'File' | 'Edit' | 'Window';
type Trigger = MenuGroup | 'compact';

export type SsnnLabMenuItem = {
    label: string;
    icon: ComponentType<{ className?: string }>;
    current?: boolean;
    select: (trigger: HTMLButtonElement) => void;
};

const GROUPS: MenuGroup[] = ['File', 'Edit', 'Window'];

export function SsnnLabMenus({
    groups,
    onExitToStudio,
}: {
    groups: Record<MenuGroup, SsnnLabMenuItem[]>;
    onExitToStudio?: () => void;
}) {
    const [open, setOpen] = useState<Trigger | null>(null);
    const id = useId();
    const root = useRef<HTMLElement>(null);
    const popup = useRef<HTMLDivElement>(null);
    const triggers = useRef<Partial<Record<Trigger, HTMLButtonElement>>>({});
    const focusLast = useRef(false);

    useLayoutEffect(() => {
        if (!open) return;
        const items = popup.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
        if (items?.length) items[focusLast.current ? items.length - 1 : 0].focus();
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const dismissOutside = (event: PointerEvent) => {
            if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(null);
        };
        const resize = () => setOpen(null);
        const compact = window.matchMedia('(max-width: 767px)');
        document.addEventListener('pointerdown', dismissOutside);
        compact.addEventListener('change', resize);
        return () => {
            document.removeEventListener('pointerdown', dismissOutside);
            compact.removeEventListener('change', resize);
        };
    }, [open]);

    const changeMenu = (trigger: Trigger, last = false) => {
        focusLast.current = last;
        setOpen(trigger);
    };

    const close = (restoreFocus: boolean) => {
        setOpen(null);
        if (restoreFocus && open) triggers.current[open]?.focus();
    };

    const stepGroup = (group: MenuGroup, direction: number) =>
        GROUPS[(GROUPS.indexOf(group) + direction + GROUPS.length) % GROUPS.length];

    const onTriggerKey = (event: KeyboardEvent<HTMLButtonElement>, trigger: Trigger) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            changeMenu(trigger, event.key === 'ArrowUp');
        } else if (trigger !== 'compact' && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
            event.preventDefault();
            triggers.current[stepGroup(trigger, event.key === 'ArrowRight' ? 1 : -1)]?.focus();
        }
    };

    const onMenuKey = (event: KeyboardEvent<HTMLDivElement>, trigger: Trigger) => {
        switch (event.key) {
            case 'Tab':
                close(false);
                return;
            case 'Escape':
                event.preventDefault();
                event.stopPropagation();
                close(true);
                return;
            case 'ArrowLeft':
            case 'ArrowRight':
                if (trigger !== 'compact') {
                    event.preventDefault();
                    changeMenu(stepGroup(trigger, event.key === 'ArrowRight' ? 1 : -1));
                }
                return;
            case 'ArrowDown':
            case 'ArrowUp':
            case 'Home':
            case 'End': {
                const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
                if (!items.length) return;
                event.preventDefault();
                const current = items.indexOf(document.activeElement as HTMLButtonElement);
                const direction = event.key === 'ArrowUp' ? -1 : 1;
                const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                    : (current + direction + items.length) % items.length;
                items[index]?.focus();
                return;
            }
        }
    };

    const renderTrigger = (trigger: Trigger) => {
        const compact = trigger === 'compact';
        const popupId = `${id}-${trigger}`;
        return <div key={trigger} className={compact ? styles.compact : styles.desktop}>
            <button ref={node => { if (node) triggers.current[trigger] = node; }} type="button"
                aria-label={compact ? 'Workspace menu' : undefined}
                className="optical-key optical-key--tab"
                aria-haspopup="menu" aria-expanded={open === trigger}
                aria-controls={open === trigger ? popupId : undefined}
                onClick={() => { if (open === trigger) close(true); else changeMenu(trigger); }}
                onKeyDown={event => onTriggerKey(event, trigger)}>
                {compact && <Menu aria-hidden="true"/>}
                {compact ? 'Menu' : trigger}<ChevronDown aria-hidden="true" className={styles.caret}/>
            </button>
            {open === trigger && <div id={popupId} ref={popup} className={styles.popup}
                role="menu" aria-label={compact ? 'Workspace menu' : trigger}
                onKeyDown={event => onMenuKey(event, trigger)}>
                {(compact ? GROUPS : [trigger]).map(group => <div key={group}
                    className={styles.group} role="group" aria-label={group}>
                    {compact && <span className={styles.groupTitle} aria-hidden="true">{group}</span>}
                    {groups[group].map(({ label, icon: Icon, current, select }) => <button key={label}
                        type="button" className={'command-option' + (current ? ' is-selected' : '')}
                        role="menuitem" aria-current={current ? 'page' : undefined}
                        tabIndex={-1} onClick={() => {
                            const opener = triggers.current[trigger];
                            close(true);
                            if (opener) select(opener);
                        }}>
                        <Icon aria-hidden="true"/><span>{label}</span>
                    </button>)}
                </div>)}
            </div>}
        </div>;
    };

    return <nav ref={root} className={styles.strip} data-ssnn-menus aria-label="SSNN workspace controls"
        onBlur={event => {
            if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close(false);
        }}>
        {GROUPS.map(renderTrigger)}
        {renderTrigger('compact')}
        <span className={styles.current} aria-current="page"><Brain aria-hidden="true"/>SSNN</span>
        {onExitToStudio && (
            <button
                type="button"
                className={`optical-key optical-key--tab ${styles.exitBtn}`}
                onClick={onExitToStudio}
                aria-label="Back to Studio Arrange"
                title="Return to Studio workspace tabs"
            >
                <ArrowLeft aria-hidden="true"/>
                <span>Studio</span>
            </button>
        )}
    </nav>;
}
