// Picks the API client for a job's provider. Clients are created lazily, so a
// provider's key is only required when a job actually uses that provider.
import { createDashScopeClient } from "./dashscope.ts";
import { config } from "./env.ts";
import { createFalClient, type ProviderApi } from "./fal.ts";

export const PROVIDERS = ["fal", "dashscope"] as const;
export type ProviderName = (typeof PROVIDERS)[number];

export function providerClients(): (provider: string) => ProviderApi {
  const cache = new Map<string, ProviderApi>();
  return (provider: string) => {
    let client = cache.get(provider);
    if (!client) {
      if (provider === "fal") client = createFalClient(config.falKey);
      else if (provider === "dashscope") client = createDashScopeClient(config.dashscopeKey, config.dashscopeBaseUrl);
      else throw new Error(`unknown provider: ${provider}`);
      cache.set(provider, client);
    }
    return client;
  };
}
