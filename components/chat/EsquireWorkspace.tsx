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
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [startedHere, setStartedHere] = useState(false);

  useEffect(() => {
    let id = window.sessionStorage.getItem(CONVERSATION_KEY);
    if (!id) {
      id = crypto.randomUUID();
      window.sessionStorage.setItem(CONVERSATION_KEY, id);
    }
    setConversationId(id);
  }, []);

  const startNewConversation = useCallback(() => {
    const id = crypto.randomUUID();
    window.sessionStorage.setItem(CONVERSATION_KEY, id);
    setConversationId(id);
    setStartedHere(true);
  }, []);

  if (!conversationId) return null;

  return (
    <>
      {/* Keyed by conversation, like the form: a new conversation starts
          with an empty chat and no feedback prompts from the last one. */}
      <Chat
        key={`chat-${conversationId}`}
        configured={configured}
        conversationId={conversationId}
        onReset={startNewConversation}
        focusOnMount={startedHere}
      />
      {/* Keyed by conversation: a new conversation gets a new form, so
          nothing from the previous one can appear in it. */}
      <FeedbackForm key={conversationId} conversationId={conversationId} />
    </>
  );
}
