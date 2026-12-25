import { Menu, SlidersHorizontal } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { ModelPicker, PresetPicker } from "@/components/pickers";
import { ErrorMessage, LoadFailed, Loading } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { chatMessages, useAnswer, useChat, useCreateChat, useUpdateChat } from "@/hooks/use-chat";
import { useNode } from "@/hooks/use-dashboard";
import { usePresets } from "@/hooks/use-presets";
import { useAliases, useModels } from "@/hooks/use-serving";
import { ApiError, errorMessage } from "@/lib/api";
import { modelOptions, nodeNotice, shownMessages, usualModel, type LiveAnswer } from "@/lib/chat";
import type { Message, Question as Asked } from "@/lib/chat-api";
import type { Preset } from "@/lib/presets-api";
import { ChatList } from "./chat-list";
import { Composer } from "./composer";
import { Answer, EditQuestion, LiveMessage, NoAnswer, Question, QuestionBubble } from "./message";
import { PresetsDialog } from "./presets-dialog";

const NODE_POLL_MS = 30_000;

export function ChatPage() {
  const { chatId } = useParams();
  return (
    <div className="grid gap-4 md:grid-cols-[14rem_minmax(0,1fr)] md:gap-8">
      <div className="sticky top-0 z-10 flex justify-between bg-background py-2 md:hidden">
        <PhoneChatList />
        <Button asChild variant="outline" size="sm">
          <Link to="/chat">New chat</Link>
        </Button>
      </div>
      <aside
        aria-label="Your chats"
        className="hidden max-h-[calc(100svh-5rem)] flex-col gap-4 overflow-y-auto md:sticky md:top-6 md:flex md:self-start"
      >
        <Button asChild variant="outline" size="sm">
          <Link to="/chat">New chat</Link>
        </Button>
        <ChatList />
      </aside>
      <Conversation chatId={chatId} />
    </div>
  );
}

/** The chat list, over the page. It closes when a chat is opened. */
function PhoneChatList() {
  const { key } = useLocation();
  const [openAt, setOpenAt] = useState<string>();
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setOpenAt(key);
        }}
      >
        <Menu />
        Chats
      </Button>
      <Dialog
        open={openAt === key}
        onOpenChange={(open) => {
          if (!open) setOpenAt(undefined);
        }}
      >
        <DialogContent
          className="top-0 left-0 block h-svh max-h-none w-80 max-w-[85%] translate-x-0 translate-y-0 rounded-none border-y-0 border-l-0 p-4 md:hidden"
          onOpenAutoFocus={(event) => {
            // Not the search box: that would open the keyboard.
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
          }}
        >
          <DialogTitle className="mb-4">Your chats</DialogTitle>
          <DialogDescription className="sr-only">Search and open your chats.</DialogDescription>
          <ChatList />
        </DialogContent>
      </Dialog>
    </>
  );
}

const Heading = ({ children }: { children: string }) => (
  <h1 className="min-w-0 truncate text-xl font-semibold">{children}</h1>
);

