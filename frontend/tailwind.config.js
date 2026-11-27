/** @type {import('tailwindcss').Config} */
export default {
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    darkMode: 'class',
    theme: {
        extend: {
            fontFamily: {
                // Interface
                sans: ['"Google Sans"', 'Inter', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
                // Film titles, section heads, the wordmark
                display: ['"Agrave Pro"', 'Iowan Old Style', 'Georgia', 'serif'],
                // Durations, sizes, counts, login codes
                mono: ['"IBM Plex Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
            },
            colors: {
                // Projector blue, lifted from the Aruvi wordmark. Accent only:
                // progress, active state, selection. Never a background wash.
                primary: {
                    50: 'rgb(var(--p-50) / <alpha-value>)',
                    100: 'rgb(var(--p-100) / <alpha-value>)',
                    200: 'rgb(var(--p-200) / <alpha-value>)',
                    300: 'rgb(var(--p-300) / <alpha-value>)',
                    400: 'rgb(var(--p-400) / <alpha-value>)',
                    500: 'rgb(var(--p-500) / <alpha-value>)',
                    600: 'rgb(var(--p-600) / <alpha-value>)',
                    700: 'rgb(var(--p-700) / <alpha-value>)',
                    800: 'rgb(var(--p-800) / <alpha-value>)',
                    900: 'rgb(var(--p-900) / <alpha-value>)',
                    950: 'rgb(var(--p-950) / <alpha-value>)',
                },
                // The room. The ramp inverts in light mode: 950 is always the
                // page, 900 the panel, 50 the brightest ink.
                dark: {
                    50: 'rgb(var(--d-50) / <alpha-value>)',
                    100: 'rgb(var(--d-100) / <alpha-value>)',
                    200: 'rgb(var(--d-200) / <alpha-value>)',
                    300: 'rgb(var(--d-300) / <alpha-value>)',
                    400: 'rgb(var(--d-400) / <alpha-value>)',
                    500: 'rgb(var(--d-500) / <alpha-value>)',
                    600: 'rgb(var(--d-600) / <alpha-value>)',
                    700: 'rgb(var(--d-700) / <alpha-value>)',
                    800: 'rgb(var(--d-800) / <alpha-value>)',
                    850: 'rgb(var(--d-850) / <alpha-value>)',
                    900: 'rgb(var(--d-900) / <alpha-value>)',
                    950: 'rgb(var(--d-950) / <alpha-value>)',
                },
                // `white` is the primary ink, not literal white: paper on the
                // dark theme, ink on the light theme. Alpha works everywhere,
                // so existing `border-white/[0.08]` becomes a real hairline.
                white: 'rgb(var(--paper) / <alpha-value>)',
                paper: 'rgb(var(--paper) / <alpha-value>)',
                canvas: 'rgb(var(--canvas) / <alpha-value>)',
                // True black stays black — modal scrims, letterboxing, video.
                black: '#000000',
            },
            animation: {
                'fade-in': 'fadeIn 0.18s ease-out',
                'slide-up': 'slideUp 0.22s ease-out',
                'slide-in-right': 'slideInRight 0.22s ease-out',
                'scale-in': 'scaleIn 0.16s ease-out',
            },
            keyframes: {
                fadeIn: {
                    '0%': { opacity: '0' },
                    '100%': { opacity: '1' },
                },
                slideUp: {
                    '0%': { opacity: '0', transform: 'translateY(6px)' },
                    '100%': { opacity: '1', transform: 'translateY(0)' },
                },
                slideInRight: {
                    '0%': { opacity: '0', transform: 'translateX(12px)' },
                    '100%': { opacity: '1', transform: 'translateX(0)' },
                },
                scaleIn: {
                    '0%': { opacity: '0', transform: 'scale(0.98)' },
                    '100%': { opacity: '1', transform: 'scale(1)' },
                },
            },
        },
    },
    plugins: [],
}
