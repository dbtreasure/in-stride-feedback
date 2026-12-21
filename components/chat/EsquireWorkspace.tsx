"use client";

import { useCallback, useEffect, useState } from "react";
import { Chat } from "@/components/chat/Chat";
import { FeedbackForm } from "@/components/feedback/FeedbackForm";

const CONVERSATION_KEY = "esquire:conversation";

/**
 * Holds the conversation's identity for the chat and the feedback form. The
 * id lives in session storage, so it survives a reload of this tab and is
 * replaced when the attorney starts a new conversation.
 */
export function EsquireWorkspace({ configured }: { configured: boolean }) {
  const [session, setSession] = useState<{
    id: string;
    chatKey: string;
    resumed: boolean;
  } | null>(null);
  const [startedHere, setStartedHere] = useState(false);

  useEffect(() => {
    const previous = window.sessionStorage.getItem(CONVERSATION_KEY);
    const id = previous || crypto.randomUUID();
    window.sessionStorage.setItem(CONVERSATION_KEY, id);
    setSession((current) => current ?? { id, chatKey: id, resumed: !!previous });
  }, []);

  const startNewConversation = useCallback(() => {
    const id = crypto.randomUUID();
    window.sessionStorage.setItem(CONVERSATION_KEY, id);
    setSession({ id, chatKey: id, resumed: false });
    setStartedHere(true);
  }, []);

  if (!session) return null;
  const conversationId = session.id;

  // Reload keeps the previous feedback form accessible. Starting another
  // rehearsal from the empty transcript, however, starts a separate task.
  // Keep the mounted chat (including any draft) as it plays the first turn.
  function startScenario() {
    const id = crypto.randomUUID();
    window.sessionStorage.setItem(CONVERSATION_KEY, id);
    setSession((current) => current && { ...current, id, resumed: false });
    return id;
  }

  return (
    <>
      <Chat
        key={`chat-${session.chatKey}`}
        configured={configured}
        conversationId={conversationId}
        onReset={startNewConversation}
        onStartScenario={session.resumed ? startScenario : undefined}
        focusOnMount={startedHere}
      />
      {/* Keyed by conversation: a new conversation gets a new form, so
          nothing from the previous one can appear in it. */}
      <FeedbackForm key={conversationId} conversationId={conversationId} />
    </>
  );
}
