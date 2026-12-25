import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/status";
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
import { useAliasMutation } from "@/hooks/use-serving";
import { modelsApi, type Alias, type Model } from "@/lib/serving-api";
import { AliasDialog } from "./alias-dialog";

function DeleteAliasDialog({ alias, onClose }: { alias: string; onClose: () => void }) {
  const remove = useAliasMutation(modelsApi.deleteAlias);
  return (
    <ConfirmDialog
      title={`Delete ${alias}?`}
      confirmLabel="Delete"
      pending={remove.isPending}
      error={remove.error}
      onConfirm={() => {
        remove.mutate(alias, { onSuccess: onClose });
      }}
      onClose={onClose}
    >
      Clients that ask for this alias will get errors. The model itself stays.
    </ConfirmDialog>
  );
}

function Name({ children }: { children: string }) {
  return <code className="font-mono wrap-anywhere text-foreground">{children}</code>;
}

type Open = { readonly kind: "new" } | { readonly kind: "edit" | "delete"; readonly alias: Alias };

export function Aliases({
  aliases,
  models,
}: {
  aliases: readonly Alias[];
  models: readonly Model[];
}) {
  const [open, setOpen] = useState<Open>();
  const close = () => {
    setOpen(undefined);
  };
  const served = (name: string) => models.some((m) => m.name === name && m.installed && m.exposed);

  const example = models.find((m) => m.installed && m.exposed)?.name ?? "qwen3:1.7b";
  // Only at first: it must not fold while somebody works in it, such as after the last is deleted.
  const [unfolded] = useState(aliases.length > 0);

  return (
    <section aria-labelledby="aliases-heading">
      <details open={unfolded}>
        <summary className="w-fit cursor-pointer rounded-sm py-1 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <h2 id="aliases-heading" className="inline text-lg font-semibold">
            Aliases
          </h2>
          {aliases.length === 0 ? (
            <span className="text-sm text-muted-foreground"> (optional)</span>
          ) : null}
        </summary>
        <div className="mt-2 flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-prose space-y-2 text-sm text-muted-foreground">
              <p>
                An alias is a second name for a model. Your programs ask for{" "}
                <Name>chat-default</Name>, and you decide here which model answers, for example{" "}
                <Name>{example}</Name>. You can change it later without touching the programs.
              </p>
              <p>
                Some programs only accept the names of OpenAI models. For those, create an alias
                with such a name, like <Name>gpt-4o-mini</Name>. Your own model still answers.
              </p>
            </div>
            <Button
              variant="outline"
              disabled={models.length === 0}
              onClick={() => {
                setOpen({ kind: "new" });
              }}
            >
              New alias
            </Button>
          </div>
          {aliases.length === 0 ? (
            <EmptyState>No aliases yet.</EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Alias</TableHead>
                  <TableHead>Model</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {aliases.map((alias) => (
                  <TableRow key={alias.alias}>
                    <TableCell className="font-medium break-all">{alias.alias}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="break-all">{alias.modelName}</span>
                        {served(alias.modelName) ? null : (
                          <Badge variant="destructive">Not available</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Edit ${alias.alias}`}
                          onClick={() => {
                            setOpen({ kind: "edit", alias });
                          }}
                        >
                          Edit
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Delete ${alias.alias}`}
                          onClick={() => {
                            setOpen({ kind: "delete", alias });
                          }}
                        >
                          Delete
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </details>
      {open?.kind === "new" ? (
        <AliasDialog aliases={aliases} models={models} onClose={close} />
      ) : null}
      {open?.kind === "edit" ? (
        <AliasDialog alias={open.alias} aliases={aliases} models={models} onClose={close} />
      ) : null}
      {open?.kind === "delete" ? (
        <DeleteAliasDialog alias={open.alias.alias} onClose={close} />
      ) : null}
    </section>
  );
}
