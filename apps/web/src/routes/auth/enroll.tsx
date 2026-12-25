import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type SyntheticEvent } from "react";
import { Navigate, useNavigate } from "react-router";
import { Field } from "@/components/field";
import { ErrorMessage, Loading } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { setMe } from "@/hooks/use-me";
import { authApi, authErrorMessage, type Enrollment } from "@/lib/api";
import { StartFailed } from "../route-error";
import { AuthShell } from "./auth-shell";
import { useStep } from "./use-step";

/** The otpauth URL as an SVG data URL (drawn here: no third-party service, CSP `img-src data:`). */
function useQrDataUrl(otpauthUrl: string | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (otpauthUrl === undefined) return;
    let current = true;
    // Loaded on demand: only this page needs it, once.
    import("qrcode")
      .then(({ default: QRCode }) =>
        QRCode.toString(otpauthUrl, { type: "svg", margin: 1, errorCorrectionLevel: "M" }),
      )
      .then((svg) => {
        if (current) setUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      })
      .catch(() => {
        if (current) setUrl(undefined); // the manual secret is still shown
      });
    return () => {
      current = false;
    };
  }, [otpauthUrl]);
  return otpauthUrl === undefined ? undefined : url;
}

/** Spaces every 4 characters, for typing the secret by hand. */
function grouped(secret: string): string {
  return secret.replace(/(.{4})(?=.)/g, "$1 ");
}

export function EnrollPage() {
  // Recovery codes live only in this component's state: never in the query cache, the URL or
  // storage. Leaving the page drops them.
  const [codes, setCodes] = useState<string[] | null>(null);
  const step = useStep("/login/enroll", codes !== null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [code, setCode] = useState("");
  const [saved, setSaved] = useState(false);
  const qr = useQrDataUrl(enrollment?.otpauthUrl);

  // Both results go straight into component state and the mutations return nothing, so neither
  // the TOTP secret nor the recovery codes stay in TanStack Query's mutation cache.
  const start = useMutation({
    mutationFn: async () => {
      setEnrollment(await authApi.enroll());
      setCode("");
    },
  });
  const confirm = useMutation({
    mutationFn: async () => {
      const result = await authApi.confirmEnroll(code);
      setCodes(result.recoveryCodes);
      setEnrollment(null);
      setCode("");
    },
  });

  if (step.state === "loading") return <Loading />;
  if (step.state === "error") return <StartFailed onRetry={() => void step.me.refetch()} />;
  if (step.state === "redirect") return <Navigate to={step.to} replace />;

  if (codes !== null) {
    const text = codes.join("\n");
    const finish = () => {
      if (step.user !== null)
        setMe(queryClient, { ...step.user, mfaPassed: true, totpEnabled: true });
      setCodes(null);
      void navigate("/", { replace: true });
    };
    const download = () => {
      const url = URL.createObjectURL(
        new Blob([`llm-hub recovery codes\n\n${text}\n`], { type: "text/plain" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "llm-hub-recovery-codes.txt";
      a.click();
      URL.revokeObjectURL(url);
    };
    return (
      <AuthShell
        title="Save your recovery codes"
        description="Each code signs you in once if you lose your authenticator. They are shown only now."
      >
        <div className="flex flex-col gap-4">
          <ul
            aria-label="Recovery codes"
            className="grid grid-cols-2 gap-2 rounded-md border bg-muted/40 p-4 font-mono text-sm"
          >
            {codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void navigator.clipboard.writeText(text)}
            >
              Copy
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={download}>
              Download .txt
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id="saved"
              checked={saved}
              onCheckedChange={(v) => {
                setSaved(v === true);
              }}
            />
            <Label htmlFor="saved">I saved them somewhere safe</Label>
          </div>
          <Button type="button" disabled={!saved} onClick={finish}>
            Continue
          </Button>
        </div>
      </AuthShell>
    );
  }

  if (enrollment === null) {
    return (
      <AuthShell
        title="Set up two-factor sign-in"
        description="Every login needs a code from an authenticator app (for example Aegis, 2FAS or your password manager)."
      >
        <div className="flex flex-col gap-4">
          {start.isError ? <ErrorMessage>{authErrorMessage(start.error)}</ErrorMessage> : null}
          <Button
            type="button"
            disabled={start.isPending}
            onClick={() => {
              start.mutate();
            }}
          >
            {start.isPending ? "Preparing…" : "Set up authenticator"}
          </Button>
        </div>
      </AuthShell>
    );
  }

  const valid = /^\d{6}$/.test(code);
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (valid) confirm.mutate();
  };
  return (
    <AuthShell
      title="Scan the QR code"
      description="Scan it with your authenticator app, then enter the code it shows."
    >
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {qr === undefined ? null : (
          <img
            src={qr}
            alt="QR code for your authenticator app"
            className="mx-auto size-48 rounded-md border bg-white p-2"
          />
        )}
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Or enter this key by hand:</span>
          <code
            data-testid="totp-secret"
            className="rounded bg-muted px-2 py-1 font-mono break-all"
          >
            {grouped(enrollment.secretBase32)}
          </code>
        </div>
        <Field
          id="totp-code"
          label="Code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => {
            setCode(e.target.value.replace(/\D/g, ""));
          }}
          autoFocus
        />
        {confirm.isError ? <ErrorMessage>{authErrorMessage(confirm.error)}</ErrorMessage> : null}
        <Button type="submit" disabled={confirm.isPending || !valid}>
          {confirm.isPending ? "Checking…" : "Turn on two-factor sign-in"}
        </Button>
      </form>
    </AuthShell>
  );
}
