import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { count, eq } from "drizzle-orm";
import { createApp } from "../../src/app.ts";
import { createAuth } from "../../src/auth/auth.ts";
import { ensureBootstrapAdmin, ensureSchemaExtras } from "../../src/auth/setup.ts";
import type { BootstrapResult } from "../../src/auth/setup.ts";
import type { Config } from "../../src/env.ts";
import * as schema from "../../src/storage/schema.ts";
import { createStorage } from "../../src/storage/index.ts";
import type { Storage } from "../../src/storage/index.ts";
import { errorOf, jsonBody, objectAt, stringAt } from "../helpers/body.ts";
import { makeTestConfig } from "../helpers/config.ts";
import { createNoopEngines } from "../helpers/engines.ts";
import { createCookieJar, request, signIn } from "../helpers/request.ts";
import { seedUser } from "../helpers/seed.ts";
import { createTempDatabase } from "../helpers/temp.ts";

interface FirstRunHarness {
  app: ReturnType<typeof createApp>;
  storage: Storage;
  config: Config;
  auth: ReturnType<typeof createAuth>;
  bootstrap: BootstrapResult;
  close(): Promise<void>;
}

async function createFirstRunHarness(
  configOverrides: Partial<Config> = {},
  seed?: (storage: Storage, auth: ReturnType<typeof createAuth>) => Promise<void>,
): Promise<FirstRunHarness> {
  const temp = createTempDatabase();

  const config = makeTestConfig({
    dbPath: temp.dbPath,
    dataDir: temp.directory,
    storageKind: "sqlite",
    adminEmail: undefined,
    adminPassword: undefined,
    ...configOverrides,
  });

  const storage = await createStorage({ kind: "sqlite", dbPath: config.dbPath });

  try {
    await ensureSchemaExtras(storage, config.timezone);

    const auth = createAuth(storage.db, {
      baseUrl: config.baseUrl,
      port: config.port,
      secret: config.authSecret,
      trustedProxies: config.trustedProxies,
      sessionDays: config.sessionDays,
    });

    if (seed) await seed(storage, auth);

    const bootstrap = await ensureBootstrapAdmin(storage, config, auth);
    const engines = createNoopEngines();
    const app = createApp({ storage, config, auth, engines, staticUi: false });

    return {
      app,
      storage,
      config,
      auth,
      bootstrap,
      async close() {
        engines.monitor.stop();
        engines.notification.stop();
        engines.backup.stop();
        engines.archive.stop();

        try {
          await storage.close();
        } finally {
          await temp.cleanup();
        }
      },
    };
  } catch (err) {
    await storage.close();
    await temp.cleanup();
    throw err;
  }
}

async function countRows(storage: Storage): Promise<{ users: number; admins: number }> {
  const users = await storage.db.select({ n: count() }).from(schema.user);

  const admins = await storage.db
    .select({ n: count() })
    .from(schema.user)
    .where(eq(schema.user.role, "admin"));

  return { users: Number(users[0]?.n ?? 0), admins: Number(admins[0]?.n ?? 0) };
}

