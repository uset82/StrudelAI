interface StrudelLogoProps {
    size?: number;
}

export function StrudelLogo({ size = 28 }: StrudelLogoProps) {
    return <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true">
        <rect x="1" y="1" width="38" height="38" rx="8" fill="#293338" stroke="#718087"/>
        <path d="M 21 6 C 29 6 35 13 34 21 C 33 29 26 34 18 33 C 11 32 6 26 7 19 C 8 12 14 9 20 10 C 26 11 29 15 28 20 C 27 25 23 28 18 26 C 14 25 12 22 13 18 C 14 15 17 14 20 15 C 23 16 24 19 22 21 C 21 22 19 23 18 21"
            stroke="#edb573" strokeWidth="2.1" strokeLinecap="round"/>
    </svg>;
}

