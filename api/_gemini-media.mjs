// Direct Gemini API client for the full-video engine (#4775). One paid request
// per call: nothing here retries, the caller decides what is worth paying again.
const API = 'https://generativelanguage.googleapis.com/v1beta';
const MODELS = {
  text: 'gemini-3.8-flash', video: 'gemini-omni-1.2-flash',
  speech: 'gemini-3.8-flash-tts', music: 'lyria-3-clip-preview',
};
export const modelFor = (kind, env) => env[`GEMINI_${kind.toUpperCase()}_MODEL`] || MODELS[kind];
export const geminiConfigured = (env = process.env) => Boolean(env.GEMINI_API_KEY);

// Codes are safe to store and show to staff; provider text never leaves here,
// because it can echo prompts or account details.
export function geminiErrorCode(status, message = '') {
  if (/prohibited content|safety|blocked/i.test(message)) return 'gemini_content_blocked';
  if (status === 429) return /per\s*day|perday|daily/i.test(message) ? 'gemini_daily_limit' : 'gemini_rate_limited';
  if (status !== 400 && /billing|payment|prepay|credit/i.test(message)) return 'gemini_billing';
  if (status === 401 || status === 403) return 'gemini_key_rejected';
  if (status >= 500) return 'gemini_unavailable';
  return `gemini_http_${status}`;
}

async function call(path, body, { env = process.env, fetcher = fetch, timeoutMs = 280_000 } = {}) {
  if (!env.GEMINI_API_KEY) throw new Error('gemini_not_configured');
  let response;
  try {
    response = await fetcher(`${API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // The request may have reached Google, so it may have been charged.
    throw new Error('gemini_result_unknown');
  }
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(geminiErrorCode(response.status, `${json.error?.message ?? ''} ${JSON.stringify(json.error?.details ?? '')}`));
  return json;
}

const videoOf = (interaction) => (interaction.steps ?? [])
  .flatMap((step) => step.content ?? []).find((part) => part.type === 'video' && part.data);

export async function generateShot({ prompt, seconds, referenceImage }, options = {}) {
  const env = options.env ?? process.env;
  const made = await call('/interactions', {
    model: modelFor('video', env),
    input: [
      ...(referenceImage ? [{ type: 'image', mime_type: 'image/jpeg', data: referenceImage.toString('base64') }] : []),
      { type: 'text', text: prompt },
    ],
    response_format: { type: 'video', aspect_ratio: '9:16', resolution: '720p', duration: `${seconds}s` },
  }, options);
  const usage = made.usage?.output_tokens_by_modality?.find((item) => item.modality === 'video')?.tokens ?? null;
  const video = videoOf(made);
  // A paid clip can still be fetched by id; never shoot it again for that.
  const data = video?.data ?? (made.id ? videoOf(await call(`/interactions/${made.id}`, null, options))?.data : null);
  if (!data) throw new Error('gemini_no_video');
  return { data: Buffer.from(data, 'base64'), interactionId: made.id ?? null, videoTokens: usage, seconds };
}

const partsOf = (response) => response.candidates?.[0]?.content?.parts ?? [];

export async function askJson({ prompt, media }, options = {}) {
  const env = options.env ?? process.env;
  const response = await call(`/models/${modelFor('text', env)}:generateContent`, {
    contents: [{ role: 'user', parts: [
      ...(media ? [{ inlineData: { mimeType: media.type, data: media.data.toString('base64') } }] : []),
      { text: prompt },
    ] }],
    // Planning and transcribing follow explicit rules; long thinking only adds wait.
    generationConfig: { responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'low' } },
  }, options);
  try { return JSON.parse(partsOf(response).map((part) => part.text ?? '').join('')); } catch { throw new Error('gemini_invalid_json'); }
}

async function audio(kind, text, generationConfig, options) {
  const env = options.env ?? process.env;
  const response = await call(`/models/${modelFor(kind, env)}:generateContent`, {
    contents: [{ role: 'user', parts: [{ text }] }], generationConfig,
  }, options);
  const part = partsOf(response).find((item) => item.inlineData);
  if (!part) throw new Error(`gemini_no_${kind}`);
  return { data: Buffer.from(part.inlineData.data, 'base64'), type: part.inlineData.mimeType };
}

// The text is only what must be heard. Style notes placed next to it get read out loud.
export const speak = ({ text, voice = 'Kore' }, options = {}) => audio('speech', text, {
  responseModalities: ['AUDIO'],
  speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
}, options);

export const composeMusic = ({ prompt }, options = {}) => audio('music', prompt, { responseModalities: ['AUDIO', 'TEXT'] }, options);

export function listen({ media, brandHint = '' }, options = {}) {
  return askJson({ media, prompt: `Transcribe the speech exactly as heard; do not correct it to likely words. JSON only: {"language":"cmn|yue|en|other","text":string,"pinyin":string,"phrases":[{"start":number,"end":number,"text":string}]}. pinyin: every syllable without tone marks, separated by spaces, written from the sound alone. phrases: at most 10 characters each, times in seconds with two decimals.${brandHint}` }, options);
}
