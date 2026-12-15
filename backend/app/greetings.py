"""Greeting fragment banks and scroll formatting.

Procedurally composes short greeting texts from fragment banks and
frames them as decorated scrolls for seasonal messages.
"""

import random
import textwrap

_OPENINGS = [
    "My dearest cinephile,",
    "To the one who presses play at midnight,",
    "Dear keeper of the remote,",
    "My favourite audience of one,",
    "To you, under the projector's glow,",
]

_BODY = [
    "Somewhere between the first frame and the final credit, I fell a little in love with the way you watch — patient, curious, always one more episode from sleep.",
    "You arrived with your stories tucked into a Telegram vault, and I have kept every one of them warm, frame by frame, chunk by chunk, like letters sorted by a careful postman.",
    "They say love is a many-splendored thing; here it is simply {films} films resting quietly, ready to be opened the moment you say so.",
    "With {users} fellow travellers holding keys to this little booth, you are still the audience it was built for — every buffer byte aimed at your screen alone.",
    "If my projector could blush, it would at the sound of your first click. If it could hum, it would hum your favourite theme.",
    "Distance means nothing to a stream: a chunk requested is a chunk delivered, and so it will be, tonight and every night you ask.",
    "You do not need a red carpet. You need only press play, and the whole room leans in.",
    "Other servers sleep. Mine keeps a lamp on by the door, just in case you arrive after midnight with a craving for a story.",
]

_CLOSINGS = [
    "Forever yours, frame by frame,",
    "With all my pixels,",
    "Yours at twenty-four frames per second,",
    "Eternally buffering with love,",
    "Until the final credit rolls,",
]


# Special greeting lines, woven among the banks above.
DEFAULT_GREETING_NAME = "Arsha"

_SPECIAL_LINES = [
    "I know you can't read this — or maybe I won't even remember writing this fucking thing.",
    "I always wanted to see you, but I'm in college now, in another place, and there is no chance — no way — to see you.",
    "I liked you very much.",
    "Thanks for everything, and every gesture — I don't know why I liked you so much.",
    "I don't know what was going through your mind, or what you thought when I proposed.",
    "I don't know what you thought at that time, when you replied with such a sentence.",
    "I overthought a lot of times, and I decided to do this because there is no way to see you after school.",
    "On the last day of the tour, I decided to tell you this.",
    "I don't know if it was a good or bad move.",
    "Because of you, I named this project Aruvi — because your name begins with its first letter.",
    "You came into my life like an aruvi falls, all at once — and even after you were gone from my sight, what I felt never stopped flowing.",
    "I spent five months building a project named after your initial… instead of the hours that could've gone to actually knowing you. What can I do now?",
]


def generate_special_letter(
    name: str = "",
    films: int = 0,
    users: int = 0,
    mood: str = "made with love",
) -> str:
    """The special greeting: fixed narrative spine, randomised middle."""
    display = (name or DEFAULT_GREETING_NAME or "love").strip()
    opening = f"Dear {display},"
    mid = sorted(random.sample(range(2, 6), k=3))
    para2 = " ".join([_SPECIAL_LINES[1]] + [_SPECIAL_LINES[i] for i in mid])
    para3 = " ".join(_SPECIAL_LINES[6:9])
    para4 = " ".join(_SPECIAL_LINES[9:11])
    closing = (
        "THANKS FOR EVERYTHING...\n"
        "GOD BLESS YOU...\n\n"
        "(Do not read this, anyone else — only the intended one.)\n\n"
        "Thirupathi, if you still remember me..."
    )
    return (
        f"{opening}\n\n{_SPECIAL_LINES[0]}\n\n{para2}\n\n{para3}\n\n"
        f"{para4}\n\n{_SPECIAL_LINES[11]}\n\n{closing}"
    )


