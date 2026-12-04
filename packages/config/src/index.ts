import { z } from "zod";

const num = (def: number) => z.coerce.number().default(def);

const llmProvider = z.enum(["openai", "anthropic", "openai-compatible"]);

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  API_ORIGIN: z.string().url().default("http://localhost:4000"),
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  API_PORT: num(4000),
  BETTER_AUTH_SECRET: z.string().min(32).optional(),
  BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),

  R2_ACCOUNT_ID: z.string().optional(),
  R2_BUCKET: z.string().default("polify-private"),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),

  FIRECRAWL_API_KEY: z.string().trim().optional(),
  FIRECRAWL_API_URL: z.string().url().default("https://api.firecrawl.dev"),
  FIRECRAWL_USD_PER_CREDIT: z.string().default("0.001"),
  LLM_FORECAST_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("high"),
  RESEARCH_MAX_SOURCES: num(12),
  RESEARCH_MIN_SOURCES: num(2),
  /** Reprice refuses (asks for fresh research) once the forecast is older than this. */
  FORECAST_REPRICE_MAX_H: num(24),
  LLM_VISION_PROVIDER: llmProvider.default("openai"),
  LLM_VISION_MODEL: z.string().default("gpt-5-mini"),
  LLM_FORECAST_PROVIDER: llmProvider.default("openai"),
  LLM_FORECAST_MODEL: z.string().default("gpt-5"),
  OPENAI_API_KEY: z.string().trim().optional(),
  OPENAI_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
  ANTHROPIC_API_KEY: z.string().trim().optional(),
  OPENAI_COMPAT_BASE_URL: z.string().optional(),
  OPENAI_COMPAT_API_KEY: z.string().trim().optional(),

  POLYMARKET_GAMMA_URL: z.string().url().default("https://gamma-api.polymarket.com"),
  POLYMARKET_CLOB_URL: z.string().url().default("https://clob.polymarket.com"),
  KALSHI_API_URL: z.string().url().default("https://api.elections.kalshi.com/trade-api/v2"),

  POLICY_VERSION: z.string().default("v1"),
  POLICY_MIN_POINT_EDGE: z.string().default("0.03"),
  POLICY_MAX_QUOTE_AGE_S: num(30),
  FORECAST_CACHE_MAX_MIN: num(15),
  RESEARCH_SPEND_CAP_USD: z.string().default("1.50"),
  RESEARCH_RATE_LIMIT_PER_HOUR: num(20),
  UPLOAD_MAX_BYTES: num(8 * 1024 * 1024),
  UPLOAD_MAX_PIXELS: num(20_000_000),
  UPLOAD_TTL_HOURS: num(24),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/** Parse process env once. Throws a readable error listing every invalid key. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  if (cached && source === process.env) return cached;
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  if (source === process.env) cached = parsed.data;
  return parsed.data;
}

/** Versioned identifiers recorded with every forecast so reports are reproducible. */
export const PROMPT_VERSIONS = {
  extract: "extract-v1",
  forecast: "forecast-v1",
} as const;

/** Hostnames accepted at intake. Exact match after lowercasing; `www.` is stripped. */
export const VENUE_HOST_ALLOWLIST = {
  polymarket: ["polymarket.com"],
  kalshi: ["kalshi.com"],
} as const;

export const ALLOWED_IMAGE_MIME = ["image/png", "image/jpeg", "image/webp"] as const;
