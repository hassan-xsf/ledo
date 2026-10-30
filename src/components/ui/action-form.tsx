"use client";

import { createContext, useActionState, useContext, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { CircleAlert, CircleCheck, LoaderCircle } from "lucide-react";
import { cn } from "@/components/cn";
import { Button, type ButtonSize, type ButtonVariant } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { ActionResult, FormAction } from "@/app/actions/result";

const PendingContext = createContext(false);

/**
 * A form bound to a server action returning ActionResult. Submits inside a
 * transition (so inputs keep their values on validation errors), shows the
 * result inline and exposes the pending state to <SubmitButton>.
 */
export function ActionForm({
  action,
  children,
  className,
  confirm,
  resetOnSuccess = false,
  showMessage = true,
  messageClassName,
  onResult,
}: {
  action: FormAction;
  children: ReactNode;
  className?: string;
  /** Ask before submitting (destructive actions). */
  confirm?: string;
  resetOnSuccess?: boolean;
  showMessage?: boolean;
  messageClassName?: string;
  onResult?: (result: ActionResult) => void;
}) {
  const [state, dispatch, pending] = useActionState(action, null);
  const [, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const confirmRef = useRef<HTMLDialogElement>(null);
  const pendingData = useRef<FormData | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!state) return;
    setVisible(true);
    onResult?.(state);
    if (state.ok && resetOnSuccess) formRef.current?.reset();
    const t = setTimeout(() => setVisible(false), state.ok ? 5000 : 12000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  return (
    <PendingContext.Provider value={pending}>
      <form
        ref={formRef}
        className={className}
        onSubmit={(e) => {
          e.preventDefault();
          const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
          const fd = new FormData(e.currentTarget, submitter);
          if (confirm) {
            pendingData.current = fd;
            confirmRef.current?.showModal();
            return;
          }
          startTransition(() => dispatch(fd));
        }}
      >
        {children}
        {showMessage && visible && state ? <FormMessage result={state} className={messageClassName} /> : null}
      </form>
      {confirm ? (
        <Dialog ref={confirmRef} title="Are you sure?" description={confirm}>
          <div className="flex justify-end gap-2">
            <Button size="md" onClick={() => confirmRef.current?.close()}>
              Cancel
            </Button>
            <Button
              size="md"
              variant="danger"
              onClick={() => {
                confirmRef.current?.close();
                const fd = pendingData.current;
                if (fd) startTransition(() => dispatch(fd));
              }}
            >
              Confirm
            </Button>
          </div>
        </Dialog>
      ) : null}
    </PendingContext.Provider>
  );
}

export function useActionPending() {
  return useContext(PendingContext);
}

export function FormMessage({ result, className }: { result: ActionResult; className?: string }) {
  const text = result.ok ? result.message : result.error;
  if (!text) return null;
  return (
    <p
      role={result.ok ? "status" : "alert"}
      className={cn(
        "flex items-start gap-1.5 text-xs",
        result.ok ? "text-tone-green" : "text-tone-red",
        className,
      )}
    >
      {result.ok ? <CircleCheck className="mt-0.5 size-3.5 shrink-0" /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0" />}
      <span className="min-w-0 break-words">{text}</span>
    </p>
  );
}

export function SubmitButton({
  children,
  variant = "primary",
  size = "sm",
  className,
  name,
  value,
  disabled,
  title,
  pendingLabel,
}: {
  children: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  name?: string;
  value?: string;
  disabled?: boolean;
  title?: string;
  pendingLabel?: ReactNode;
}) {
  const pending = useActionPending();
  return (
    <Button
      type="submit"
      variant={variant}
      size={size}
      className={className}
      name={name}
      value={value}
      disabled={disabled || pending}
      title={title}
      aria-busy={pending}
    >
      {pending ? <LoaderCircle className="animate-spin" /> : null}
      {pending && pendingLabel ? pendingLabel : children}
    </Button>
  );
}
