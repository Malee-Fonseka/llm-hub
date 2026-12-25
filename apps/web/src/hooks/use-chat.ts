import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  chatApi,
  type ChatChanges,
  type Message,
  type OpenedChat,
  type Question,
} from "@/lib/chat-api";
import { answersAfter, askFailure, failureText, SHOW_EVERY_MS, type LiveAnswer } from "@/lib/chat";
import { readChatStream } from "@/lib/chat-stream";
import { ApiError } from "@/lib/api";

export const CHATS = ["chats"] as const;
const LIST = [...CHATS, "list"] as const;
const FOUND = [...CHATS, "found"] as const;
const openKey = (id: string | undefined) => [...CHATS, "open", id] as const;

const PAGED = {
  initialPageParam: undefined as string | undefined,
  getNextPageParam: ({ nextCursor }: { nextCursor: string | null }) => nextCursor ?? undefined,
};

export const useChatList = () =>
  useInfiniteQuery({
    ...PAGED,
    queryKey: LIST,
    queryFn: ({ pageParam, signal }) => chatApi.list(pageParam, signal),
  });

/** Chats with `text` in the title. Shows the last result while the next one is read. */
export const useChatSearch = (text: string) =>
  useQuery({
    queryKey: [...FOUND, text],
    queryFn: ({ signal }) => chatApi.search(text, signal),
    enabled: text !== "",
    placeholderData: keepPreviousData,
  });

/** The first page has the newest messages, the next pages the older ones. */
export const useChat = (id: string | undefined) =>
  useInfiniteQuery({
    ...PAGED,
    queryKey: openKey(id),
    queryFn: ({ pageParam, signal }) => chatApi.open(id ?? "", pageParam, signal),
    enabled: id !== undefined,
  });

const messagesOf = (data: InfiniteData<OpenedChat> | undefined): Message[] =>
  [...(data?.pages ?? [])].reverse().flatMap((page) => page.messages);
export { messagesOf as chatMessages };

export function useCreateChat() {
  return useMutation({ mutationFn: chatApi.create });
}

export function useUpdateChat() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...changes }: { id: string } & ChatChanges) => chatApi.update(id, changes),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CHATS }),
  });
}

