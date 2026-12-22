import { BlockList, isIP } from "node:net";
import type { Hono } from "hono";
import type { Config } from "../env.ts";
import { isJsonObject, isString } from "../json.ts";
import type { Storage } from "../storage/index.ts";
import type { KingletAuth } from "./auth.ts";
import { createSetupLimiter } from "./setup-limit.ts";
import { createInitialAdmin, isSetupRequired } from "./setup.ts";
import type { AppEnv } from "./middleware.ts";

interface NormalizedIp {
  address: string;
  family: 4 | 6;
}

function normalizeIp(raw: string): NormalizedIp | null {
  const trimmed = raw
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();

  if (!trimmed) return null;

  const mapped = trimmed.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);

  if (mapped?.[1] && isIP(mapped[1]) === 4) {
    return { address: mapped[1], family: 4 };
  }

  const family = isIP(trimmed);

  if (family === 4 || family === 6) {
    return { address: trimmed, family };
  }

  return null;
}

function createTrustedProxyMatcher(entries: readonly string[]): (rawIp: string) => boolean {
  const list = new BlockList();
  let hasEntries = false;

  for (const entry of entries) {
    const trimmed = entry.trim();

    if (!trimmed) continue;

    if (trimmed.includes("/")) {
      const parts = trimmed.split("/");

      if (parts.length !== 2) continue;

      const parsed = normalizeIp(parts[0] ?? "");
      const prefixText = (parts[1] ?? "").trim();

      if (!parsed || !/^\d+$/.test(prefixText)) continue;

      const prefix = Number.parseInt(prefixText, 10);
      const maxPrefix = parsed.family === 4 ? 32 : 128;

      if (prefix < 0 || prefix > maxPrefix) continue;

      list.addSubnet(parsed.address, prefix, parsed.family === 4 ? "ipv4" : "ipv6");
      hasEntries = true;
      continue;
    }

    const parsed = normalizeIp(trimmed);

    if (!parsed) continue;

    list.addAddress(parsed.address, parsed.family === 4 ? "ipv4" : "ipv6");
    hasEntries = true;
  }

  return (rawIp: string) => {
    if (!hasEntries) return false;

    const parsed = normalizeIp(rawIp);

    if (!parsed) return false;

    return list.check(parsed.address, parsed.family === 4 ? "ipv4" : "ipv6");
  };
}

function resolveClientKey(
  derivedIp: string | undefined,
  forwardedFor: string | undefined,
  hasTrustedProxies: boolean,
  isTrustedProxy: (rawIp: string) => boolean,
): string {
  if (!hasTrustedProxies) {
    return derivedIp?.trim() || "unknown";
  }

  // Behind trusted proxies, ignore x-kinglet-client-ip and walk
  // X-Forwarded-For from right to left, skipping trusted proxy hops.
  const hops = (forwardedFor ?? "").split(",");

  for (let i = hops.length - 1; i >= 0; i--) {
    const candidate = (hops[i] ?? "").trim();

    if (!candidate) continue;

    if (isTrustedProxy(candidate)) continue;

    const parsed = normalizeIp(candidate);

    return parsed ? parsed.address : candidate;
  }

  return "unknown";
}

/**
 * Public first-run onboarding endpoints. These only create anything on a fresh
 * install (zero users in the database) when KINGLET_ADMIN_EMAIL /
 * KINGLET_ADMIN_PASSWORD were not both configured. Mounted before /v1 auth
 * middleware; the caller applies JSON limits, the CSRF mutation guard, and
 * no-store headers.
 */
export function registerSetupRoutes(
  app: Hono<AppEnv>,
  storage: Storage,
  config: Config,
  auth: KingletAuth,
): void {
  const hasTrustedProxies = config.trustedProxies.length > 0;
  const isTrustedProxy = createTrustedProxyMatcher(config.trustedProxies);
  const limiter = createSetupLimiter();

  app.get("/api/setup", async (c) => {
    return c.json({ required: await isSetupRequired(storage, config) });
  });

  app.post("/api/setup", async (c) => {
    const clientKey = resolveClientKey(
      c.req.header("x-kinglet-client-ip"),
      c.req.header("x-forwarded-for"),
      hasTrustedProxies,
      isTrustedProxy,
    );

    if (!limiter.allow(clientKey)) {
      c.header("retry-after", "30");

      return c.json({ error: "too many setup attempts — try again in a minute" }, 429);
    }

    const body: unknown = await c.req.json().catch(() => null);

    if (!isJsonObject(body)) return c.json({ error: "invalid JSON body" }, 400);

    const email = isString(body.email) ? body.email : "";
    const password = isString(body.password) ? body.password : "";
    const name = isString(body.name) ? body.name : undefined;

    // Sign-up/sign-in don't need the caller's cookies; dropping them also keeps
    // a stale session cookie from influencing the fresh administrator session.
    const authHeaders = new Headers(c.req.raw.headers);

    authHeaders.delete("cookie");

    const result = await createInitialAdmin(storage, config, auth, authHeaders, {
      email,
      password,
      name,
    });

    if (!result.ok) return c.json({ error: result.error }, result.status);

    if (result.sessionHeaders) {
      for (const cookie of result.sessionHeaders.getSetCookie()) {
        c.header("set-cookie", cookie, { append: true });
      }
    }

    return c.json({ ok: true, signedIn: result.signedIn }, 201);
  });
}
