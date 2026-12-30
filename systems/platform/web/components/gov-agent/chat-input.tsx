"use client";

import AttachmentIcon from "@atlaskit/icon/core/attachment";
import SendIcon from "@atlaskit/icon/core/send";
import IconButton from "@atlaskit/button/icon/button";
import TextArea from "@atlaskit/textarea";
import Tooltip from "@atlaskit/tooltip";
import {
  createElement,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useRef,
} from "react";
import { ATTACHMENT_ACCEPT } from "./attachment-accept";

const MAX_MESSAGE_LENGTH = 500;

type ChatInputProps = {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  canSubmit: boolean;
  ariaLabel: string;
  placeholder: string;
  submitLabel: string;
  attachmentLabel?: string | undefined;
  onFiles?: ((files: File[]) => void) | undefined;
  showCounter?: boolean | undefined;
  fileInputTestId?: string | undefined;
  formRef?: RefObject<HTMLFormElement | null> | undefined;
  textareaRef?: RefObject<HTMLTextAreaElement | null> | undefined;
  formClassName?: string | undefined;
  fieldClassName?: string | undefined;
  textareaClassName?: string | undefined;
  counterClassName?: string | undefined;
  attachmentButtonClassName?: string | undefined;
  attachmentButtonRef?: RefObject<HTMLButtonElement | null> | undefined;
  sendButtonClassName?: string | undefined;
  children?: ReactNode;
  leading?: ReactNode;
  isStreaming?: boolean | undefined;
  onStop?: (() => void) | undefined;
  stopLabel?: string | undefined;
};

function applyClasses(node: HTMLElement | null, classNames: string | undefined): void {
  if (!node || !classNames) return;
  for (const name of classNames.split(/\s+/)) {
    if (name) node.classList.add(name);
  }
}

export function ChatInput({
  value,
  onChange,
  onSubmit,
  canSubmit,
  ariaLabel,
  placeholder,
  submitLabel,
  attachmentLabel,
  onFiles,
  showCounter = false,
  fileInputTestId,
  formRef,
  textareaRef,
  formClassName,
  fieldClassName,
  textareaClassName,
  counterClassName,
  attachmentButtonClassName,
  attachmentButtonRef,
  sendButtonClassName,
  children,
  leading,
  isStreaming = false,
  onStop,
  stopLabel = "Hentikan",
}: ChatInputProps) {
  const localFileInputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const lastSubmitAtRef = useRef(0);

  const submit = useCallback(() => {
    if (!canSubmit) return;
    const now = Date.now();
    if (now - lastSubmitAtRef.current < 250) return;
    lastSubmitAtRef.current = now;
    onSubmit();
  }, [canSubmit, onSubmit]);

  const handleFiles = useCallback(
    (files: FileList | File[] | null) => {
      if (!files || !onFiles) return;
      const list = Array.from(files);
      if (list.length > 0) onFiles(list);
    },
    [onFiles],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key !== "Enter" || event.shiftKey) return;
      if (event.nativeEvent.isComposing || composingRef.current) {
        return;
      }
      event.preventDefault();
      submit();
    },
    [submit],
  );

  const attachmentRef = useCallback(
    (node: HTMLButtonElement | null) => {
      applyClasses(node, attachmentButtonClassName);
      if (attachmentButtonRef) attachmentButtonRef.current = node;
    },
    [attachmentButtonClassName, attachmentButtonRef],
  );

  const sendRef = useCallback(
    (node: HTMLButtonElement | null) => {
      applyClasses(node, sendButtonClassName);
    },
    [sendButtonClassName],
  );

  return (
    <form
      ref={formRef}
      className={formClassName}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onDragOver={
        onFiles
          ? (event) => {
              event.preventDefault();
            }
          : undefined
      }
      onDrop={
        onFiles
          ? (event) => {
              event.preventDefault();
              handleFiles(event.dataTransfer.files);
            }
          : undefined
      }
      onPaste={
        onFiles
          ? (event) => {
              const clipboardFiles: File[] = [];
              if (event.clipboardData.files.length > 0) {
                clipboardFiles.push(...Array.from(event.clipboardData.files));
              } else {
                for (const item of Array.from(event.clipboardData.items)) {
                  if (item.kind !== "file") continue;
                  const file = item.getAsFile();
                  if (file) clipboardFiles.push(file);
                }
              }
              if (clipboardFiles.length > 0) {
                event.preventDefault();
                handleFiles(clipboardFiles);
              }
            }
          : undefined
      }
    >
      {onFiles ? (
        <input
          ref={localFileInputRef}
          type="file"
          multiple
          accept={ATTACHMENT_ACCEPT}
          data-testid={fileInputTestId}
          className="gov-agent-chat-input__file"
          onChange={(event) => {
            handleFiles(event.target.files);
            event.target.value = "";
          }}
          aria-hidden="true"
          tabIndex={-1}
        />
      ) : null}
      {leading}
      <div className={fieldClassName}>
        {children}
        <div className="gov-agent-chat-input__control">
          <TextArea
            ref={textareaRef}
            className={textareaClassName}
            value={value}
            name="message"
            maxLength={MAX_MESSAGE_LENGTH}
            minimumRows={1}
            resize="smart"
            aria-label={ariaLabel}
            placeholder={placeholder}
            onChange={(event) => {
              onChange(event.target.value);
            }}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
          />
        </div>
        {onFiles ? (
          <Tooltip content={attachmentLabel ?? "Lampirkan berkas"}>
            {(tooltipProps) =>
              createElement(
                IconButton,
                Object.assign({}, tooltipProps, {
                  ref: attachmentRef,
                  type: "button" as const,
                  appearance: "subtle" as const,
                  spacing: "compact" as const,
                  label: attachmentLabel ?? "Lampirkan berkas",
                  icon: AttachmentIcon,
                  isTooltipDisabled: true,
                  onClick: () => {
                    localFileInputRef.current?.click();
                  },
                }),
              )
            }
          </Tooltip>
        ) : null}
        {showCounter ? (
          <span
            className={counterClassName ?? "gov-agent-chat-input__count"}
            aria-live="polite"
            aria-label={`${String(value.length)} dari ${String(MAX_MESSAGE_LENGTH)} karakter`}
          >
            {value.length}/{MAX_MESSAGE_LENGTH}
          </span>
        ) : null}
        {isStreaming && onStop ? (
          <button
            type="button"
            className="gov-agent-chat-input__stop"
            aria-label={stopLabel}
            onClick={onStop}
          >
            {stopLabel}
          </button>
        ) : (
          <Tooltip content={submitLabel}>
            {(tooltipProps) =>
              createElement(
                IconButton,
                Object.assign({}, tooltipProps, {
                  ref: sendRef,
                  type: "submit" as const,
                  appearance: "primary" as const,
                  spacing: "compact" as const,
                  label: submitLabel,
                  icon: SendIcon,
                  isDisabled: !canSubmit,
                  isTooltipDisabled: true,
                }),
              )
            }
          </Tooltip>
        )}
      </div>
    </form>
  );
}
