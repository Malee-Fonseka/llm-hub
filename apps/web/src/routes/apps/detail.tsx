import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState, LoadFailed, Loading } from "@/components/status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useApp, useAppMutation, useDeleteApp, useKeys } from "@/hooks/use-serving";
import { ApiError, errorMessage } from "@/lib/api";
import { formatCount, formatDate, formatLastUsed } from "@/lib/format";
import { keysApi, type ApiKey, type Application, type ListedKey } from "@/lib/serving-api";
import { AppDialog } from "./app-dialog";
import { CreateKeyDialog, EditKeyDialog } from "./key-dialog";

type Open =
  | { readonly kind: "edit-app" | "delete" | "new-key" }
  | { readonly kind: "edit-key" | "revoke"; readonly key: ApiKey };

function KeyStatus({ status }: { status: ApiKey["status"] }) {
  switch (status) {
    case "active":
      return <Badge variant="secondary">Active</Badge>;
    case "expired":
      return <Badge variant="destructive">Expired</Badge>;
    case "revoked":
      return <Badge variant="outline">Revoked</Badge>;
  }
}

/** This month's use, next to what the key may use. */
function MonthUsage({ apiKey }: { apiKey: ListedKey }) {
  const { monthTokens, monthRequests, monthlyTokenQuota: quota } = apiKey;
  const tokens = formatCount(monthTokens);
  return (
    <>
      <p>{quota === null ? `${tokens} tokens` : `${tokens} of ${formatCount(quota)} tokens`}</p>
      <p className="text-muted-foreground">
        {monthRequests === 1 ? "1 request" : `${formatCount(monthRequests)} requests`}
      </p>
      {quota !== null && monthTokens >= quota ? (
        <p className="text-destructive">Limit reached</p>
      ) : null}
    </>
  );
}

