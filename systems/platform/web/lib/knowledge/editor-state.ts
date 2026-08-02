import type { KnowledgeSaveSuccess } from "./types";
import { knowledgeEditSchema } from "./schema";

export type KnowledgeSaveSnapshot = {
  title: string;
  markdown: string;
  expectedEditVersion: number;
};

export type KnowledgeEditorState = {
  serverTitle: string;
  serverMarkdown: string;
  serverEditVersion: number;
  draftTitle: string;
  draftMarkdown: string;
  saveState: "idle" | "saving" | "saved" | "error";
  conflictEditVersion: number | null;
  message: string | null;
};

export type KnowledgeEditorAction =
  | { type: "draftTitleChanged"; value: string }
  | { type: "draftMarkdownChanged"; value: string }
  | { type: "saveStarted" }
  | { type: "saveSucceeded"; sent: KnowledgeSaveSnapshot; result: KnowledgeSaveSuccess }
  | { type: "saveFailed"; message: string }
  | { type: "saveConflicted"; currentEditVersion: number; message: string }
  | { type: "reset" }
  | { type: "loadLatest"; title: string; markdown: string; editVersion: number }
  | { type: "clearMessage" };

export function createKnowledgeEditorState(input: {
  title: string;
  markdown: string;
  editVersion: number;
}): KnowledgeEditorState {
  return {
    serverTitle: input.title,
    serverMarkdown: input.markdown,
    serverEditVersion: input.editVersion,
    draftTitle: input.title,
    draftMarkdown: input.markdown,
    saveState: "idle",
    conflictEditVersion: null,
    message: null,
  };
}

export function captureKnowledgeSave(state: KnowledgeEditorState): KnowledgeSaveSnapshot {
  const parsed = knowledgeEditSchema.parse({
    title: state.draftTitle,
    markdown: state.draftMarkdown,
  });
  return {
    title: parsed.title,
    markdown: parsed.markdown,
    expectedEditVersion: state.serverEditVersion,
  };
}

export function isKnowledgeEditorDirty(state: KnowledgeEditorState): boolean {
  return state.draftTitle !== state.serverTitle || state.draftMarkdown !== state.serverMarkdown;
}

export function knowledgeEditorReducer(
  state: KnowledgeEditorState,
  action: KnowledgeEditorAction,
): KnowledgeEditorState {
  switch (action.type) {
    case "draftTitleChanged":
      return { ...state, draftTitle: action.value };
    case "draftMarkdownChanged":
      return { ...state, draftMarkdown: action.value };
    case "saveStarted":
      return { ...state, saveState: "saving", conflictEditVersion: null, message: null };
    case "saveSucceeded":
      return {
        ...state,
        serverTitle: action.sent.title,
        serverMarkdown: action.sent.markdown,
        serverEditVersion: action.result.editVersion,
        saveState: "saved",
        conflictEditVersion: null,
        message: null,
      };
    case "saveFailed":
      return { ...state, saveState: "error", message: action.message };
    case "saveConflicted":
      return {
        ...state,
        saveState: "error",
        conflictEditVersion: action.currentEditVersion,
        message: action.message,
      };
    case "reset":
      return {
        ...state,
        draftTitle: state.serverTitle,
        draftMarkdown: state.serverMarkdown,
        saveState: "idle",
        conflictEditVersion: null,
        message: null,
      };
    case "loadLatest":
      return {
        serverTitle: action.title,
        serverMarkdown: action.markdown,
        serverEditVersion: action.editVersion,
        draftTitle: action.title,
        draftMarkdown: action.markdown,
        saveState: "idle",
        conflictEditVersion: null,
        message: null,
      };
    case "clearMessage":
      return { ...state, message: null };
  }
}
