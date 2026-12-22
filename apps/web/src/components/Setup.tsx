import { useState } from "react";
import { ArrowUpRightIcon } from "lucide-react";
import { ApiError, completeSetup } from "../api";
import { passwordProblem } from "../lib/password";
import Logo from "./Logo";
import ErrorAlert from "./ErrorAlert";
import PasswordInput from "./PasswordInput";
import PasswordRequirements from "./PasswordRequirements";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

export default function Setup({
  onComplete,
}: {
  onComplete: (result: { signedIn: boolean; alreadyCompleted?: boolean }) => void;
}) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordError = passwordProblem(password);

  const submit = async (): Promise<void> => {
    if (!email.trim() || !password || !confirm || busy) return;

    if (passwordError) {
      setError(passwordError);

      return;
    }

    if (password !== confirm) {
      setError(null);

      return;
    }

    setBusy(true);
    setError(null);

    try {
      const result = await completeSetup({
        email: email.trim(),
        password,
        name: name.trim() || undefined,
      });

      onComplete({ signedIn: result.signedIn });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        onComplete({ signedIn: false, alreadyCompleted: true });

        return;
      }

      setError(err instanceof Error ? err.message : "could not create the administrator");
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-ink-950 px-4 py-8">
      <div className="k-bg-grid absolute inset-0" aria-hidden="true" />
      <div className="k-window relative w-full max-w-[28rem]">
        <div className="flex items-center gap-3 border-b border-white/[0.08] px-4 py-3">
          <div className="flex gap-1.5" aria-hidden="true">
            <span className="size-2 rounded-full bg-[#2c3136]" />
            <span className="size-2 rounded-full bg-[#2c3136]" />
            <span className="size-2 rounded-full bg-[#4a5c50]" />
          </div>
          <span className="font-mono text-[10px] text-mist-faint">
            kinglet <span className="text-mist-dim">/</span> first run
          </span>
          <span className="ml-auto flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.12em] text-gold">
            <span className="k-live-dot" /> setup
          </span>
        </div>
        <div className="px-6 py-7">
          <Logo className="size-9 text-gold" />
          <h1 className="font-display mt-3 text-xl font-bold tracking-wide text-mist">KINGLET</h1>
          <p className="mt-1 font-mono text-xs text-mist-dim">small. light. king.</p>

          <p className="mt-5 font-mono text-[11px] leading-relaxed text-mist-dim">
            No administrator exists yet. Create the first admin account to finish setting up this
            instance.
          </p>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <FieldGroup className="mt-5">
              <Field>
                <FieldLabel htmlFor="setup-email">email</FieldLabel>
                <Input
                  id="setup-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="username"
                  placeholder="you@example.com"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="setup-name">name</FieldLabel>
                <Input
                  id="setup-name"
                  type="text"
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="name"
                  placeholder="Administrator"
                />
                <FieldDescription>optional — defaults to Administrator</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="setup-password">password</FieldLabel>
                <PasswordInput
                  id="setup-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="Create a password"
                />
                <PasswordRequirements value={password} />
              </Field>
              <Field>
                <FieldLabel htmlFor="setup-confirm">confirm password</FieldLabel>
                <PasswordInput
                  id="setup-confirm"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  autoComplete="new-password"
                  placeholder="Repeat the password"
                />
                {confirm && password !== confirm && (
                  <p className="font-mono text-[10px] text-coral">passwords don&apos;t match</p>
                )}
              </Field>
            </FieldGroup>

            {error && (
              <div className="mt-3">
                <ErrorAlert error={error} />
              </div>
            )}

            <Button
              type="submit"
              disabled={
                busy ||
                !email.trim() ||
                !password ||
                !confirm ||
                passwordError !== null ||
                password !== confirm
              }
              className="mt-5 w-full"
            >
              {busy ? (
                <>
                  <Spinner data-icon="inline-start" />
                  creating administrator…
                </>
              ) : (
                <>
                  Create administrator
                  <ArrowUpRightIcon data-icon="inline-end" />
                </>
              )}
            </Button>
          </form>

          <p className="mt-4 font-mono text-[11px] leading-relaxed text-mist-faint">
            This account is created once. Add teammates later from Settings → Users.
          </p>
        </div>
      </div>
    </div>
  );
}