function KeyTable({ keys, onOpen }: { keys: readonly ListedKey[]; onOpen: (open: Open) => void }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Key</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Models</TableHead>
          <TableHead>Limits</TableHead>
          <TableHead>This month</TableHead>
          <TableHead>Expires</TableHead>
          <TableHead>Last used</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {keys.map((key) => (
          <TableRow key={key.id}>
            <TableCell>
              <p className="font-medium">{key.name}</p>
              <p className="text-xs whitespace-nowrap text-muted-foreground">
                ends in <span className="font-mono">{key.last4}</span>
              </p>
            </TableCell>
            <TableCell>
              <KeyStatus status={key.status} />
            </TableCell>
            <TableCell className="min-w-32">
              {key.allowedModels === null ? "All exposed" : key.allowedModels.join(", ")}
            </TableCell>
            <TableCell className="whitespace-nowrap">
              <p>{formatCount(key.rpmLimit)} requests/min</p>
              <p className="text-muted-foreground">
                {key.monthlyTokenQuota === null
                  ? "No token limit"
                  : `${formatCount(key.monthlyTokenQuota)} tokens/month`}
              </p>
            </TableCell>
            <TableCell className="whitespace-nowrap">
              <MonthUsage apiKey={key} />
            </TableCell>
            <TableCell className="whitespace-nowrap">
              {key.expiresAt === null ? "Never" : formatDate(key.expiresAt)}
            </TableCell>
            <TableCell className="whitespace-nowrap">{formatLastUsed(key.lastUsedAt)}</TableCell>
            <TableCell>
              {key.status === "revoked" ? null : (
                <div className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Edit ${key.name}`}
                    onClick={() => {
                      onOpen({ kind: "edit-key", key });
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Revoke ${key.name}`}
                    onClick={() => {
                      onOpen({ kind: "revoke", key });
                    }}
                  >
                    Revoke
                  </Button>
                </div>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Keys({ app, onOpen }: { app: Application; onOpen: (open: Open) => void }) {
  const keys = useKeys(app.id);
  return (
    <section className="flex flex-col gap-4" aria-labelledby="keys-heading">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 id="keys-heading" className="text-lg font-semibold">
          API keys
        </h2>
        <Button
          onClick={() => {
            onOpen({ kind: "new-key" });
          }}
        >
          New API key
        </Button>
      </div>
      {keys.isPending ? (
        <Loading />
      ) : keys.isError ? (
        <LoadFailed message={errorMessage(keys.error)} onRetry={() => void keys.refetch()} />
      ) : keys.data.length === 0 ? (
        <EmptyState>No API keys yet.</EmptyState>
      ) : (
        <KeyTable keys={keys.data} onOpen={onOpen} />
      )}
    </section>
  );
}

function DeleteDialog({ app, onClose }: { app: Application; onClose: () => void }) {
  const navigate = useNavigate();
  const remove = useDeleteApp();
  return (
    <ConfirmDialog
      title={`Delete ${app.name}?`}
      confirmLabel="Delete"
      pending={remove.isPending}
      error={remove.error}
      onConfirm={() => {
        remove.mutate(app.id, { onSuccess: () => void navigate("/apps", { replace: true }) });
      }}
      onClose={onClose}
    >
      Its API keys and their monthly totals are deleted too. Its requests stay in the log for up to
      90 days, without its name. This cannot be undone.
    </ConfirmDialog>
  );
}

function RevokeDialog({ apiKey, onClose }: { apiKey: ApiKey; onClose: () => void }) {
  const revoke = useAppMutation(keysApi.revoke);
  return (
    <ConfirmDialog
      title={`Revoke ${apiKey.name}?`}
      confirmLabel="Revoke"
      pending={revoke.isPending}
      error={revoke.error}
      onConfirm={() => {
        revoke.mutate(apiKey.id, { onSuccess: onClose });
      }}
      onClose={onClose}
    >
      Whatever uses this key stops working at its next request. This cannot be undone.
    </ConfirmDialog>
  );
}

/** 400: the address does not hold a valid id. */
const isMissing = (error: Error): boolean =>
  error instanceof ApiError && (error.status === 404 || error.status === 400);

export function AppDetailPage() {
  const { appId = "" } = useParams();
  const app = useApp(appId);
  const [open, setOpen] = useState<Open>();
  const close = () => {
    setOpen(undefined);
  };

  if (app.isPending) return <Loading />;
  if (app.isError) {
    return isMissing(app.error) ? (
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">Application not found</h1>
        <Link to="/apps" className="underline underline-offset-4">
          All applications
        </Link>
      </div>
    ) : (
      <>
        <h1 className="text-2xl font-semibold">Application</h1>
        <LoadFailed message={errorMessage(app.error)} onRetry={() => void app.refetch()} />
      </>
    );
  }
  const { name, description, activeKeyCount } = app.data;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <Link to="/apps" className="text-sm text-muted-foreground hover:text-foreground">
          ← Applications
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <h1 className="text-2xl font-semibold break-words">{name}</h1>
            {description === null ? null : (
              <p className="max-w-prose text-sm break-words text-muted-foreground">{description}</p>
            )}
          </div>
          <div className="flex flex-col gap-2 sm:items-end">
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setOpen({ kind: "edit-app" });
                }}
              >
                Edit
              </Button>
              <Button
                variant="outline"
                disabled={activeKeyCount > 0}
                aria-describedby={activeKeyCount > 0 ? "delete-hint" : undefined}
                onClick={() => {
                  setOpen({ kind: "delete" });
                }}
              >
                Delete
              </Button>
            </div>
            {activeKeyCount > 0 ? (
              <p id="delete-hint" className="text-xs text-muted-foreground">
                To delete it, revoke its active keys first.
              </p>
            ) : null}
          </div>
        </div>
      </div>

      <Keys app={app.data} onOpen={setOpen} />

      {open?.kind === "edit-app" ? (
        <AppDialog app={app.data} onSaved={close} onClose={close} />
      ) : null}
      {open?.kind === "delete" ? <DeleteDialog app={app.data} onClose={close} /> : null}
      {open?.kind === "new-key" ? <CreateKeyDialog appId={appId} onClose={close} /> : null}
      {open?.kind === "edit-key" ? <EditKeyDialog apiKey={open.key} onClose={close} /> : null}
      {open?.kind === "revoke" ? <RevokeDialog apiKey={open.key} onClose={close} /> : null}
    </div>
  );
}
