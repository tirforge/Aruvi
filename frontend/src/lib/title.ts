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

// Release noise that adds nothing to a title on a shelf.
const NOISE = /\b(1080p|720p|480p|2160p|4k|uhd|hdr|web[- ]?dl|webrip|bluray|blu[- ]?ray|brrip|dvdrip|hdtv|x264|x265|h264|h265|hevc|av1|aac|ac3|dts|ddp?5[. ]1|10bit|8bit|remux|proper|repack|yts|yify)\b/gi;

export function titleOf(fileName: string): string {
    const base = fileName.replace(/\.[^.]+$/, '');
    const cleaned = base
        .replace(CHANNEL, '$1')
        .replace(/[._]+/g, ' ')
        .replace(NOISE, ' ')
        // Separators left dangling after the handle/noise is removed.
        .replace(/^[\s\-–—|:]+/, '')
        .replace(/\s*[-–]\s*$/, '')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned || base;
}
