import { and, count, eq, notExists, sql } from "drizzle-orm";
import { isAPIError } from "better-auth/api";
import type { Config } from "../env.ts";
import type { Storage } from "../storage/index.ts";
import * as schema from "../storage/schema.ts";
import type { KingletAuth } from "./auth.ts";
import { uuidv7 } from "./ids.ts";
import { passwordProblem } from "./password.ts";

/**
 * Boot-time setup: the default project and the bootstrap administrator.
 * Better Auth owns users/sessions/passwords; we only promote the first login
 * to the admin role.
 *
 * When both KINGLET_ADMIN_EMAIL and KINGLET_ADMIN_PASSWORD are set, boot
 * creates (or promotes) that administrator. Otherwise, a fresh database with
 * zero users opens the web onboarding screen; an existing database with users
 * but no active administrator requires env bootstrap to recover.
 */

export type BootstrapResult =
  | { status: "existing" }
  | { status: "bootstrapped"; adminEmail: string }
  | { status: "setup-required" }
  | { status: "recovery-required" };

export interface InitialAdminInput {
  email: string;
  name?: string;
  password: string;
}

export type InitialAdminResult =
  | { ok: true; userId: string; sessionHeaders: Headers | null; signedIn: boolean }
  | { ok: false; status: 400 | 409 | 500; error: string };

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SETUP_CLAIM_KEY = "initial_admin_claim";
const SETUP_CLAIM_TTL_MS = 30_000;

export async function ensureSchemaExtras(storage: Storage, timezone: string): Promise<void> {
  const rows = await storage.db.select({ n: count() }).from(schema.projects);

  if (Number(rows[0]?.n ?? 0) === 0) {
    // onConflictDoNothing keeps two instances booting against one libSQL
    // database from racing on the unique slug.
    await storage.db
      .insert(schema.projects)
      .values({ id: uuidv7(), name: "default", slug: "default", createdAt: Date.now() })
      .onConflictDoNothing();
  }

  const now = Date.now();

  await storage.db
    .insert(schema.backupSettings)
    .values({ id: 1, scheduleTimezone: timezone, updatedAt: now })
    .onConflictDoNothing();
  await storage.db
    .insert(schema.archiveSettings)
    .values({ id: 1, scheduleTimezone: timezone, updatedAt: now })
    .onConflictDoNothing();

  const meta = await storage.db
    .select({ value: schema.appMeta.value })
    .from(schema.appMeta)
    .where(eq(schema.appMeta.key, "schema_version"))
    .limit(1);

  const stored = Number(meta[0]?.value ?? 0);

  if (Number.isFinite(stored) && stored > schema.SCHEMA_VERSION) {
    throw new Error(
      `database schema v${stored} is newer than this build (v${schema.SCHEMA_VERSION}); upgrade Kinglet before opening it`,
    );
  }

  await storage.db
    .insert(schema.appMeta)
    .values({ key: "schema_version", value: String(schema.SCHEMA_VERSION) })
    .onConflictDoUpdate({
      target: schema.appMeta.key,
      set: { value: String(schema.SCHEMA_VERSION) },
    });

  // Clear any leftover setup claim from a process that exited mid-onboarding.
  await storage.db.delete(schema.appMeta).where(eq(schema.appMeta.key, SETUP_CLAIM_KEY));
}

/** True when at least one administrator exists and is not banned. */
export async function hasActiveAdmin(storage: Storage): Promise<boolean> {
  const admins = await storage.db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(and(eq(schema.user.role, "admin"), sql`coalesce(${schema.user.banned}, 0) = 0`))
    .limit(1);

  return admins.length > 0;
}

/** True when at least one user account exists in the database. */
export async function hasAnyUser(storage: Storage): Promise<boolean> {
  const users = await storage.db.select({ id: schema.user.id }).from(schema.user).limit(1);

  return users.length > 0;
}

/** True when the environment provided both bootstrap credentials. */
export function hasEnvBootstrap(config: Config): boolean {
  return Boolean(config.adminEmail && config.adminPassword);
}

/**
 * First-run setup is open strictly for new installs (zero users in the
 * database) when env credentials were not both provided.
 */
export async function isSetupRequired(storage: Storage, config: Config): Promise<boolean> {
  if (hasEnvBootstrap(config)) return false;

  return !(await hasAnyUser(storage));
}

export async function ensureBootstrapAdmin(
  storage: Storage,
  config: Config,
  auth: KingletAuth,
): Promise<BootstrapResult> {
  // An active administrator means bootstrapping is already complete.
  if (await hasActiveAdmin(storage)) return { status: "existing" };

  // Onboarding handles fresh installs; populated databases require env bootstrap.
  if (!hasEnvBootstrap(config)) {
    if (await hasAnyUser(storage)) {
      console.warn(
        "[kinglet] no active administrator exists, but the database already has users; set both " +
          "KINGLET_ADMIN_EMAIL and KINGLET_ADMIN_PASSWORD and restart to recover administrator access.",
      );

      return { status: "recovery-required" };
    }

    if (config.adminEmail || config.adminPassword) {
      console.warn(
        "[kinglet] set both KINGLET_ADMIN_EMAIL and KINGLET_ADMIN_PASSWORD to bootstrap an " +
          "administrator automatically; open the UI to create the first administrator instead.",
      );
    }

    return { status: "setup-required" };
  }

  const email = config.adminEmail!.toLowerCase();
  const password = config.adminPassword!;

  let userId: string | undefined;

  try {
    const result = await auth.api.signUpEmail({
      body: { email, password, name: "Administrator" },
    });

    userId = result.user?.id;
  } catch (err) {
    // Concurrent boot or a pre-existing account with this email: promote it
    // instead of failing the whole process.
    const existing = await storage.db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.email, email))
      .limit(1);

    userId = existing[0]?.id;

    if (!userId) throw err;
    console.warn(
      `[kinglet] bootstrap: promoted the existing account ${email} to administrator; ` +
        "its current password is unchanged.",
    );
  }

  if (!userId) throw new Error("bootstrap: Better Auth did not return a user id");
  await storage.db
    .update(schema.user)
    .set({ role: "admin", banned: false })
    .where(eq(schema.user.id, userId));

  return { status: "bootstrapped", adminEmail: email };
}

