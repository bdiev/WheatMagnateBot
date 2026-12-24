'use strict';

const GEMINI_API_KEY = String(process.env.GEMINI_API_KEY || '').trim();
function parseGeminiModelList(...values) {
  return values
    .flatMap(value => String(value || '').split(','))
    .map(model => model.trim())
    .filter(Boolean)
    .filter((model, index, models) => models.indexOf(model) === index);
}

const GEMINI_MODELS = parseGeminiModelList(
  process.env.GEMINI_MODELS,
  process.env.GEMINI_MODEL,
  process.env.GEMINI_FALLBACK_MODEL,
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash'
);
const GEMINI_MODEL = GEMINI_MODELS[0] || 'gemini-2.5-flash-lite';
const MAX_RESPONSE_LENGTH = 900;
const geminiModelBackoffUntil = new Map(); // model -> unix ms

function truncateTextForChat(text, maxLength) {
  const cleanText = String(text || '').trim();
  if (!Number.isFinite(maxLength) || maxLength <= 0 || cleanText.length <= maxLength) {
    return cleanText;
  }

  const suffix = '... [truncated]';
  const limit = Math.max(0, maxLength - suffix.length);
  const clipped = cleanText.slice(0, limit).replace(/\s+\S*$/, '').trim();
  return `${clipped || cleanText.slice(0, limit).trim()}${suffix}`;
}

async function requestGeminiModel(model, question, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  let response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': GEMINI_API_KEY
        },
        signal: controller.signal,
        body: JSON.stringify({
          system_instruction: {
            parts: [{
              text: options.systemInstruction ||
                'Answer in English. Be concise and direct. Use plain text only, no Markdown. Give at most 2 short sentences.'
            }]
          },
          contents: [{
            role: 'user',
            parts: [{ text: question }]
          }],
          generationConfig: {
            temperature: options.temperature ?? 0.4,
            maxOutputTokens: options.maxOutputTokens ?? 120
          }
        })
      }
    );
  } finally {
    clearTimeout(timeout);
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data?.error?.message || `Gemini request failed with HTTP ${response.status}`);
    err.status = response.status;
    err.geminiCode = data?.error?.status || null;
    err.model = model;
    throw err;
  }

  const answer = data?.candidates?.[0]?.content?.parts
    ?.map(part => part.text || '')
    .join('\n')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!answer) {
    throw new Error('Gemini returned no answer');
  }
  return truncateTextForChat(answer, options.maxResponseLength ?? MAX_RESPONSE_LENGTH);
}

function getGeminiRetryDelayMs(err) {
  const message = String(err?.message || '');
  const match = message.match(/retry in\s+([\d.]+)\s*(ms|s|sec|seconds?)/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return match[2].toLowerCase() === 'ms' ? value : value * 1000;
}

function markGeminiModelBackoff(model, err) {
  let delayMs = null;
  if (err?.status === 429) {
    delayMs = getGeminiRetryDelayMs(err) ?? 60_000;
  } else if (err?.status === 404 || err?.status === 400 || err?.status === 403) {
    delayMs = 30 * 60_000;
  }
  if (!delayMs) return;
  const until = Date.now() + Math.min(delayMs + 1_000, 30 * 60_000);
  geminiModelBackoffUntil.set(model, until);
  console.log(`[Gemini] Backing off ${model} for ${Math.ceil((until - Date.now()) / 1000)}s.`);
}

async function askGemini(question, options = {}) {
  if (!GEMINI_API_KEY) {
    throw new Error('Gemini API key is not configured');
  }

  const configuredModels = options.models?.length
    ? [...new Set(options.models.filter(Boolean))]
    : GEMINI_MODELS;
  const now = Date.now();
  const models = configuredModels.filter(model => (geminiModelBackoffUntil.get(model) || 0) <= now);
  if (models.length === 0) {
    throw new Error('All Gemini models are temporarily rate-limited or unavailable');
  }
  let lastError = null;

  for (const model of models) {
    const attempts = options.attemptsPerModel ?? 2;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const answer = await requestGeminiModel(model, question, options);
        if (model !== models[0]) {
          console.log(`[Gemini] Used alternate model ${model}.`);
        }
        return answer;
      } catch (err) {
        lastError = err;
        const quotaOrAccess =
          err?.status === 400 ||
          err?.status === 403 ||
          err?.status === 404 ||
          err?.status === 429 ||
          /quota|rate|limit|not found|not supported|permission/i.test(String(err?.message || ''));
        const retryable =
          err?.status === 500 ||
          err?.status === 503 ||
          err?.name === 'AbortError' ||
          /network|fetch failed|ECONNRESET|ETIMEDOUT/i.test(String(err?.message || ''));
        console.log(
          `[Gemini] ${model} attempt ${attempt}/${attempts} failed: ` +
          `${err?.status || err?.name || 'error'} ${err.message}`
        );
        if (quotaOrAccess) {
          markGeminiModelBackoff(model, err);
          break;
        }
        if (!retryable || attempt === attempts) break;
        await new Promise(resolve => setTimeout(resolve, attempt * 1_500));
      }
    }
  }

  throw lastError || new Error('All Gemini models failed');
}

function classifyGeminiError(err) {
  const message = String(err?.message || '');
  const status = Number(err?.status) || 0;
  if (err?.name === 'AbortError') return 'TIMEOUT';
  if (status === 400) return 'BAD_REQUEST';
  if (status === 401 || status === 403) return 'AUTH';
  if (status === 404) return 'MODEL';
  if (status === 429) return 'QUOTA';
  if (status >= 500) return 'GEMINI_DOWN';
  if (/fetch is not defined/i.test(message)) return 'NODE_VERSION';
  if (/ENOTFOUND|ECONNRESET|ETIMEDOUT|network|fetch failed/i.test(message)) return 'NETWORK';
  return 'UNKNOWN';
}

module.exports = { GEMINI_API_KEY, GEMINI_MODEL, GEMINI_MODELS, askGemini, classifyGeminiError };