function Conversation({ chatId }: { chatId: string | undefined }) {
  const navigate = useNavigate();
  const chat = useChat(chatId);
  const models = useModels();
  const aliases = useAliases();
  const presets = usePresets();
  const node = useNode(NODE_POLL_MS);
  const create = useCreateChat();
  const update = useUpdateChat();
  const answer = useAnswer(chatId);
  // Kept when another chat is opened, so no text is lost.
  const [draft, setDraft] = useState("");
  const [newModel, setNewModel] = useState<string>();
  const [newPreset, setNewPreset] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string }>();

  const messages = chatMessages(chat.data);
  const live = answer.live;
  const end = useFollow(chatId, messages.length, live);

  if (chatId !== undefined && chat.isError && live === undefined) {
    return chat.error instanceof ApiError && chat.error.status === 404 ? (
      <div className="flex flex-col items-start gap-4">
        <Heading>Chat</Heading>
        <ErrorMessage>This chat does not exist. It may have been deleted.</ErrorMessage>
        <Button asChild variant="outline">
          <Link to="/chat">New chat</Link>
        </Button>
      </div>
    ) : (
      <div>
        <Heading>Chat</Heading>
        <LoadFailed message={errorMessage(chat.error)} onRetry={() => void chat.refetch()} />
      </div>
    );
  }
  if (models.isError || aliases.isError) {
    return (
      <div>
        <Heading>Chat</Heading>
        <LoadFailed
          message={errorMessage(models.error ?? aliases.error)}
          onRetry={() => {
            void models.refetch();
            void aliases.refetch();
          }}
        />
      </div>
    );
  }
  if (models.isPending || aliases.isPending || (chatId !== undefined && chat.isPending && !live)) {
    return <Loading />;
  }

  const options = modelOptions(models.data.items, aliases.data);
  const conversation = chat.data?.pages[0]?.conversation;
  const usual = usualModel(options);
  const model =
    chatId === undefined
      ? (newModel ?? usual?.value)
      : ((update.isPending ? update.variables.model : undefined) ?? conversation?.model);
  const chosen =
    chatId === undefined
      ? newPreset
      : update.isPending && update.variables.presetId !== undefined
        ? update.variables.presetId
        : (conversation?.presetId ?? null);
  // One that was deleted does not count.
  const presetId =
    chatId === undefined && !presets.data?.some((p) => p.id === chosen) ? null : chosen;
  const choosePreset = (preset: Preset | null) => {
    const suggested = options.some((o) => o.value === preset?.model) ? preset?.model : undefined;
    if (chatId === undefined) {
      setNewPreset(preset?.id ?? null);
      if (suggested !== undefined) setNewModel(suggested);
    } else {
      update.mutate({
        id: chatId,
        presetId: preset?.id ?? null,
        ...(suggested === undefined ? {} : { model: suggested }),
      });
    }
  };
  const busy = answer.busy || create.isPending;
  const notice =
    options.length === 0 && chatId === undefined
      ? "No model can be used yet. Expose one on the Models page."
      : nodeNotice(node.data);
  const canAsk = !busy && notice === undefined;

  const send = async () => {
    const content = draft;
    setDraft("");
    if (!(await start({ kind: "send", content }))) setDraft((now) => (now === "" ? content : now));
  };
  /** False when the text was not stored. */
  const start = async (question: Asked): Promise<boolean> => {
    if (chatId !== undefined) return answer.ask(chatId, messages, question);
    if (model === undefined) return false;
    let id: string;
    try {
      ({ id } = await create.mutateAsync({
        model,
        ...(presetId === null ? {} : { presetId }),
      }));
    } catch {
      return false; // shown below
    }
    const asked = answer.ask(id, [], question);
    void navigate(`/chat/${id}`, { replace: true });
    return asked;
  };
  const edit = async (id: string, text: string) => {
    setEditing(undefined);
    if (!(await start({ kind: "edit", content: text }))) setEditing({ id, text });
  };
  const regenerate = canAsk ? () => void start({ kind: "regenerate" }) : undefined;

  const shown = shownMessages(messages, live);
  const lastQuestion = messages.findLast((m) => m.role === "user")?.id;
  const problem =
    answer.problem ??
    (create.isError ? errorMessage(create.error) : undefined) ??
    (update.isError ? errorMessage(update.error) : undefined);

  return (
    <section
      aria-label="Chat"
      className="flex min-h-[calc(100svh-19rem)] md:min-h-[calc(100svh-10rem)] min-w-0 flex-col gap-6"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Heading>{conversation?.title ?? "New chat"}</Heading>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <PresetPicker
            aria-label="Preset"
            className="w-auto max-w-44"
            value={presetId}
            presets={presets.data}
            disabled={busy || update.isPending}
            onChange={choosePreset}
          />
          <Button
            variant="outline"
            size="icon"
            aria-label="Manage presets"
            onClick={() => {
              setManaging(true);
            }}
          >
            <SlidersHorizontal />
          </Button>
          <ModelPicker
            aria-label="Model"
            className="w-auto max-w-full"
            value={model}
            options={options}
            disabled={busy || update.isPending}
            onChange={(value) => {
              if (chatId === undefined) setNewModel(value);
              else update.mutate({ id: chatId, model: value });
            }}
          />
        </div>
      </header>
      {managing ? (
        <PresetsDialog
          options={options}
          model={model}
          onClose={() => {
            setManaging(false);
          }}
        />
      ) : null}

      <div className="flex flex-1 flex-col gap-6">
        {chat.hasNextPage ? (
          <Button
            variant="ghost"
            size="sm"
            className="self-center"
            disabled={chat.isFetchingNextPage}
            onClick={() => void chat.fetchNextPage()}
          >
            Show older messages
          </Button>
        ) : null}
        {shown.length === 0 && live === undefined ? (
          <p className="m-auto text-muted-foreground">Ask your model anything.</p>
        ) : null}
        {shown.map((message, index) => (
          <Entry
            key={message.id}
            message={message}
            last={live === undefined && index === shown.length - 1}
            onRegenerate={regenerate}
            editing={editing?.id === message.id ? editing.text : undefined}
            canAsk={canAsk}
            onEdit={
              canAsk && message.id === lastQuestion
                ? () => {
                    setEditing({ id: message.id, text: message.content });
                  }
                : undefined
            }
            onSave={(text) => void edit(message.id, text)}
            onCancelEdit={() => {
              setEditing(undefined);
            }}
          />
        ))}
        {live === undefined ? null : (
          <>
            {live.question === undefined ? null : <QuestionBubble>{live.question}</QuestionBubble>}
            <LiveMessage live={live} busy={answer.busy} />
          </>
        )}
        {problem === undefined ? null : <ErrorMessage>{problem}</ErrorMessage>}
      </div>

      <p role="status" className="sr-only">
        {answer.outcome}
      </p>
      <div className="sticky bottom-0 bg-background pt-2 pb-4">
        <Composer
          value={draft}
          onChange={setDraft}
          onSend={() => void send()}
          onStop={answer.stop}
          busy={busy}
          notice={notice}
        />
      </div>
      <div ref={end} />
    </section>
  );
}

