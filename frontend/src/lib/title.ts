/**
 * Filename → display title.
 *
 * Drops the extension, the Telegram @channel handles that upstreams bake into
 * forwarded files ("@SomeChannel - Movie.mkv"), and release noise, so a shelf
 * shows "Movie" instead of "@SomeChannel Movie 1080p".
 */

/**
 * Telegram usernames are 5–32 characters: @ + 4–31 word characters. The
 * prefix group avoids lookbehind so older Safari builds can parse it too.
 */
const CHANNEL = /(^|[\s._\-–—|:(])@[A-Za-z][A-Za-z0-9_]{4,31}/g;

// Release noise that adds nothing to a title on a shelf. When one appears,
// everything after it is release metadata ("1080p", "WEB-DL", "x264"...) and
// is cut rather than merely blanked, so "Movie.2024.1080p.WEB-DL" reads
// "Movie 2024" instead of leaving dangling separators.
const NOISE = /\b(1080p|720p|480p|2160p|4k|uhd|hdr|web[- ]?dl|webrip|bluray|blu[- ]?ray|brrip|bdrip|dvdrip|hdtv|x264|x265|h[. ]?264|h[. ]?265|hevc|av1|aac[. ]?5[. ]?1|aac|ac3|eac3|ddp?[. ]?5[. ]?1|ddp?|dts|10bit|8bit|remux|proper|repack|yts|yify)\b/i;

export function titleOf(fileName: string): string {
    const base = fileName.replace(/\.[^.]+$/, '');
    const cleaned = base
        .replace(CHANNEL, '$1')
        .replace(/[._]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const noiseAt = cleaned.search(NOISE);
    const head = noiseAt > 0 ? cleaned.slice(0, noiseAt) : cleaned;

    return (
        head
            // Separators left dangling after the handle/noise is removed,
            // including an opening bracket whose tag was cut away.
            .replace(/^[\s\-–—|:]+/, '')
            .replace(/[\s\-–—|:([]+$/, '')
            .replace(/\s+/g, ' ')
            .trim() || base
    );
}
