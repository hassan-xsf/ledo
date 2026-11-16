import { useEffect, useState } from "react";
import { ClipboardPen, RefreshCw, SkipForward } from "lucide-react";
import { call } from "../api";
import { Card, ErrorBox, FacebookIcon, IconButton, InstagramIcon, Skeleton } from "./ui";

type Day = { day: string; forms: number; insta: number; fb: number; other: number; skipped: number };

/** Your own forms / DMs / skips: today up top, every active day (last 90, UTC) below. */
export function Stats() {
  const [data, setData] = useState<{ today: string; days: Day[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    call<{ today: string; days: Day[] }>("/api/ext/stats")
      .then((r) => (setData(r), setError(null)))
      .catch((e) => setError((e as Error).message));
  }, [nonce]);

  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!data) return <Skeleton className="h-40" />;

  const t = data.days.find((d) => d.day === data.today) ?? { forms: 0, insta: 0, fb: 0, other: 0, skipped: 0 };
  const tiles = [
    { label: "Forms", n: t.forms, icon: <ClipboardPen className="h-4 w-4" /> },
    { label: "Insta", n: t.insta, icon: <InstagramIcon /> },
    { label: "FB", n: t.fb, icon: <FacebookIcon /> },
    { label: "Skipped", n: t.skipped, icon: <SkipForward className="h-4 w-4" /> },
  ];

  return (
    <div className="space-y-3 animate-fade-in">
      <div className="flex items-center justify-between">
        <h2 className="text-[13px] font-semibold">Today <span className="font-normal text-muted">(UTC)</span></h2>
        <IconButton aria-label="Refresh" onClick={() => setNonce((n) => n + 1)}>
          <RefreshCw className="h-4 w-4" />
        </IconButton>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {tiles.map((x) => (
          <Card key={x.label} className="p-3">
            <div className="flex items-center gap-1.5 text-xs text-muted">{x.icon}{x.label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{x.n}</div>
          </Card>
        ))}
      </div>
      {t.other > 0 && <p className="text-xs text-muted">+{t.other} other DMs (WhatsApp / email)</p>}

      <h2 className="pt-2 text-[13px] font-semibold">History</h2>
      {data.days.length === 0 ? (
        <p className="text-[13px] text-muted">Nothing yet. Send a form or a DM and it shows here.</p>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-[12px] tabular-nums">
            <thead className="text-muted">
              <tr className="border-b border-border">
                <th className="px-2.5 py-2 text-left font-medium">Day</th>
                <th className="px-1.5 py-2 text-right font-medium">Forms</th>
                <th className="px-1.5 py-2 text-right font-medium">Insta</th>
                <th className="px-1.5 py-2 text-right font-medium">FB</th>
                <th className="px-2.5 py-2 text-right font-medium">Skip</th>
              </tr>
            </thead>
            <tbody>
              {data.days.map((d) => (
                <tr key={d.day} className="border-b border-border last:border-0">
                  <td className="px-2.5 py-1.5">{d.day === data.today ? "Today" : d.day.slice(5)}</td>
                  <td className="px-1.5 py-1.5 text-right">{d.forms}</td>
                  <td className="px-1.5 py-1.5 text-right">{d.insta}</td>
                  <td className="px-1.5 py-1.5 text-right">{d.fb}</td>
                  <td className="px-2.5 py-1.5 text-right text-muted">{d.skipped}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
