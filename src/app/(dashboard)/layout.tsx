import { Sidebar } from "@/components/shell/nav";

export const dynamic = "force-dynamic";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const dryRun = process.env.OUTREACH_DRY_RUN !== "false";
  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      <Sidebar
        dryRun={dryRun}
        footer={
          <>
            <p className="font-medium text-muted">Kyne.dev lead pipeline</p>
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
