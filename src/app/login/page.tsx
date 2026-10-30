import type { Metadata } from "next";
import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { login } from "./actions";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const next = typeof query.next === "string" ? query.next : "/";
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-16">
      <form action={login} className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-border-strong bg-surface p-6 shadow-pop">
        <div>
          <h1 className="text-[15px] font-semibold tracking-tight">Sign in to Ledo</h1>
          <p className="mt-0.5 text-xs text-muted">Use the username and password you were given.</p>
        </div>
        <input type="hidden" name="next" value={next} />
        <Field label="Username" htmlFor="user">
          <Input id="user" name="user" autoComplete="username" required autoFocus />
        </Field>
        <Field label="Password" htmlFor="password">
          <Input id="password" name="password" type="password" autoComplete="current-password" required />
        </Field>
        {query.error ? (
          <p role="alert" className="text-xs text-tone-red">
            Wrong username or password.
          </p>
        ) : null}
        <Button type="submit" variant="primary" size="md">
          <LogIn />
          Sign in
        </Button>
      </form>
    </main>
  );
}
