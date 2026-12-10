/**
 * Easter eggs — harmless surprises, never load-bearing.
 * popcornConfetti is shared by the Konami code (App) and the
 * console API (window.aruvi.popcorn, main.tsx).
 */

const GLYPHS = ['🍿', '❤️', '✨', '🎬', '💛'];

export function popcornConfetti(): void {
    try {
        const canvas = document.createElement('canvas');
        canvas.style.cssText =
            'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:9999';
        document.body.appendChild(canvas);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            canvas.remove();
            return;
        }
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
        type Particle = {
            x: number; y: number; vy: number; vx: number;
            rot: number; vr: number; size: number; glyph: string;
        };
        const particles: Particle[] = Array.from({ length: 130 }, () => ({
            x: Math.random() * canvas.width,
            y: -30 - Math.random() * canvas.height * 0.4,
            vy: 2 + Math.random() * 3.5,
            vx: -1.2 + Math.random() * 2.4,
            rot: Math.random() * Math.PI * 2,
            vr: -0.08 + Math.random() * 0.16,
            size: 14 + Math.random() * 20,
            glyph: GLYPHS[Math.floor(Math.random() * GLYPHS.length)],
        }));
        const start = performance.now();
        const tick = (now: number) => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            for (const p of particles) {
                p.y += p.vy;
                p.x += p.vx + Math.sin((now / 300) + p.rot) * 0.6;
                p.rot += p.vr;
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                ctx.font = `${p.size}px serif`;
                ctx.textAlign = 'center';
                ctx.fillText(p.glyph, 0, 0);
                ctx.restore();
            }
            if (now - start < 3200) {
                requestAnimationFrame(tick);
            } else {
                canvas.remove();
            }
        };
        requestAnimationFrame(tick);
    } catch {
        /* easter eggs never break the app */
    }
}

export const ASCII_HEART = [
    '   ♥        ♥',
    '  ♥♥♥♥    ♥♥♥♥',
    ' ♥♥♥♥♥♥  ♥♥♥♥♥♥',
    '  ♥♥♥♥♥♥♥♥♥♥♥',
    '   ♥♥♥♥♥♥♥♥♥',
    '    ♥♥♥♥♥♥♥',
    '     ♥♥♥♥♥',
    '      ♥♥♥',
    '       ♥',
    '  made with love — for the curious 🍿',
].join('\n');

export const EGG_CREDITS: string[] = [
    '🎬 ARUVI — cast & crew',
    '   Directed by curiosity',
    '   Projected by a tiny VPS with a big heart',
    '   Starring: 11 Telegram bots, one projector, you',
    '   Snacks: popcorn (mandatory)',
    '   Made with love ❤️',
];
