"""A tiny love-letter generator, hosted in-repo.

No dependable free/keyless love-letter API exists (the AI services all
require bearer-token credits, and the GitHub datasets are scraped with
unclear licensing), so — in the spirit of Christopher Strachey's 1953
Ferranti Mark I love letters, the first computer-generated poems — this
module procedurally composes original letters from fragment banks and
frames the result as a scroll.
"""

import html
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


# The hidden-in-plain-sight lines: these live among the fragment banks
# below like ordinary poem lines, but /iloveyou always weaves a few of
# them in. Set HER_NAME to personalise (empty = anonymous "love").
HER_NAME = ""

_HER_LINES = [
    "They say some people arrive like a favourite scene — unannounced, and suddenly the whole film makes sense. That is you.",
    "I think of you the way I think of the perfect last frame: everything before it was quietly leading here.",
    "If home had a face, it would have your smile. If a story had a heartbeat, it would beat in your voice.",
    "You are the scene I replay when the world goes quiet — the one I never skip, never fast-forward, never forget.",
    "Others see a flickering screen; I see the light you bring into a dark room just by sitting beside me.",
    "Every love story has a moment it turns — mine turned the day you laughed, and it has stayed turned toward you ever since.",
    "I do not need a grand premiere. A lifetime of ordinary evenings, side by side, is the only blockbuster I want.",
]


def generate_personal_letter(
    name: str = "",
    films: int = 0,
    users: int = 0,
    mood: str = "made with love",
) -> str:
    """The /iloveyou letter: always carries some of the hidden lines."""
    display = (name or HER_NAME or "love").strip()
    opening = f"My dearest {display},"
    her = " ".join(random.sample(_HER_LINES, k=3))
    stats_line = (
        f"Somewhere, {films} films rest in the vault and {users} cinephile(s) "
        f"hold a key beside you — yet this one letter was folded for an audience of one. "
        f"The projector's mood tonight: {mood}."
    )
    closing = random.choice(_CLOSINGS)
    return f"{opening}\n\n{her}\n\n{stats_line}\n\n{closing}\nAruvi — your pocket cinema"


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
        "🕯️ 💌 LOVE LETTER 💌 🕯️\n"
        f"{divider}\n"
        + "\n".join(framed)
        + "\n"
        + f"{divider}\n"
        "      ❦  sealed with love, for you only  ❦\n"
        "           💌 love you >3000 💌\n"
        "             🍿 made with love 🍿"
    )