/** The chat itself is not read again: it may still be open. */
export function useDeleteChat() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: chatApi.remove,
    onSuccess: () =>
      Promise.all([LIST, FOUND].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The hub stores the answer just after the stream has ended. */
const STORED_AFTER_MS = [50, 200, 500, 1_000, 2_000];
/** The model writes the title after its first answer. */
const TITLE_AFTER_MS = [3_000, 10_000];

const storedMessages = (queryClient: QueryClient, id: string) =>
  messagesOf(queryClient.getQueryData<InfiniteData<OpenedChat>>(openKey(id)));

interface Run {
  readonly chatId: string;
  readonly controller: AbortController;
}
interface Asked {
  readonly run: Run;
  readonly live: LiveAnswer;
  /** False when the answer could not be read back: it stays on the page until the next one. */
  readonly busy: boolean;
}

const outcomeText = (failure: string | undefined, stopped: boolean): string =>
  failure !== undefined
    ? `The answer failed. ${failure}`
    : stopped
      ? "Answer stopped."
      : "Answer finished.";

/**
 * Asks the model and shows its answer while it is written; the stored chat takes over at the end.
 * Leaving the chat stops the answer: the hub stops when the browser disconnects.
 */
export function useAnswer(chatId: string | undefined) {
  const queryClient = useQueryClient();
  const [asked, setAsked] = useState<Asked>();
  const [problem, setProblem] = useState<{ chatId: string; text: string }>();
  const [outcome, setOutcome] = useState<{ chatId: string; text: string }>();
  const running = useRef<Run>(undefined);

  useEffect(() => {
    if (running.current?.chatId === chatId) return;
    running.current?.controller.abort();
    running.current = undefined;
  }, [chatId]);
  useEffect(
    () => () => {
      running.current?.controller.abort();
      running.current = undefined;
    },
    [],
  );

  const refresh = (id: string) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: openKey(id) }),
      queryClient.invalidateQueries({ queryKey: LIST }),
    ]);

  /** False when the question was not stored, so the owner's text must not be lost. */
  async function ask(
    id: string,
    messages: readonly Message[],
    question: Question,
  ): Promise<boolean> {
    const run: Run = { chatId: id, controller: new AbortController() };
    const { signal } = run.controller;
    running.current = run;
    const isCurrent = () => running.current === run;
    let live: LiveAnswer = {
      chatId: id,
      after: answersAfter(messages, question.kind),
      question: question.kind === "regenerate" ? undefined : question.content,
      messageId: undefined,
      truncated: false,
      content: "",
      reasoning: "",
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (busy = true) => {
      clearTimeout(timer);
      timer = undefined;
      setAsked((now) => (busy && now !== undefined && now.run !== run ? now : { run, live, busy }));
    };
    setProblem(undefined);
    setOutcome(undefined);
    setAsked({ run, live, busy: true });

    let failure: string | undefined;
    try {
      for await (const event of readChatStream(await chatApi.ask(id, question, signal))) {
        if (event.type === "start") {
          live = { ...live, messageId: event.messageId, truncated: event.truncated };
          show();
          // The list gets the new chat, or moves this one to the top.
          void queryClient.invalidateQueries({ queryKey: LIST });
        } else if (event.type === "delta") {
          live = {
            ...live,
            content: live.content + (event.content ?? ""),
            reasoning: live.reasoning + (event.reasoning ?? ""),
          };
          timer ??= setTimeout(show, SHOW_EVERY_MS);
        } else if (event.type === "error") {
          failure = failureText(event.code);
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        failure = askFailure(error);
        if (error instanceof ApiError && error.status === 503) {
          void queryClient.invalidateQueries({ queryKey: ["node"] });
        }
      }
    }
    clearTimeout(timer);
    if (isCurrent()) show();

    const { messageId } = live;
    const before = messages.at(-1)?.id;
    const isStored = () => {
      const stored = storedMessages(queryClient, id);
      if (messageId !== undefined) return stored.some((m) => m.id === messageId);
      const last = stored.at(-1);
      return last?.role === "assistant" && last.id !== before; // stopped while it was waiting
    };
    // A new version without text is not stored: the old answer stays.
    const expected =
      (messageId !== undefined || signal.aborted) &&
      (question.kind !== "regenerate" || live.content.trim() !== "");
    // Without an id the PC may never have had the request.
    for (const wait of STORED_AFTER_MS.slice(0, messageId === undefined ? 3 : undefined)) {
      await sleep(wait);
      if (!isCurrent()) {
        setAsked((now) => (now?.run === run ? undefined : now));
        void refresh(id); // the chat may be open again by now
        return true;
      }
      await refresh(id);
      if (!expected || isStored()) break;
    }

    if (!isCurrent()) return true;
    running.current = undefined;
    if (expected && !isStored() && live.content !== "") {
      setAsked({ run, live, busy: false });
      failure ??= "The answer could not be read back from the server.";
    } else {
      setAsked(undefined);
    }
    if (failure !== undefined && !isStored()) setProblem({ chatId: id, text: failure });
    else setOutcome({ chatId: id, text: outcomeText(failure, signal.aborted) });
    if (messages.length <= 2) {
      for (const wait of TITLE_AFTER_MS) setTimeout(() => void refresh(id), wait);
    }
    if (question.kind === "regenerate" || messageId !== undefined) return true;
    // By its id: the owner may have sent the same text before.
    const last = storedMessages(queryClient, id).findLast((m) => m.role === "user");
    return last?.content === question.content && !messages.some((m) => m.id === last.id);
  }

  const here = asked?.live.chatId === chatId ? asked : undefined;
  return {
    ask,
    stop: () => running.current?.controller.abort(),
    live: here?.live,
    busy: here?.busy ?? false,
    problem: problem?.chatId === chatId ? problem?.text : undefined,
    /** How the answer ended, for screen readers. A `problem` is read out by itself. */
    outcome: outcome?.chatId === chatId ? outcome?.text : undefined,
  };
}
