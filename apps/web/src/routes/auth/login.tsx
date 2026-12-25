import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type SyntheticEvent } from "react";
import { Navigate } from "react-router";
import { Field } from "@/components/field";
import { ErrorMessage, Loading } from "@/components/status";
import { Button } from "@/components/ui/button";
import { setMe } from "@/hooks/use-me";
import { authApi, authErrorMessage } from "@/lib/api";
import { StartFailed } from "../route-error";
import { AuthShell } from "./auth-shell";
import { useStep } from "./use-step";

export function LoginPage() {
  const step = useStep("/login");
  const queryClient = useQueryClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const login = useMutation({
    mutationFn: () => authApi.login(username.trim(), password),
    onSuccess: (result) => {
      setPassword("");
      // The guard moves on to enrollment or verification.
      setMe(queryClient, {
        username: username.trim(),
        mfaPassed: false,
        totpEnabled: !result.enrollmentRequired,
      });
    },
  });

  if (step.state === "loading") return <Loading />;
  if (step.state === "error") return <StartFailed onRetry={() => void step.me.refetch()} />;
  if (step.state === "redirect") return <Navigate to={step.to} replace />;

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (username.trim() === "" || password === "") return;
    login.mutate();
  };

  return (
    <AuthShell title="Log in" description="Owner account only.">
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <Field
          id="username"
          label="Username"
          autoComplete="username"
          value={username}
          onChange={(e) => {
            setUsername(e.target.value);
          }}
          required
          autoFocus
        />
        <Field
          id="password"
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
          required
        />
        {login.isError ? <ErrorMessage>{authErrorMessage(login.error)}</ErrorMessage> : null}
        <Button
          type="submit"
          disabled={login.isPending || username.trim() === "" || password === ""}
        >
          {login.isPending ? "Checking…" : "Log in"}
        </Button>
      </form>
    </AuthShell>
  );
}
