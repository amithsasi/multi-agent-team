// ═══════════════════════════════════════════════════════════════
// llm-gateway.js — Unified LLM Gateway
// ═══════════════════════════════════════════════════════════════
// This is the most important file in the project. It provides a
// single function (callAgent) that works with BOTH Claude and
// OpenAI APIs. The rest of your code never talks to the APIs
// directly — everything goes through this gateway.
//
// What it handles for you:
//   • Formats requests differently for each provider
//   • Parses responses into a consistent shape
//   • Retries on failure with exponential backoff
//   • Falls back to the alternate provider if the primary fails
//   • Logs token usage and latency for cost tracking
// ═══════════════════════════════════════════════════════════════

// ─── Provider Configurations ─────────────────────────────────
// Each provider has its own endpoint, headers, request format,
// and response format. This object abstracts those differences.

const PROVIDERS = {
  claude: {
    name: "Claude (Anthropic)",
    endpoint: "https://api.anthropic.com/v1/messages",

    // Build auth headers for Claude
    buildHeaders: (apiKey) => ({
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    }),

    // Claude expects: { model, max_tokens, system, messages }
    formatRequest: (config) => ({
      model: config.model,
      max_tokens: config.maxTokens || 4096,
      system: config.systemPrompt,
      messages: config.messages,
    }),

    // Claude returns: { content: [{ type: "text", text: "..." }], usage: {...} }
    parseResponse: (data) => {
      if (data.error) {
        throw new Error(`Claude API: ${data.error.message}`);
      }
      const text = data.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
      return {
        text,
        usage: {
          inputTokens: data.usage?.input_tokens || 0,
          outputTokens: data.usage?.output_tokens || 0,
        },
        stopReason: data.stop_reason,
      };
    },
  },

  openai: {
    name: "OpenAI",
    endpoint: "https://api.openai.com/v1/chat/completions",

    // Build auth headers for OpenAI
    buildHeaders: (apiKey) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    }),

    // OpenAI expects: { model, max_tokens, messages: [{ role: "system", ... }, ...] }
    formatRequest: (config) => ({
      model: config.model,
      max_tokens: config.maxTokens || 4096,
      messages: [
        { role: "system", content: config.systemPrompt },
        ...config.messages,
      ],
    }),

    // OpenAI returns: { choices: [{ message: { content: "..." } }], usage: {...} }
    parseResponse: (data) => {
      if (data.error) {
        throw new Error(`OpenAI API: ${data.error.message}`);
      }
      const choice = data.choices[0];
      return {
        text: choice.message.content || "",
        usage: {
          inputTokens: data.usage?.prompt_tokens || 0,
          outputTokens: data.usage?.completion_tokens || 0,
        },
        stopReason: choice.finish_reason,
      };
    },
  },
};

// ─── Retry with Exponential Backoff ──────────────────────────
// If an API call fails due to rate limiting (429) or server
// errors (500+), we wait and retry up to maxRetries times.
// The wait time doubles each attempt: 2s → 4s → 8s → ...

async function fetchWithRetry(url, options, maxRetries = 3) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url, options);

      // If rate-limited or server error, retry after waiting
      if (response.status === 429 || response.status >= 500) {
        if (attempt === maxRetries) {
          throw new Error(`API returned ${response.status} after ${maxRetries} attempts`);
        }
        const waitMs = Math.min(1000 * Math.pow(2, attempt), 30000);
        console.log(`    ⏳ API returned ${response.status}, retrying in ${waitMs / 1000}s (attempt ${attempt}/${maxRetries})...`);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        continue;
      }

      // If some other HTTP error, throw immediately
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API returned ${response.status}: ${errorBody}`);
      }

      return await response.json();
    } catch (err) {
      // Network errors (DNS failure, timeout, etc.)
      if (attempt === maxRetries) throw err;
      const waitMs = 1000 * Math.pow(2, attempt);
      console.log(`    ⏳ Network error (${err.message}), retrying in ${waitMs / 1000}s...`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

// ─── Core Gateway Function ───────────────────────────────────
// Calls a single LLM provider with the given configuration.
// Returns a normalized response object.

async function callLLM(config, apiKeys) {
  const provider = PROVIDERS[config.provider];
  if (!provider) {
    throw new Error(`Unknown provider: "${config.provider}". Use "claude" or "openai".`);
  }

  const apiKey = apiKeys[config.provider];
  if (!apiKey) {
    throw new Error(
      `Missing API key for ${provider.name}. Check your .env file.`
    );
  }

  const startTime = Date.now();

  // Make the API call
  const data = await fetchWithRetry(provider.endpoint, {
    method: "POST",
    headers: provider.buildHeaders(apiKey),
    body: JSON.stringify(provider.formatRequest(config)),
  });

  // Parse the response into our standard format
  const parsed = provider.parseResponse(data);
  const latencyMs = Date.now() - startTime;

  // Return normalized result with metadata
  return {
    ...parsed,
    meta: {
      provider: config.provider,
      model: config.model,
      latencyMs,
      timestamp: new Date().toISOString(),
    },
  };
}

// ─── Gateway with Automatic Fallback ─────────────────────────
// Tries the primary provider first. If it fails for any reason,
// automatically falls back to the alternate provider.
//
// Example: If Claude is down, it will retry with OpenAI using
// the fallback model specified in the agent config.

async function callLLMWithFallback(agentConfig, apiKeys) {
  // Build the primary request config
  const primaryConfig = {
    provider: agentConfig.provider,
    model: agentConfig.model,
    systemPrompt: agentConfig.systemPrompt,
    messages: agentConfig.messages,
    maxTokens: agentConfig.maxTokens,
  };

  try {
    return await callLLM(primaryConfig, apiKeys);
  } catch (primaryError) {
    // If no fallback is configured, re-throw
    if (!agentConfig.fallbackProvider || !agentConfig.fallbackModel) {
      throw primaryError;
    }

    console.log(`    ⚠️  Primary failed (${agentConfig.provider}/${agentConfig.model}): ${primaryError.message}`);
    console.log(`    🔄 Falling back to ${agentConfig.fallbackProvider}/${agentConfig.fallbackModel}...`);

    // Build fallback config — same prompt and messages, different provider/model
    const fallbackConfig = {
      ...primaryConfig,
      provider: agentConfig.fallbackProvider,
      model: agentConfig.fallbackModel,
    };

    return await callLLM(fallbackConfig, apiKeys);
  }
}

// ─── Exports ─────────────────────────────────────────────────
module.exports = { callLLM, callLLMWithFallback };
