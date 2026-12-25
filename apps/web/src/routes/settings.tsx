import { useMutation } from "@tanstack/react-query";
import { useState, type SyntheticEvent } from "react";
import { Field } from "@/components/field";
import { ErrorMessage, SuccessMessage } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authApi, authErrorMessage } from "@/lib/api";

// Mirrors the Worker's rule (SECURITY §2): 16–1024 characters.
export const PASSWORD_MIN = 16;
export const PASSWORD_MAX = 1024;

const sessions = (n: number) => `${String(n)} other session${n === 1 ? "" : "s"}`;

function newPasswordProblem(current: string, next: string, repeat: string): string | undefined {
  const length = Array.from(next).length;
  if (length < PASSWORD_MIN) return `Use at least ${String(PASSWORD_MIN)} characters.`;
  if (length > PASSWORD_MAX) return `Use at most ${String(PASSWORD_MAX)} characters.`;
  if (next === current) return "The new password must differ from the current one.";
  if (next !== repeat) return "The two new passwords do not match.";
  return undefined;
}

function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [touched, setTouched] = useState(false);
  const change = useMutation({
    mutationFn: () => authApi.changePassword(current, next),
    onSuccess: () => {
      setCurrent("");
      setNext("");
      setRepeat("");
      setTouched(false);
    },
  });
  const problem = newPasswordProblem(current, next, repeat);

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setTouched(true);
    if (problem === undefined && current !== "") change.mutate();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Password</CardTitle>
        <CardDescription>Changing it signs out every other session.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="flex max-w-sm flex-col gap-4" onSubmit={submit} noValidate>
          <Field
            id="current-password"
            label="Current password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => {
              setCurrent(e.target.value);
            }}
          />
          <Field
            id="new-password"
            label="New password"
            type="password"
            autoComplete="new-password"
            hint={`${String(PASSWORD_MIN)} characters or more. A password manager can generate one.`}
            error={touched ? problem : undefined}
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
            }}
          />
          <Field
            id="repeat-password"
            label="New password again"
            type="password"
            autoComplete="new-password"
            value={repeat}
            onChange={(e) => {
              setRepeat(e.target.value);
            }}
          />
          {change.isError ? <ErrorMessage>{authErrorMessage(change.error)}</ErrorMessage> : null}
          {change.isSuccess ? (
            <SuccessMessage>{`Password changed. ${sessions(change.data.revokedSessions)} signed out.`}</SuccessMessage>
          ) : null}
          <Button
            type="submit"
            disabled={change.isPending || current === ""}
            className="self-start"
          >
            {change.isPending ? "Saving…" : "Change password"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function SessionsCard() {
  const revoke = useMutation({ mutationFn: authApi.revokeOtherSessions });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sessions</CardTitle>
        <CardDescription>Sign out everywhere except this browser.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-4">
        {revoke.isError ? <ErrorMessage>{authErrorMessage(revoke.error)}</ErrorMessage> : null}
        {revoke.isSuccess ? (
          <SuccessMessage>{`${sessions(revoke.data.revokedSessions)} signed out.`}</SuccessMessage>
        ) : null}
        <Button
          variant="outline"
          disabled={revoke.isPending}
          onClick={() => {
            revoke.mutate();
          }}
        >
          Sign out other sessions
        </Button>
      </CardContent>
    </Card>
  );
}

export function SettingsPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <PasswordForm />
      <SessionsCard />
    </div>
  );
}
