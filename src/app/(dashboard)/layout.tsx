import { Sidebar } from "@/components/shell/nav";
import { currentUser } from "@/lib/current-user";
import { logout } from "@/app/login/actions";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  const dryRun = process.env.OUTREACH_DRY_RUN !== "false";
  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      <Sidebar
        dryRun={dryRun}
        intern={user.role === "intern"}
        footer={
          <>
            <form action={logout} className="flex items-center justify-between gap-2">
              <span className="font-medium text-muted">Signed in as {user.name}</span>
              <button type="submit" className="hover:text-fg">
                Sign out
              </button>
            </form>
            <p className="mt-0.5">Times shown in UTC</p>
          </>
        }
      />
      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</div>
      </main>
    </div>
  );
}
