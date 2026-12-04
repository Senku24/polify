import type { Env } from "@polify/config";
import { AnthropicProvider } from "./llm/anthropic";
import { OpenAICompatibleProvider, OpenAIProvider } from "./llm/openai-compatible";
import { FirecrawlSearch } from "./search/firecrawl";
import type { LlmProvider, SearchProvider } from "./index";

export interface Providers {
  /** Null with a reason when the deployment has no credentials for it. */
  forecast: LlmProvider | null;
  search: SearchProvider | null;
  missing: string[];
}

const KEY_FOR: Record<Env["LLM_FORECAST_PROVIDER"], string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  "openai-compatible": "OPENAI_COMPAT_BASE_URL",
};

function llmFor(kind: Env["LLM_FORECAST_PROVIDER"], env: Env): LlmProvider | null {
  if (kind === "openai") return env.OPENAI_API_KEY ? new OpenAIProvider({ apiKey: env.OPENAI_API_KEY, baseUrl: env.OPENAI_BASE_URL }) : null;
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
  if (!forecast) missing.push(KEY_FOR[env.LLM_FORECAST_PROVIDER]);
  if (!search) missing.push("FIRECRAWL_API_KEY");
  return { forecast, search, missing };
}