describe("first-run setup", () => {
  let harness: FirstRunHarness | null = null;

  beforeAll(async () => {
    harness = await createFirstRunHarness();
  });

  afterAll(async () => {
    await harness?.close();
    harness = null;
  });

  it("opens setup and leaves the database without users when env credentials are unset", async () => {
    const h = harness!;

    expect(h.bootstrap.status).toBe("setup-required");
    expect(await countRows(h.storage)).toEqual({ users: 0, admins: 0 });

    const status = await request(h.app, "/api/setup");

    expect(status.status).toBe(200);
    expect(status.headers.get("cache-control")).toBe("no-store");
    expect((await jsonBody(status)).required).toBe(true);

    const me = await request(h.app, "/v1/me");

    expect(me.status).toBe(401);
  });

  it("rejects a setup mutation without the CSRF marker or from a foreign origin", async () => {
    const h = harness!;

    const noMarker = await request(h.app, "/api/setup", {
      method: "POST",
      body: { email: "founder@example.test", password: "FounderPass123!" },
      csrf: false,
    });

    expect(noMarker.status).toBe(403);
    expect(errorOf(await jsonBody(noMarker))).toContain("X-Kinglet-Request");

    const foreign = await request(h.app, "/api/setup", {
      method: "POST",
      body: { email: "founder@example.test", password: "FounderPass123!" },
      headers: { origin: "https://evil.example" },
    });

    expect(foreign.status).toBe(403);
    expect(errorOf(await jsonBody(foreign))).toBe("cross-origin request rejected");
    expect(await countRows(h.storage)).toEqual({ users: 0, admins: 0 });
  });

  it("does not let an arbitrary Bearer token bypass CSRF or origin checks on setup", async () => {
    const h = harness!;

    const noMarker = await request(h.app, "/api/setup", {
      method: "POST",
      body: { email: "founder@example.test", password: "FounderPass123!" },
      bearer: "fake-token",
      csrf: false,
    });

    expect(noMarker.status).toBe(403);
    expect(errorOf(await jsonBody(noMarker))).toContain("X-Kinglet-Request");

    const foreign = await request(h.app, "/api/setup", {
      method: "POST",
      body: { email: "founder@example.test", password: "FounderPass123!" },
      bearer: "fake-token",
      headers: { origin: "https://evil.example" },
      csrf: true,
    });

    expect(foreign.status).toBe(403);
    expect(errorOf(await jsonBody(foreign))).toBe("cross-origin request rejected");
    expect(await countRows(h.storage)).toEqual({ users: 0, admins: 0 });
  });

  it("validates the email and password before creating an account", async () => {
    const h = harness!;

    const badEmail = await request(h.app, "/api/setup", {
      method: "POST",
      body: { email: "not-an-email", password: "FounderPass123!" },
    });

    expect(badEmail.status).toBe(400);
    expect(errorOf(await jsonBody(badEmail))).toContain("valid email");

    const weakPassword = await request(h.app, "/api/setup", {
      method: "POST",
      body: { email: "founder@example.test", password: "short" },
    });

    expect(weakPassword.status).toBe(400);
    expect(errorOf(await jsonBody(weakPassword))).toContain("12 characters");
    expect(await countRows(h.storage)).toEqual({ users: 0, admins: 0 });
  });

  it("creates the first administrator, signs them in, and closes setup", async () => {
    const h = harness!;
    const jar = createCookieJar();

    const created = await request(h.app, "/api/setup", {
      method: "POST",
      body: {
        email: "Founder@Example.Test",
        name: "Founder",
        password: "FounderPass123!",
      },
    });

    jar.absorb(created);

    expect(created.status).toBe(201);
    const createdBody = await jsonBody(created);

    expect(createdBody.ok).toBe(true);
    expect(createdBody.signedIn).toBe(true);
    expect(jar.size).toBeGreaterThan(0);
    expect((await countRows(h.storage)).users).toBe(1);

    const me = await request(h.app, "/v1/me", { cookies: jar });

    expect(me.status).toBe(200);

    const body = await jsonBody(me);
    const user = objectAt(body.user, "user");

    expect(user.email).toBe("founder@example.test");
    expect(user.name).toBe("Founder");
    expect(user.role).toBe("admin");

    // The fresh session must carry the admin role immediately (not the
    // default role the sign-up call cached).
    const adminRead = await request(h.app, "/v1/users", { cookies: jar });

    expect(adminRead.status).toBe(200);

    const status = await request(h.app, "/api/setup");

    expect((await jsonBody(status)).required).toBe(false);

    // Once closed, setup returns 409 even for an empty or invalid body.
    const emptyAfterClose = await request(h.app, "/api/setup", {
      method: "POST",
      body: {},
    });

    expect(emptyAfterClose.status).toBe(409);
    expect(errorOf(await jsonBody(emptyAfterClose))).toContain("already been completed");

    const again = await request(h.app, "/api/setup", {
      method: "POST",
      body: { email: "second@example.test", password: "SecondPass123!" },
    });

    expect(again.status).toBe(409);
    expect(errorOf(await jsonBody(again))).toContain("already been completed");
    expect(await countRows(h.storage)).toEqual({ users: 1, admins: 1 });
  });

  it("keeps setup closed and bootstraps when both env credentials are configured", async () => {
    const h = await createFirstRunHarness({
      adminEmail: "env-admin@example.test",
      adminPassword: "EnvAdminPass123!",
    });

    try {
      expect(h.bootstrap).toEqual({
        status: "bootstrapped",
        adminEmail: "env-admin@example.test",
      });
      expect(await countRows(h.storage)).toEqual({ users: 1, admins: 1 });

      const status = await request(h.app, "/api/setup");

      expect((await jsonBody(status)).required).toBe(false);

      const attempt = await request(h.app, "/api/setup", {
        method: "POST",
        body: { email: "visitor@example.test", password: "VisitorPass123!" },
      });

      expect(attempt.status).toBe(409);
      expect(await countRows(h.storage)).toEqual({ users: 1, admins: 1 });
    } finally {
      await h.close();
    }
  });

  it("does not auto-bootstrap when only KINGLET_ADMIN_EMAIL is set", async () => {
    const h = await createFirstRunHarness({ adminEmail: "env-admin@example.test" });

    try {
      expect(h.bootstrap.status).toBe("setup-required");
      expect(await countRows(h.storage)).toEqual({ users: 0, admins: 0 });

      const status = await request(h.app, "/api/setup");

      expect((await jsonBody(status)).required).toBe(true);
    } finally {
      await h.close();
    }
  });

  it("does not auto-bootstrap when only KINGLET_ADMIN_PASSWORD is set", async () => {
    const h = await createFirstRunHarness({ adminPassword: "EnvAdminPass123!" });

    try {
      expect(h.bootstrap.status).toBe("setup-required");
      expect(await countRows(h.storage)).toEqual({ users: 0, admins: 0 });

      const status = await request(h.app, "/api/setup");

      expect((await jsonBody(status)).required).toBe(true);
    } finally {
      await h.close();
    }
  });

  it("keeps public setup closed on a populated database with a non-admin user", async () => {
    const h = await createFirstRunHarness({}, async (storage, auth) => {
      await seedUser(auth, storage, {
        email: "existing-member@example.test",
        role: "member",
      });
    });

    try {
      expect(h.bootstrap.status).toBe("recovery-required");
      expect(await countRows(h.storage)).toEqual({ users: 1, admins: 0 });

      const status = await request(h.app, "/api/setup");

      expect((await jsonBody(status)).required).toBe(false);

      const attempt = await request(h.app, "/api/setup", {
        method: "POST",
        body: { email: "attacker@example.test", password: "AttackerPass123!" },
      });

      expect(attempt.status).toBe(409);
      expect(await countRows(h.storage)).toEqual({ users: 1, admins: 0 });
    } finally {
      await h.close();
    }
  });

  it("keeps public setup closed when the only administrator is banned", async () => {
    const h = await createFirstRunHarness({}, async (storage, auth) => {
      const admin = await seedUser(auth, storage, {
        email: "banned-admin@example.test",
        role: "admin",
      });

      await storage.db
        .update(schema.user)
        .set({ banned: true })
        .where(eq(schema.user.id, admin.id));
    });

    try {
      expect(h.bootstrap.status).toBe("recovery-required");

      const status = await request(h.app, "/api/setup");

      expect((await jsonBody(status)).required).toBe(false);

      const attempt = await request(h.app, "/api/setup", {
        method: "POST",
        body: { email: "attacker@example.test", password: "AttackerPass123!" },
      });

      expect(attempt.status).toBe(409);
    } finally {
      await h.close();
    }
  });

  it("promotes and unbans an existing account via env bootstrap while keeping its password", async () => {
    let originalPassword = "";

    const h = await createFirstRunHarness(
      {
        adminEmail: "recover-me@example.test",
        adminPassword: "DifferentEnvPassword123!",
      },
      async (storage, auth) => {
        const existing = await seedUser(auth, storage, {
          email: "recover-me@example.test",
          role: "member",
        });

        originalPassword = existing.password;

        await storage.db
          .update(schema.user)
          .set({ banned: true })
          .where(eq(schema.user.id, existing.id));
      },
    );

    try {
      expect(h.bootstrap).toEqual({
        status: "bootstrapped",
        adminEmail: "recover-me@example.test",
      });

      const oldPass = await signIn(h.app, "recover-me@example.test", originalPassword);

      expect(oldPass.response.status).toBe(200);

      const me = await request(h.app, "/v1/me", { cookies: oldPass.jar });

      expect(me.status).toBe(200);
      expect(objectAt((await jsonBody(me)).user, "user").role).toBe("admin");

      const envPass = await signIn(h.app, "recover-me@example.test", "DifferentEnvPassword123!");

      expect(envPass.response.status).toBe(401);
    } finally {
      await h.close();
    }
  });

  it("allows only one administrator when setup requests race", async () => {
    const h = await createFirstRunHarness();

    try {
      const payloads = [
        { email: "first@example.test", password: "FirstPass123!" },
        { email: "second@example.test", password: "SecondPass123!" },
      ];

      const responses = await Promise.all(
        payloads.map((body) => request(h.app, "/api/setup", { method: "POST", body })),
      );

      expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
      expect(responses.filter((response) => response.status === 409)).toHaveLength(1);
      expect(await countRows(h.storage)).toEqual({ users: 1, admins: 1 });

      const winnerIndex = responses.findIndex((response) => response.status === 201);
      const jar = createCookieJar();

      jar.absorb(responses[winnerIndex]!);

      const me = await request(h.app, "/v1/me", { cookies: jar });

      expect(me.status).toBe(200);
      expect(stringAt(objectAt((await jsonBody(me)).user, "user").email, "email")).toBe(
        payloads[winnerIndex]!.email,
      );
    } finally {
      await h.close();
    }
  });

  it("rate limits setup attempts per client and sends Retry-After", async () => {
    const h = await createFirstRunHarness();

    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        const res = await request(h.app, "/api/setup", {
          method: "POST",
          body: { email: "bad", password: "short" },
        });

        expect(res.status, `attempt ${attempt + 1}`).toBe(400);
      }

      const limited = await request(h.app, "/api/setup", {
        method: "POST",
        body: { email: "bad", password: "short" },
      });

      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("30");
    } finally {
      await h.close();
    }
  });

  it("ignores spoofed X-Kinglet-Client-Ip and keys on X-Forwarded-For behind trusted proxies", async () => {
    const h = await createFirstRunHarness({ trustedProxies: ["172.30.0.10/32"] });

    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        const res = await request(h.app, "/api/setup", {
          method: "POST",
          body: { email: "bad", password: "short" },
          headers: {
            "x-kinglet-client-ip": `198.51.100.${attempt}`,
            "x-forwarded-for": "198.51.100.250, 203.0.113.5, 172.30.0.10",
          },
        });

        expect(res.status, `attempt ${attempt + 1}`).toBe(400);
      }

      // Rotating X-Kinglet-Client-Ip and the leftmost spoofed XFF hop must not
      // evade the limit for 203.0.113.5.
      const blocked = await request(h.app, "/api/setup", {
        method: "POST",
        body: { email: "bad", password: "short" },
        headers: {
          "x-kinglet-client-ip": "198.51.100.99",
          "x-forwarded-for": "198.51.100.99, 203.0.113.5, 172.30.0.10",
        },
      });

      expect(blocked.status).toBe(429);

      // A different untrusted client behind the same proxy gets its own bucket.
      const otherClient = await request(h.app, "/api/setup", {
        method: "POST",
        body: { email: "bad", password: "short" },
        headers: {
          "x-forwarded-for": "203.0.113.6, 172.30.0.10",
        },
      });

      expect(otherClient.status).toBe(400);
    } finally {
      await h.close();
    }
  });

  it("returns a generic error instead of internal details when account creation fails unexpectedly", async () => {
    const h = await createFirstRunHarness();

    try {
      const spy = vi.spyOn(h.auth.api, "signUpEmail");

      spy.mockRejectedValueOnce(new Error("SQLITE_BUSY: internal database detail"));

      const response = await request(h.app, "/api/setup", {
        method: "POST",
        body: { email: "founder@example.test", password: "FounderPass123!" },
      });

      expect(response.status).toBe(500);
      expect(errorOf(await jsonBody(response))).toBe("could not create the administrator");
      expect(await countRows(h.storage)).toEqual({ users: 0, admins: 0 });
    } finally {
      await h.close();
    }
  });

  it("cleans up the orphan user and claim if promotion fails, allowing retry", async () => {
    const h = await createFirstRunHarness();

    try {
      const updateSpy = vi.spyOn(h.storage.db, "update");

      updateSpy.mockImplementationOnce(() => {
        throw new Error("injected promotion failure");
      });

      try {
        const failed = await request(h.app, "/api/setup", {
          method: "POST",
          body: { email: "retry@example.test", password: "RetryPass123!" },
        });

        expect(failed.status).toBe(500);
      } finally {
        updateSpy.mockRestore();
      }

      expect(await countRows(h.storage)).toEqual({ users: 0, admins: 0 });

      const claimRows = await h.storage.db
        .select({ key: schema.appMeta.key })
        .from(schema.appMeta)
        .where(eq(schema.appMeta.key, "initial_admin_claim"));

      expect(claimRows).toHaveLength(0);

      const retried = await request(h.app, "/api/setup", {
        method: "POST",
        body: { email: "retry@example.test", password: "RetryPass123!" },
      });

      expect(retried.status).toBe(201);
      expect(await countRows(h.storage)).toEqual({ users: 1, admins: 1 });
    } finally {
      await h.close();
    }
  });
});