def render_html_letter(letter: str, films: int = 0, users: int = 0, mood: str = "") -> str:
    """A beautiful browser face for the letter: a CSS-only envelope that
    opens (flap rotates back, paper unfolds) when clicked.

    Pattern adapted from the 3D envelope-opening technique popularised by
    github.com/yuktrium/3D-Love-Letter (MIT) — reimplemented here in pure
    CSS (checkbox toggle, no JavaScript) so it passes the site CSP
    (style-src 'unsafe-inline' only, script-src 'self').
    """
    paragraphs = [p.strip() for p in letter.split("\n\n") if p.strip()]
    body_html = "".join(
        "<p>" + html.escape(p).replace("\n", "<br>") + "</p>" for p in paragraphs
    )
    hearts = "".join(
        f'<span class="heart" style="left:{random.randint(2, 96)}%;'
        f"animation-duration:{random.randint(7, 14)}s;"
        f'animation-delay:-{random.randint(0, 12)}s">'
        f"{random.choice(['❤️', '💖', '💛', '💕'])}</span>"
        for _ in range(14)
    )
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Love Letter 💌 — Aruvi</title>
<style>
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    background:
      radial-gradient(ellipse at 50% 0%, rgba(255,120,150,.28), transparent 60%),
      radial-gradient(ellipse at 15% 90%, rgba(255,180,80,.16), transparent 55%),
      linear-gradient(160deg, #2b0a14 0%, #471323 55%, #1c060d 100%);
    font-family: Georgia, 'Times New Roman', serif; color: #5a2d1e;
    overflow-x: hidden; padding: 40px 16px 64px;
  }}
  .heart {{
    position: fixed; bottom: -4vh; font-size: 20px; opacity: 0;
    animation-name: floatUp; animation-iteration-count: infinite;
    animation-timing-function: linear; pointer-events: none; z-index: 0;
  }}
  @keyframes floatUp {{
    0% {{ transform: translateY(0) rotate(0deg); opacity: 0; }}
    12% {{ opacity: .85; }}
    100% {{ transform: translateY(-112vh) rotate(38deg); opacity: 0; }}
  }}
  .wrap {{ text-align: center; position: relative; z-index: 1; }}
  h1.title {{
    color: #ffd9e2; font-family: 'Segoe Print', 'Bradley Hand', cursive;
    font-size: clamp(26px, 5vw, 40px); margin: 0 0 6px; font-weight: 600;
    text-shadow: 0 2px 14px rgba(255,105,135,.45);
  }}
  .sub {{ color: #ffb3c2; font-style: italic; margin: 0 0 34px; font-size: 15px; }}
  #open-switch {{ position: absolute; opacity: 0; pointer-events: none; }}
  .stage {{ display: inline-block; cursor: pointer; perspective: 1000px; }}
  .envelope {{
    position: relative; width: min(380px, 88vw); height: 250px; margin: 0 auto;
  }}
  .letter {{
    position: absolute; left: 5%; right: 5%; top: 6%; height: 92%;
    background: linear-gradient(180deg, #fffdf6, #fdf3d8 70%, #f7e8c3);
    border: 1px solid #e8d5ae; border-radius: 6px; overflow: hidden;
    padding: 18px 20px 14px; text-align: left; z-index: 1;
    max-height: 88%;
    box-shadow: 0 10px 28px rgba(0,0,0,.35);
    transform: translateY(6px) scale(.97);
    transform-origin: bottom center;
    transition: transform 1.1s cubic-bezier(.22,.9,.3,1) .35s, max-height 1s ease .55s, z-index 0s .9s;
  }}
  .letter h2 {{
    margin: 0 0 8px; font-size: 19px; text-align: center; letter-spacing: .14em;
    font-family: 'Segoe Print', 'Bradley Hand', cursive; color: #b3122e;
  }}
  .letter p {{ margin: 0 0 10px; font-size: 14.5px; line-height: 1.55; font-style: italic; }}
  .letter .sign {{ text-align: right; font-size: 13px; color: #8a5a3b; }}
  .pocket {{
    position: absolute; inset: 0; z-index: 2;
    background: linear-gradient(180deg, #ffb3c2, #ff8fa8);
    clip-path: polygon(0 32%, 50% 62%, 100% 32%, 100% 100%, 0 100%);
    border-radius: 0 0 8px 8px; box-shadow: inset 0 -14px 24px rgba(0,0,0,.14);
  }}
  .flap {{
    position: absolute; left: 0; right: 0; top: 0; height: 56%; z-index: 3;
    background: linear-gradient(180deg, #ff8fa8, #ff6b8a);
    clip-path: polygon(0 0, 100% 0, 50% 100%);
    transform-origin: top center;
    transition: transform .65s ease-in, z-index 0s .3s;
    border-radius: 8px 8px 0 0;
  }}
  .seal {{
    position: absolute; left: 50%; top: 47%; transform: translate(-50%,-50%);
    width: 54px; height: 54px; border-radius: 50%; z-index: 4;
    background: radial-gradient(circle at 35% 30%, #e63950, #9d1226 75%);
    display: grid; place-items: center; font-size: 24px; color: #fff;
    box-shadow: 0 4px 12px rgba(0,0,0,.35), inset 0 -3px 6px rgba(0,0,0,.3);
    transition: transform .45s ease, opacity .45s ease;
  }}
  #open-switch:checked ~ .stage .flap {{ transform: rotateX(178deg); z-index: 0; }}
  #open-switch:checked ~ .stage .seal {{ transform: translate(-50%,-50%) scale(0) rotate(40deg); opacity: 0; }}
  #open-switch:checked ~ .stage .letter {{
    transform: translateY(-30%) scale(1.04); z-index: 5;
    height: auto; max-height: min(540px, 78vh); overflow-y: auto;
  }}
  #open-switch:checked ~ .stage {{ cursor: zoom-out; }}
  .hint {{ color: #ffc9d4; margin-top: 26px; font-size: 14px; font-style: italic; }}
  #open-switch:checked ~ .hint {{ visibility: hidden; }}
  .stats {{ color: rgba(255,211,224,.75); font-size: 12.5px; margin-top: 10px; font-style: italic; }}
</style>
</head>
<body>
{hearts}
<div class="wrap">
  <h1 class="title">💌 Love Letter 💌</h1>
  <p class="sub">sealed with love — for you only</p>
  <input type="checkbox" id="open-switch">
  <label class="stage" for="open-switch" title="open the envelope">
    <div class="envelope">
      <div class="letter">
        <h2>Love Letter</h2>
        {body_html}
        <p class="sign">— sealed at the booth, made with love ❤️</p>
      </div>
      <div class="pocket"></div>
      <div class="flap"></div>
      <div class="seal">❤️</div>
    </div>
  </label>
  <p class="hint">👆 click the envelope to open 💌</p>
  <p class="stats">{films} films in the vault · {users} cinephile(s) · mood: {html.escape(mood)}</p>
</div>
<!-- envelope-opening pattern inspired by github.com/yuktrium/3D-Love-Letter (MIT), reimplemented CSS-only -->
</body>
</html>"""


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
