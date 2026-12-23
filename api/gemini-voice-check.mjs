// TEMPORARY, preview only, never merge: one fixed 8 s clip per language, to
// check that Gemini speaks usable Mandarin / Cantonese (#4342 backup route).
export const config = { maxDuration: 300 };

const API = "https://generativelanguage.googleapis.com/v1beta";
const SCENE =
  "Vertical 9:16 phone-style video, about 8 seconds. A friendly adult East Asian woman, a lash artist in a bright small beauty studio, looks at the camera and speaks one line with natural lip sync. No on-screen text, no captions, no music.";
const LINES = {
  zh: ["Mandarin Chinese (Putonghua)", "睫毛想要自然，又怕压眼？来店里，我们先帮你试一小撮。"],
  yue: ["Cantonese as spoken in Hong Kong, not Mandarin", "想啲眼睫毛自然啲，又怕焗住對眼？過嚟舖頭，我哋幫你試咗先。"],
};
// One paid request per language per instance, also when the caller retries.
const jobs = (globalThis.__voiceCheck ??= {});

async function call(path, body) {
  const res = await fetch(`${API}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": process.env.GEMINI_API_KEY,
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(280_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(String(json.error?.message ?? res.status).slice(0, 400));
    error.status = res.status;
    throw error;
  }
  return json;
}

async function generate(lang) {
  const [language, line] = LINES[lang];
  const started = Date.now();
  const made = await call("/interactions", {
    model: "gemini-omni-1.2-flash",
    input: `${SCENE} She says in ${language}, exactly: "${line}"`,
    response_format: { type: "video", aspect_ratio: "9:16", resolution: "720p" },
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  const video = (made.steps ?? [])
    .flatMap((step) => step.content ?? [])
    .find((part) => part.type === "video");
  const result = { lang, line, seconds, status: made.status, usage: made.usage ?? null };
  if (!video?.data) return { ...result, hasVideo: false, uri: Boolean(video?.uri) };
  const heard = await call("/models/gemini-3.8-flash:generateContent", {
    contents: [{ parts: [
      { inlineData: { mimeType: "video/mp4", data: video.data } },
      { text: "Transcribe the speech exactly as heard. Then state whether it is Mandarin or Cantonese, any wrong or unclear words, and whether the lips match. Do not guess the intended script." },
    ] }],
  }).then((r) => r.candidates?.[0]?.content?.parts?.map((p) => p.text).join(""))
    .catch((e) => `transcription failed: ${e.message}`);
  return { ...result, hasVideo: true, base64Length: video.data.length, heard, data: video.data };
}

export default async function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  const url = new URL(req.url, "http://local");
  const lang = url.searchParams.get("lang");
  if (process.env.VERCEL_ENV !== "preview" || !Object.hasOwn(LINES, lang ?? "")) {
    return res.status(404).json({ ok: false });
  }
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ ok: false, reason: "NO_KEY" });
  const part = url.searchParams.get("part");
  if (part !== null && !jobs[lang]) return res.status(409).json({ ok: false, reason: "NOT_IN_MEMORY" });
  jobs[lang] ??= generate(lang).catch((e) => ({ failed: true, status: e.status, message: e.message }));
  const { data, ...info } = await jobs[lang];
  if (part !== null) {
    const size = 3_000_000;
    return res.status(200).send((data ?? "").slice(Number(part) * size, (Number(part) + 1) * size));
  }
  return res.status(200).json(info);
}
