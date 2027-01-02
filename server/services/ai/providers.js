/**
 * AI provider abstraction.
 *
 * Providers implement:
 *   generate({ system, prompt, maxTokens, timeoutMs }) => {
 *     text, provider, model, usage: { input_tokens, output_tokens }
 *   }
 *
 * The `local` provider is deterministic and performs no network calls. External providers are
 * optional and fail closed to the deterministic local analysis when unconfigured, slow, or
 * returning errors. API keys are read from environment only and never logged or persisted.
 */

function envNumber(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function providerConfig() {
  return {
    preferred: (process.env.ISP_AI_PROVIDER || 'local').toLowerCase(),
    model: process.env.ISP_AI_MODEL || 'gpt-4o-mini',
    baseUrl: (process.env.ISP_AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    configured: Boolean(process.env.ISP_AI_API_KEY),
    timeoutMs: envNumber('ISP_AI_TIMEOUT_MS', 15000),
    maxOutputTokens: envNumber('ISP_AI_MAX_OUTPUT_TOKENS', 600),
  };
}

const localProvider = {
  name: 'local',
  model: 'deterministic-v1',
  async generate() {
    // Local synthesis is performed by the agent's deterministic responder.
    return { text: null, provider: 'local', model: 'deterministic-v1', usage: { input_tokens: 0, output_tokens: 0 } };
  },
};

async function openaiCompatibleGenerate({ system, prompt, maxTokens, timeoutMs }) {
  const cfg = providerConfig();
  if (!process.env.ISP_AI_API_KEY) throw new Error('provider_not_configured');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || cfg.timeoutMs);
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.ISP_AI_API_KEY}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: maxTokens || cfg.maxOutputTokens,
        temperature: 0.2,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`provider_http_${res.status}${body ? `: ${body.slice(0, 160)}` : ''}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text || typeof text !== 'string') throw new Error('provider_empty_response');
    return {
      text,
      provider: 'openai_compatible',
      model: data.model || cfg.model,
      usage: {
        input_tokens: Number(data?.usage?.prompt_tokens) || 0,
        output_tokens: Number(data?.usage?.completion_tokens) || 0,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

export function getProvider(name) {
  if (name === 'openai' || name === 'openai_compatible') {
    return {
      name: 'openai_compatible',
      model: providerConfig().model,
      generate: openaiCompatibleGenerate,
    };
  }
  return localProvider;
}

/**
 * Attempt generation with the configured provider; fall back to local deterministic mode.
 * Never throws for provider failures — returns degraded metadata instead.
 */
export async function generateWithFallback({ system, prompt, maxTokens }) {
  const cfg = providerConfig();
  if (cfg.preferred === 'local') {
    return { text: null, provider: 'local', model: 'deterministic-v1', usage: { input_tokens: 0, output_tokens: 0 }, degraded: false, provider_error: null };
  }
  try {
    const provider = getProvider(cfg.preferred);
    const result = await provider.generate({ system, prompt, maxTokens: maxTokens || cfg.maxOutputTokens, timeoutMs: cfg.timeoutMs });
    return { ...result, degraded: false, provider_error: null };
  } catch (err) {
    return {
      text: null,
      provider: 'local',
      model: 'deterministic-v1',
      usage: { input_tokens: 0, output_tokens: 0 },
      degraded: true,
      provider_error: String(err?.message || err).slice(0, 200),
    };
  }
}

export function providerHealth() {
  const cfg = providerConfig();
  return {
    preferred: cfg.preferred,
    configured: cfg.preferred === 'local' ? true : cfg.configured,
    model: cfg.preferred === 'local' ? 'deterministic-v1' : cfg.model,
    fallback: 'local',
    budget: {
      daily_requests: envNumber('ISP_AI_DAILY_REQUEST_LIMIT', 200),
      daily_tokens: envNumber('ISP_AI_DAILY_TOKEN_LIMIT', 500000),
    },
  };
}