async function acquireSetupClaim(storage: Storage): Promise<string | null> {
  const existing = await storage.db
    .select({ value: schema.appMeta.value })
    .from(schema.appMeta)
    .where(eq(schema.appMeta.key, SETUP_CLAIM_KEY))
    .limit(1);

  const row = existing[0];

  if (row) {
    const colon = row.value.lastIndexOf(":");
    const startedAt = colon >= 0 ? Number(row.value.slice(colon + 1)) : Number.NaN;

    if (!Number.isFinite(startedAt) || Date.now() - startedAt > SETUP_CLAIM_TTL_MS) {
      await storage.db
        .delete(schema.appMeta)
        .where(and(eq(schema.appMeta.key, SETUP_CLAIM_KEY), eq(schema.appMeta.value, row.value)));
    }
  }

  const claimValue = `${uuidv7()}:${Date.now()}`;

  const claimed = await storage.db
    .insert(schema.appMeta)
    .values({ key: SETUP_CLAIM_KEY, value: claimValue })
    .onConflictDoNothing();

  return Number(claimed.rowsAffected ?? 0) > 0 ? claimValue : null;
}

/**
 * Creates the first administrator from the onboarding form. The public
 * endpoint is reachable only on an empty database, serialized via an atomic
 * claim in `app_meta` (safe under snapshot isolation) and guarded by a
 * conditional SQL promotion.
 */
export async function createInitialAdmin(
  storage: Storage,
  config: Config,
  auth: KingletAuth,
  authHeaders: Headers,
  input: InitialAdminInput,
): Promise<InitialAdminResult> {
  if (!(await isSetupRequired(storage, config))) {
    return { ok: false, status: 409, error: "setup has already been completed" };
  }

  const email = input.email.trim().toLowerCase();

  if (!EMAIL_PATTERN.test(email)) {
    return { ok: false, status: 400, error: "a valid email is required" };
  }

  const problem = passwordProblem(input.password);

  if (problem) return { ok: false, status: 400, error: problem };

  const claimValue = await acquireSetupClaim(storage);

  if (claimValue === null) {
    return { ok: false, status: 409, error: "setup has already been completed" };
  }

  try {
    if (!(await isSetupRequired(storage, config))) {
      return { ok: false, status: 409, error: "setup has already been completed" };
    }

    const name = input.name?.trim().slice(0, 80) || "Administrator";
    let userId: string | undefined;

    try {
      const result = await auth.api.signUpEmail({
        body: { email, password: input.password, name },
      });

      userId = result.user?.id;
    } catch (err) {
      if (isAPIError(err)) {
        if (/exist/i.test(err.message)) {
          return {
            ok: false,
            status: 409,
            error: "an account with this email already exists — use another email or sign in",
          };
        }

        return {
          ok: false,
          status: 400,
          error: err.message || "could not create the administrator",
        };
      }

      // Never return internal database/driver details from the public endpoint.
      console.error(
        "[kinglet] setup: could not create administrator:",
        err instanceof Error ? err.message : err,
      );

      return { ok: false, status: 500, error: "could not create the administrator" };
    }

    if (!userId) {
      return { ok: false, status: 400, error: "could not create the administrator" };
    }

    // Belt-and-braces: only promote when no active administrator exists.
    const activeAdmin = storage.db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(and(eq(schema.user.role, "admin"), sql`coalesce(${schema.user.banned}, 0) = 0`));

    let promotedRows = 0;

    try {
      const promoted = await storage.db
        .update(schema.user)
        .set({ role: "admin", banned: false })
        .where(and(eq(schema.user.id, userId), notExists(activeAdmin)));

      promotedRows = Number(promoted.rowsAffected ?? 0);
    } catch (err) {
      await deleteOrphanUser(storage, userId).catch(() => {});
      throw err;
    }

    if (promotedRows === 0) {
      await deleteOrphanUser(storage, userId);

      return { ok: false, status: 409, error: "setup has already been completed" };
    }

    // The sign-up session cached the default role. Drop it and sign in again so
    // the browser gets a fresh session for the new administrator.
    await storage.db.delete(schema.session).where(eq(schema.session.userId, userId));

    let sessionHeaders: Headers | null = null;

    try {
      const signedIn = await auth.api.signInEmail({
        body: { email, password: input.password },
        headers: authHeaders,
        returnHeaders: true,
      });

      sessionHeaders = signedIn.headers ?? null;
    } catch {
      // The account exists; the UI prompts the user to sign in manually.
    }

    const signedIn = Boolean(sessionHeaders && sessionHeaders.getSetCookie().length > 0);

    return { ok: true, userId, sessionHeaders, signedIn };
  } finally {
    await storage.db
      .delete(schema.appMeta)
      .where(and(eq(schema.appMeta.key, SETUP_CLAIM_KEY), eq(schema.appMeta.value, claimValue)))
      .catch(() => {});
  }
}

async function deleteOrphanUser(storage: Storage, userId: string): Promise<void> {
  await storage.db.transaction(async (tx) => {
    await tx.delete(schema.session).where(eq(schema.session.userId, userId));
    await tx.delete(schema.account).where(eq(schema.account.userId, userId));
    await tx.delete(schema.user).where(eq(schema.user.id, userId));
  });
}
