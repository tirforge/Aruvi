import asyncio
import hmac
import logging
import re

_log = logging.getLogger(__name__)

# Telegram usernames are 5–32 characters: @ + 4–31 word characters. The prefix
# group keeps the match anchored to a separator, so `user@example.com` is not
# mistaken for a channel handle.
_CHANNEL_HANDLE = re.compile(
    r"(^|[\s._\-–—|:(])@[A-Za-z][A-Za-z0-9_]{4,31}"
)


def bearer_token_matches(auth_header: str, expected: str) -> bool:
    """Constant-time check that a Authorization header equals 'Bearer <expected>'.
    Debug/diag endpoints guard powerful operations, so the comparison must not
    leak timing information about the secret."""
    if not expected:
        return False
    return hmac.compare_digest(auth_header.encode(), f"Bearer {expected}".encode())


# Fire-and-forget tasks must be referenced somewhere, or the event loop only
# keeps a weak reference and GC can collect (and silently kill) them mid-flight.
_background_tasks: set[asyncio.Task] = set()


def _log_background_result(task: asyncio.Task) -> None:
    _background_tasks.discard(task)
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:
        _log.error("Background task failed: %r", exc)


def spawn_background(coro) -> asyncio.Task:
    task = asyncio.create_task(coro)
    _background_tasks.add(task)
    task.add_done_callback(_log_background_result)
    return task


def strip_channel_handle(name: str) -> str:
    """Remove Telegram @channel handles baked into forwarded file names.

    Upstream channels often rename uploads to ``@SomeChannel - Movie.mkv``.
    The handle is not part of the title, so drop it and the separator that
    dangled behind it. Handles embedded in an address (``a@b.com``) are left
    alone because the prefix group requires a separator or start of string.
    """
    if not name or "@" not in name:
        return name
    cleaned = _CHANNEL_HANDLE.sub(r"\1", name)
    cleaned = re.sub(r"^[\s._\-–—|:]+", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or name


def sanitize_filename(name: str) -> str:
    if not name:
        return "unnamed_file"

    name = strip_channel_handle(name)
    name = name.replace("\x00", "").replace("/", "_").replace("\\", "_")
    name = re.sub(r'[<>:"|?*\x00-\x1f]', "_", name)
    name = name.strip(". ")

    if len(name) > 255:
        if "." in name:
            ext = name.rsplit(".", 1)[-1][:10]
            name = name[: 255 - len(ext) - 1] + "." + ext
        else:
            name = name[:255]

    return name if name else "unnamed_file"


def md_safe(text: str) -> str:
    """Make user text safe to embed in Pyrogram's default Markdown parse mode.

    Backticks are the dangerous one: inside a `` `code span` `` an unbalanced
    backtick breaks the whole message parse (MessageParseError → send fails).
    Markdown action characters (**, [], etc.) only render oddly, so they stay.
    """
    return text.replace("`", "'") if text else text
