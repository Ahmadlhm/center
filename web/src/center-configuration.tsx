import { useCallback, useEffect, useState } from "react";
import {
  api,
  base,
  message,
  type Center,
  type Context,
  type Education,
  type People,
  type Session,
  type Staff,
} from "./model";
import type { Catalog } from "./quran";
import { CatalogEditor } from "./catalog-editor";
import { Setup, StaffPage, UnitKindsDialog } from "./settings";
import { Contests } from "./programs";
import { Groups } from "./learning";
import { StaffDuty } from "./staff-duty";
import { Button, CardHead, Empty, ErrorBox, Tabs, Toast } from "./ui";

export function CenterConfiguration({
  center,
  user,
  reload,
  tab,
  onTab,
}: {
  center: Center;
  user: Session;
  reload: () => Promise<void>;
  tab: string;
  onTab: (tab: string) => void;
}) {
  const [data, setData] =
    useState<Pick<Context, "people" | "education" | "staff" | "catalog">>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editUnitKinds, setEditUnitKinds] = useState(false);
  const endpoint = base(center);
  const refresh = useCallback(async () => {
    const [people, teaching, staff, catalog] = await Promise.all([
      api<Omit<People, "students" | "enrollments">>(
        endpoint + "/people/configuration",
      ),
      api<Pick<Education, "settings" | "competitions">>(
        endpoint + "/education/configuration",
      ),
      api<Staff[]>(endpoint + "/identity/staff/configuration"),
      api<Catalog>(endpoint + "/education/catalog?configuration=true"),
    ]);
    setData({
      people: { ...people, students: [], enrollments: [] },
      education: {
        ...teaching,
        meetings: [],
        courses: [],
        commissions: [],
        entries: [],
        followUps: [],
      },
      staff,
      catalog,
    });
    setError("");
  }, [endpoint]);
  useEffect(() => {
    void refresh().catch((error) => setError(message(error)));
  }, [refresh]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!data)
    return error ? (
      <ErrorBox>{error}</ErrorBox>
    ) : (
      <Empty title="جارٍ تحميل الإعدادات…" />
    );
  const c: Context = {
    ...data,
    center: { ...center, roles: ["admin"], units: [] },
    user,
    work: { tasks: [], checkIns: [] },
    refresh,
    notify: setNotice,
  };
  return (
    <>
      <Tabs
        value={tab === "structure" ? "settings" : tab}
        onChange={onTab}
        items={[
          { value: "settings", name: "الهيكل والموقع" },
          { value: "catalog", name: "كتالوج المركز" },
          { value: "groups", name: "الشعب" },
          { value: "staff", name: "الحسابات والصلاحيات" },
          { value: "duties", name: "إعدادات دوام الموظفين" },
          { value: "contests", name: "المسابقة السنوية" },
        ]}
      />
      {error && <ErrorBox>{error}</ErrorBox>}
      {(tab === "settings" || tab === "structure") && <Setup key={tab} c={c} reloadUser={reload} initialTab={user.platform || tab === "structure" ? "structure" : "profile"} />}
      {tab === "catalog" && (
        <CatalogEditor catalog={data.catalog} centerId={center.id} unitTypes={
          <section className="card">
            <CardHead title="تسميات وحدات المركز">
              <Button onClick={() => setEditUnitKinds(true)}>تعديل التسميات</Button>
            </CardHead>
            <div className="info-strip">
              {(c.people.unitKinds ?? c.catalog.unitKinds).map((kind) => <span key={kind}>{kind}</span>)}
            </div>
          </section>
        } saved={(catalog) => {
          setData({
            ...data,
            catalog,
            education: {
              ...data.education,
              settings: {
                levels: catalog.levels.filter((level) => level.active).map((level) => level.key),
                types: catalog.groupTypes,
              },
            },
          });
        }} />
      )}
      {editUnitKinds && <UnitKindsDialog c={c} close={() => setEditUnitKinds(false)}
        saved={(unitKinds) => setData((current) => current && { ...current, people: { ...current.people, unitKinds } })} />}
      {tab === "groups" && <Groups c={c} configuration />}
      {tab === "staff" && <StaffPage c={c} />}
      {tab === "duties" && <StaffDuty c={c} configuration />}
      {tab === "contests" && (
        <>
          <Contests c={c} configuration />
          <CatalogEditor catalog={data.catalog} centerId={center.id} contestOnly
            saved={(catalog) => setData((current) => current && { ...current, catalog })} />
        </>
      )}
      {notice && <Toast>{notice}</Toast>}
    </>
  );
}
