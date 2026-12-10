"""A tiny love-letter generator, hosted in-repo.

No dependable free/keyless love-letter API exists (the AI services all
require bearer-token credits, and the GitHub datasets are scraped with
unclear licensing), so — in the spirit of Christopher Strachey's 1953
Ferranti Mark I love letters, the first computer-generated poems — this
module procedurally composes original letters from fragment banks and
frames the result as a scroll.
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
