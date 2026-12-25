import { EllipsisVertical } from "lucide-react";
import { useEffect, useId, useState, type SyntheticEvent } from "react";
import { NavLink, useNavigate, useParams } from "react-router";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Field } from "@/components/field";
import { ErrorMessage, LoadFailed, Loading } from "@/components/status";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useChatList, useChatSearch, useDeleteChat, useUpdateChat } from "@/hooks/use-chat";
import { errorMessage } from "@/lib/api";
import type { Conversation } from "@/lib/chat-api";
import { NAME_MAX } from "@/lib/limits";

const SEARCH_AFTER_MS = 300;

/** Follows `value` once it has not changed for a moment. */
function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value);
    }, SEARCH_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [value]);
  return settled;
}

interface Asked {
  readonly kind: "rename" | "delete";
  readonly chat: Conversation;
}

/** The owner's chats: search, open, pin, rename, delete. */
export function ChatList() {
  const searchId = useId();
  const [text, setText] = useState("");
  const query = useSettled(text.trim());
  const [asked, setAsked] = useState<Asked>();
  const pin = useUpdateChat();
  const close = () => {
    setAsked(undefined);
  };
  const row = {
    onAsk: setAsked,
    onPin: ({ id, pinned }: Conversation) => {
      pin.mutate({ id, pinned: !pinned });
    },
  };

  return (
    <div className="flex flex-col gap-4">
      <Input
        id={searchId}
        type="search"
        aria-label="Search your chats"
        placeholder="Search"
        autoComplete="off"
        maxLength={NAME_MAX}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      {pin.isError ? <ErrorMessage>{errorMessage(pin.error)}</ErrorMessage> : null}
      {text.trim() === "" ? <AllChats {...row} /> : <FoundChats query={query} {...row} />}
      {asked?.kind === "rename" ? <RenameDialog chat={asked.chat} onClose={close} /> : null}
      {asked?.kind === "delete" ? <DeleteDialog chat={asked.chat} onClose={close} /> : null}
    </div>
  );
}

interface RowActions {
  readonly onAsk: (asked: Asked) => void;
  readonly onPin: (chat: Conversation) => void;
}

function AllChats(actions: RowActions) {
  const list = useChatList();
  if (list.isPending) return <Loading />;
  if (list.isError) {
    return <LoadFailed message={errorMessage(list.error)} onRetry={() => void list.refetch()} />;
  }
  const { pages } = list.data;
  const pinned = pages[0]?.pinned ?? [];
  const chats = pages.flatMap((page) => page.items);
  if (pinned.length === 0 && chats.length === 0) return <Nothing>No chats yet.</Nothing>;
  return (
    <>
      <Chats title="Pinned" chats={pinned} {...actions} />
      <Chats title="Chats" chats={chats} {...actions} />
      {list.hasNextPage ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          Show more
        </Button>
      ) : null}
    </>
  );
}

const Nothing = ({ role, children }: { role?: "status"; children: string }) => (
  <p role={role} className="px-2 text-sm text-muted-foreground">
    {children}
  </p>
);

function FoundChats({ query, ...actions }: { query: string } & RowActions) {
  const found = useChatSearch(query);
  if (found.isError) {
    return <LoadFailed message={errorMessage(found.error)} onRetry={() => void found.refetch()} />;
  }
  if (found.data === undefined) return <Loading />;
  return found.data.length === 0 ? (
    <Nothing role="status">No chat has this in its title.</Nothing>
  ) : (
    <Chats title="Found" chats={found.data} {...actions} />
  );
}

function Chats({
  title,
  chats,
  onAsk,
  onPin,
}: { title: string; chats: readonly Conversation[] } & RowActions) {
  if (chats.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-0.5">
      <h2 className="px-2 text-xs font-medium text-muted-foreground">{title}</h2>
      {chats.map((chat) => (
        <div key={chat.id} className="flex items-center rounded-md hover:bg-muted">
          <NavLink
            to={`/chat/${chat.id}`}
            title={chat.title}
            className={({ isActive }) =>
              `min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-sm ${isActive ? "bg-muted font-medium" : ""}`
            }
          >
            {chat.title}
          </NavLink>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                aria-label={`Options for ${chat.title}`}
              >
                <EllipsisVertical />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem
                onSelect={() => {
                  onPin(chat);
                }}
              >
                {chat.pinned ? "Unpin" : "Pin"}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  onAsk({ kind: "rename", chat });
                }}
              >
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  onAsk({ kind: "delete", chat });
                }}
              >
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ))}
    </section>
  );
}

function RenameDialog({ chat, onClose }: { chat: Conversation; onClose: () => void }) {
  const [title, setTitle] = useState(chat.title);
  const [sent, setSent] = useState(false);
  const update = useUpdateChat();
  const typed = title.trim();
  const problem =
    typed === ""
      ? "Enter a title."
      : typed.length > NAME_MAX
        ? `Use at most ${String(NAME_MAX)} characters.`
        : undefined;

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setSent(true);
    if (problem !== undefined) return;
    if (typed === chat.title) onClose();
    else update.mutate({ id: chat.id, title: typed }, { onSuccess: onClose });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !update.isPending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename this chat</DialogTitle>
          <DialogDescription>The model does not change a title of yours.</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
          <Field
            id="chat-title"
            label="Title"
            autoComplete="off"
            error={sent ? problem : undefined}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
          />
          {update.isError ? <ErrorMessage>{errorMessage(update.error)}</ErrorMessage> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={update.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={update.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({ chat, onClose }: { chat: Conversation; onClose: () => void }) {
  const { chatId } = useParams();
  const navigate = useNavigate();
  const remove = useDeleteChat();
  return (
    <ConfirmDialog
      title={`Delete “${chat.title}”?`}
      confirmLabel="Delete"
      pending={remove.isPending}
      error={remove.error}
      onConfirm={() => {
        remove.mutate(chat.id, {
          onSuccess: () => {
            if (chat.id === chatId) void navigate("/chat", { replace: true });
            onClose();
          },
        });
      }}
      onClose={onClose}
    >
      The chat and all its messages are deleted. This cannot be undone.
    </ConfirmDialog>
  );
}
