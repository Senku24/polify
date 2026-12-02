import type { Env } from "@polify/config";
import { AnthropicProvider } from "./llm/anthropic";
import { OpenAICompatibleProvider } from "./llm/openai-compatible";
import { FirecrawlSearch } from "./search/firecrawl";
import type { LlmProvider, SearchProvider } from "./index";

export interface Providers {
  /** Null with a reason when the deployment has no credentials for it. */
  forecast: LlmProvider | null;
  search: SearchProvider | null;
  missing: string[];
}

function llmFor(kind: "anthropic" | "openai-compatible", env: Env): LlmProvider | null {
  if (kind === "anthropic") return env.ANTHROPIC_API_KEY ? new AnthropicProvider({ apiKey: env.ANTHROPIC_API_KEY }) : null;
  return env.OPENAI_COMPAT_BASE_URL
    ? new OpenAICompatibleProvider({ baseUrl: env.OPENAI_COMPAT_BASE_URL, apiKey: env.OPENAI_COMPAT_API_KEY })
    : null;
}

/** Build providers from env; missing credentials are reported rather than thrown so the worker can block requests clearly. */
export function createProviders(env: Env): Providers {
  const forecast = llmFor(env.LLM_FORECAST_PROVIDER, env);
  const search = env.FIRECRAWL_API_KEY
    ? new FirecrawlSearch({ apiKey: env.FIRECRAWL_API_KEY, baseUrl: env.FIRECRAWL_API_URL, usdPerCredit: Number(env.FIRECRAWL_USD_PER_CREDIT) })
    : null;
  const missing: string[] = [];
  if (!forecast) missing.push(env.LLM_FORECAST_PROVIDER === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_COMPAT_BASE_URL");
  if (!search) missing.push("FIRECRAWL_API_KEY");
  return { forecast, search, missing };
}
