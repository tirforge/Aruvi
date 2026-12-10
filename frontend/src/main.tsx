import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import './index.css'
import { ASCII_HEART, EGG_CREDITS, popcornConfetti } from './lib/easterEgg'

// Easter egg for DevTools explorers — a wink, plus a tiny secret API.
// Wrapped so a blocked console can never take the app down with it.
try {
    console.log(
        '%c🍿 Aruvi %cmade with love — curious? psst: ↑↑↓↓←→←→BA, or type aruvi.love()',
        'font-size:16px;font-weight:bold;color:#f59e0b',
        'font-size:12px;color:#888',
    )
    ;(window as unknown as { aruvi?: unknown }).aruvi = {
        love: () => console.log(ASCII_HEART),
        popcorn: () => popcornConfetti(),
        credits: () => EGG_CREDITS.forEach((line) => console.log(line)),
        hint: 'GET /ilovearuvi for a love letter 💌 · Konami: ↑↑↓↓←→←→BA',
        version: 'made-with-love',
    }
} catch { /* easter eggs never break boot */ }

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 1000 * 60 * 5, // 5 minutes
            retry: 1,
            // TV/low-bandwidth clients: every tab refocus must not refetch
            // files/folders/storage. Fresh data comes from explicit refresh
            // (F5 handler) and mutations' invalidations.
            refetchOnWindowFocus: false,
        },
    },
})

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <QueryClientProvider client={queryClient}>
            <BrowserRouter>
                <App />
            </BrowserRouter>
        </QueryClientProvider>
    </React.StrictMode>,
)
