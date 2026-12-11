// Vercel serverless mirror of POST /telegram-tools/download-env (see
// backend/app/main.py). Returns the posted snippet as an attachment named
// exactly "aruvi.env" — Chrome appends ".txt" to same-origin blob
// downloads whose extension doesn't match the MIME type, but honors the
// Content-Disposition filename for octet-stream responses (verified on
// Android Chrome). Rewrite lives in ../vercel.json.
module.exports = (req, res) => {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
    if (body.length > 1_000_000) req.destroy();
  });
  req.on("end", () => {
    let text = body;
    if (text.startsWith("content=")) {
      try {
        text = decodeURIComponent(text.slice(8).replace(/\+/g, " "));
      } catch (e) {
        text = text.slice(8);
      }
    }
    res.setHeader("Content-Disposition", 'attachment; filename="aruvi.env"');
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Cache-Control", "no-store");
    res.end(text.slice(0, 1_000_000));
  });
};
