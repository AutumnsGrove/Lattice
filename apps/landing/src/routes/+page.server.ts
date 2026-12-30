import type { ServerLoad } from "@sveltejs/kit";
import { buildGroveAdminUrl } from "@autumnsgrove/lattice/utils";
import { loadChannelMessages } from "@autumnsgrove/lattice/services";
import { env as cloudflareEnv } from "cloudflare:workers";

export const load: ServerLoad = async ({ locals, platform }) => {
  let groveUrl: string | null = null;

  // If logged in, find their grove
  if (locals.user?.email && cloudflareEnv.DB) {
    try {
      // Use LOWER() for case-insensitive email matching
      // Session might return "Autumn@Grove.Place" but DB stores "autumn@grove.place"
      const tenant = await cloudflareEnv.DB.prepare(
        "SELECT subdomain FROM tenants WHERE LOWER(email) = LOWER(?) LIMIT 1",
      )
        .bind(locals.user.email)
        .first<{ subdomain: string }>();

      if (tenant?.subdomain) {
        groveUrl = buildGroveAdminUrl(tenant.subdomain);
      }
    } catch {
      // No grove yet - that's fine
    }
  }

  // Fallback for logged-in users without a grove: link to Plant for signup
  // This prevents Header from falling back to relative "/arbor" (which becomes grove.place/arbor)
  if (locals.user && !groveUrl) {
    groveUrl = "https://plant.grove.place";
  }

  // Fetch landing-channel messages
  const messages = cloudflareEnv.DB
    ? await loadChannelMessages(cloudflareEnv.DB, "landing").catch(() => [])
    : [];

  return {
    groveUrl,
    messages,
  };
};
