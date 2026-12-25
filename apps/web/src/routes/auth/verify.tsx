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

export function VerifyPage() {
  const step = useStep("/login/verify");
  const queryClient = useQueryClient();
  const [useRecovery, setUseRecovery] = useState(false);
  const [value, setValue] = useState("");
  const verify = useMutation({
    mutationFn: () =>
      authApi.verify(useRecovery ? { recoveryCode: value.trim() } : { code: value.trim() }),
    onSuccess: () => {
      setValue("");
      if (step.state === "show" && step.user !== null) {
        setMe(queryClient, { ...step.user, mfaPassed: true });
      }
    },
  });

  if (step.state === "loading") return <Loading />;
  if (step.state === "error") return <StartFailed onRetry={() => void step.me.refetch()} />;
  if (step.state === "redirect") return <Navigate to={step.to} replace />;

  const valid = useRecovery ? value.trim().length >= 10 : /^\d{6}$/.test(value.trim());
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (valid) verify.mutate();
  };

  return (
    <AuthShell
      title="Two-factor check"
      description={
        useRecovery
          ? "Enter one of your recovery codes. Each code works once."
          : "Enter the 6-digit code from your authenticator app."
      }
    >
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {useRecovery ? (
          <Field
            id="recovery-code"
            label="Recovery code"
            autoComplete="off"
            placeholder="xxxxx-xxxxx"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
            }}
            autoFocus
          />
        ) : (
          <Field
            id="totp-code"
            label="Code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={value}
            onChange={(e) => {
              setValue(e.target.value.replace(/\D/g, ""));
            }}
            autoFocus
          />
        )}
        {verify.isError ? <ErrorMessage>{authErrorMessage(verify.error)}</ErrorMessage> : null}
        <Button type="submit" disabled={verify.isPending || !valid}>
          {verify.isPending ? "Checking…" : "Continue"}
        </Button>
        <Button
          type="button"
          variant="link"
          onClick={() => {
            setUseRecovery(!useRecovery);
            setValue("");
            verify.reset();
          }}
        >
          {useRecovery ? "Use an authenticator code" : "Use a recovery code"}
        </Button>
      </form>
    </AuthShell>
  );
}
