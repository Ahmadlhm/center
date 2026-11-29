import { useEffect, useState } from "react";
import { api, message } from "./model";
import { Button, CardHead, Empty, ErrorBox, Field, Select, Table } from "./ui";

type Activity = {
  at: string;
  by: string | null;
  actor: string | null;
  center: string | null;
  source: string;
  action: string;
  target: string;
  status: number | null;
  reason: string | null;
};
type ActivityPage = {
  until: string;
  hasNext: boolean;
  centers: { id: string; name: string; deletedAt: string | null }[];
  items: Activity[];
};
const sources: Record<string, string> = {
  identity: "الحسابات والمراكز",
  people: "الطلاب والهيكل",
  education: "التعليم والتقارير",
  work: "الدوام والتكليفات",
  import: "الاستيراد",
  documents: "الشهادات",
  gateway: "بوابة النظام",
};
const stamp = new Intl.DateTimeFormat("ar-JO-u-nu-latn", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "Asia/Amman",
});

export function PlatformActivity() {
  const [kind, setKind] = useState("audit");
  const [center, setCenter] = useState("");
  const [source, setSource] = useState("");
  const [since, setSince] = useState("");
  const [through, setThrough] = useState("");
  const [until, setUntil] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ActivityPage>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  function changed() {
    setPage(1);
    setUntil("");
  }
  useEffect(() => {
    const params = new URLSearchParams({ kind, page: String(page) });
    if (center) params.set("center", center);
    if (source) params.set("source", source);
    if (since) params.set("since", new Date(since + "T00:00:00+03:00").toISOString());
    if (until) params.set("until", until);
    else if (through) params.set("until", new Date(new Date(through + "T00:00:00+03:00").getTime() + 86_400_000).toISOString());
    let active = true;
    setBusy(true);
    setError("");
    api<ActivityPage>("/api/auth/activity?" + params)
      .then((result) => { if (active) setData(result); })
      .catch((error) => { if (active) setError(message(error)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [kind, center, source, since, through, until, page, refresh]);
  const centers = data?.centers ?? [];
  return (
    <section className="card">
      <CardHead title="سجل نشاط النظام" desc="وقت الأحداث حسب توقيت عمّان">
        <Button kind="outline" onClick={() => { changed(); setRefresh((value) => value + 1); }}>تحديث</Button>
      </CardHead>
      <div className="toolbar panel">
        <Field label="السجل">
          <Select value={kind} onChange={(value) => { setKind(value); setSource(""); changed(); }}
            options={[{ value: "audit", name: "التدقيق والإجراءات" }, { value: "api", name: "طلبات النظام ونتائجها" }]} />
        </Field>
        <Field label="المركز">
          <Select value={center} onChange={(value) => { setCenter(value); changed(); }} placeholder="كل المراكز"
            options={centers.map((item) => ({ value: item.id, name: item.name + (item.deletedAt ? " (محذوف)" : "") }))} />
        </Field>
        <Field label="الخدمة">
          <Select value={source} onChange={(value) => { setSource(value); changed(); }} placeholder="كل الخدمات"
            options={Object.entries(sources)
              .filter(([value]) => kind === "api" || ["identity", "people", "education", "work"].includes(value))
              .map(([value, name]) => ({ value, name }))} />
        </Field>
        <Field label="من تاريخ">
          <input type="date" value={since} max={through || undefined} onChange={(event) => { setSince(event.target.value); changed(); }} />
        </Field>
        <Field label="إلى تاريخ">
          <input type="date" value={through} min={since || undefined} onChange={(event) => { setThrough(event.target.value); changed(); }} />
        </Field>
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
      {!error && (busy ? <Empty title="جارٍ تحميل السجل…" /> : data?.items.length ? (
        <Table headers={["الوقت", "الحساب", "المركز", "الخدمة", "الإجراء", "المرجع", kind === "api" ? "HTTP" : "التفاصيل"]}>
          {data.items.map((item, index) => (
            <tr key={item.at + index}>
              <td>{stamp.format(new Date(item.at))}</td>
              <td>{item.actor ?? item.by ?? "—"}</td>
              <td>{centers.find((x) => x.id === item.center)?.name ?? (item.center ? "مركز غير معروف" : "المنصة")}</td>
              <td>{sources[item.source] ?? item.source}</td>
              <td><code dir="ltr">{item.action}</code></td>
              <td style={{ overflowWrap: "anywhere" }}><bdi>{item.target}</bdi></td>
              <td>{item.status ?? item.reason ?? "—"}</td>
            </tr>
          ))}
        </Table>
      ) : <Empty title="لا توجد أحداث ضمن التصفية المحددة" />)}
      <div className="pager">
        <Button kind="outline" disabled={busy || page === 1}
          onClick={() => { setUntil(data?.until ?? until); setPage(page - 1); }}>السابق</Button>
        <span>{page}</span>
        <Button kind="outline" disabled={busy || !!error || !data?.hasNext}
          onClick={() => { setUntil(data?.until ?? until); setPage(page + 1); }}>التالي</Button>
      </div>
    </section>
  );
}