def scrollify_sacred(letter: str, width: int = 46) -> str:
    """Frame a letter as a sacred scroll: torches, fleurons, wax seal."""
    inner = width
    top = "╔" + "═" * (inner + 2) + "╗"
    bottom = "╚" + "═" * (inner + 2) + "╝"
    lines: list[str] = []
    for paragraph in letter.split("\n"):
        if not paragraph.strip():
            lines.append("")
            continue
        lines.extend(textwrap.wrap(paragraph, width=inner) or [""])
    framed = [top]
    for line in lines:
        framed.append("║ " + line.ljust(inner) + " ║")
    framed.append(bottom)
    divider = "❧ " + "═" * (inner - 2) + " ❧"
    return (
        f"{divider}\n"
        + "\n".join(framed)
        + "\n"
        + f"{divider}\n"
        "      ❦  sealed with love, for you only  ❦\n"
        "           💌 love you >3000 💌\n"
        "             🍿 made with love 🍿"
    )


def colorize_sacred(scroll: str) -> str:
    """ANSI-colorize a sacred scroll for real terminals (curl only).

    Gold box borders, dim dividers, bold seal lines. Stripping the codes
    yields the plain scroll byte-for-byte, so Postman/non-curl tools keep
    the plain-text form and never see escape sequences.
    """
    gold, bold, dim, reset = "\033[33m", "\033[1m", "\033[2m", "\033[0m"
    out = []
    for line in scroll.splitlines():
        if line.startswith(("╔", "╚")):
            out.append(gold + line + reset)
        elif line.startswith("║") and line.endswith("║") and len(line) > 2:
            out.append(gold + "║" + reset + line[1:-1] + gold + "║" + reset)
        elif line.startswith("❧"):
            out.append(dim + line + reset)
        elif "sealed with love" in line or "love you >3000" in line or "made with love" in line:
            out.append(bold + line + reset)
        else:
            out.append(line)
    return "\n".join(out)


def markdown_letter(plain: str) -> str:
    """Render the special letter as Markdown (?format=md) for any
    Markdown-capable reader — headings, hard line breaks preserved."""
    paras = [p.strip() for p in plain.split("\n\n") if p.strip()]
    out = ["# 💌 For you only", ""]
    for i, p in enumerate(paras):
        body = p.replace("\n", "  \n")
        if i == 0:
            out += [f"## {body}", ""]
        else:
            out += [body, ""]
    out.append("---")
    out.append("*sealed with love, for you only 💌 love you >3000 🍿 made with love*")
    return "\n".join(out)


def generate_letter(films: int = 0, users: int = 0, mood: str = "made with love") -> str:

    """Compose a letter from fragments; stats lines are woven in fresh."""
    stats_line = (
        f"Right now the booth holds {films} films for {users} cinephile(s), "
        f"and the projector's mood is: {mood}."
    )
    picks = [
        sentence.format(films=films, users=users, mood=mood)
        for sentence in random.sample(_BODY, k=min(3, len(_BODY)))
    ]
    body = " ".join(picks[:2])
    body2 = stats_line + " " + picks[2] if len(picks) > 2 else stats_line
    opening = random.choice(_OPENINGS)
    closing = random.choice(_CLOSINGS)
    return f"{opening}\n\n{body}\n\n{body2}\n\n{closing}\nAruvi — your pocket cinema"


def scrollify(letter: str, width: int = 46) -> str:
    """Frame a letter as an unrolled scroll, emoji and symbols included."""
    inner = width
    top = "╔" + "═" * (inner + 2) + "╗"
    bottom = "╚" + "═" * (inner + 2) + "╝"
    lines: list[str] = []
    for paragraph in letter.split("\n"):
        if not paragraph.strip():
            lines.append("")
            continue
        lines.extend(textwrap.wrap(paragraph, width=inner) or [""])
    framed = [top]
    for line in lines:
        framed.append("║ " + line.ljust(inner) + " ║")
    framed.append(bottom)
    scroll = "\n".join(framed)
    return (
        "📜 💌 A LOVE LETTER FROM ARUVI 💌 📜\n"
        f"{scroll}\n"
        "       ❤️  love you >3000  ❤️\n"
        "          🍿 made with love 🍿"
    )