function Entry({
  message,
  last,
  editing,
  canAsk,
  onRegenerate,
  onEdit,
  onSave,
  onCancelEdit,
}: {
  message: Message;
  last: boolean;
  editing: string | undefined;
  canAsk: boolean;
  onRegenerate: (() => void) | undefined;
  onEdit: (() => void) | undefined;
  onSave: (text: string) => void;
  onCancelEdit: () => void;
}) {
  if (message.role === "assistant") {
    return <Answer message={message} onRegenerate={last ? onRegenerate : undefined} />;
  }
  if (editing !== undefined) {
    return (
      <EditQuestion text={editing} disabled={!canAsk} onSave={onSave} onCancel={onCancelEdit} />
    );
  }
  return (
    <>
      <Question text={message.content} onEdit={onEdit} />
      {last ? <NoAnswer onRetry={onRegenerate} /> : null}
    </>
  );
}

const NEAR_END_PX = 120;

const pageHeight = () => document.documentElement.scrollHeight;
const nearEnd = (height = pageHeight()) =>
  height - window.innerHeight - window.scrollY < NEAR_END_PX;

/** Keeps the end of the chat in view, unless the owner has scrolled up to read. */
function useFollow(chatId: string | undefined, stored: number, live: LiveAnswer | undefined) {
  const end = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const last = useRef({ top: 0, height: 0 });

  useEffect(() => {
    const onScroll = () => {
      following.current = nearEnd();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  // A chat opens at its end, and one's own message is always shown.
  const question = live?.question;
  useLayoutEffect(() => {
    following.current = true;
    last.current = { top: 0, height: 0 };
  }, [chatId]);
  useLayoutEffect(() => {
    if (question === undefined) return;
    following.current = true;
    last.current = { top: 0, height: 0 };
  }, [question]);
  useLayoutEffect(() => {
    // The owner may have scrolled just now: the browser reports that after this.
    const { top, height } = last.current;
    if (window.scrollY < top && !nearEnd()) following.current = false;
    if (window.scrollY > top && nearEnd(height)) following.current = true;
    if (following.current) end.current?.scrollIntoView({ block: "end" });
    last.current = { top: window.scrollY, height: pageHeight() };
  }, [chatId, stored, live]);
  return end;
}
