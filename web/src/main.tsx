import {
  ChangePassword,
  minimumPasswordLength,
  TemporaryCredentials,
  type IssuedCredentials,
} from "./passwords";
import { CenterConfiguration } from "./center-configuration";
import { Directory, BrandMark, centerPath, formLogo, type Brand, type PublicCenter, type DirectoryData } from "./center-directory";
import { CatalogEditor } from "./catalog-editor";
import { PlatformActivity } from "./platform-activity";
import { PlatformPermissions } from "./platform-permissions";
import { StaffDuty } from "./staff-duty";
import type { Catalog } from "./quran";
import { InboxButton } from "./inbox";
import React, { useCallback, useEffect, useState, type FormEvent } from "react";
import { AuthenticatorMfa } from "./authenticator-mfa";
import { createRoot } from "react-dom/client";
import {
  Activity,
  ArrowLeft,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ClipboardCheck,
  DoorOpen,
  FileBarChart,
  FolderTree,
  GraduationCap,
  LayoutDashboard,
  LogOut,
  Menu,
  Search,
  ShieldCheck,
  Trophy,
  UserRound,
  Users,
  X,
} from "lucide-react";
import "@fontsource/scheherazade-new/400.css";
import "@fontsource/scheherazade-new/700.css";
import "./style.css";
import logo from "../../logo.png";
import {
  api,
  base,
  date,
  go,
  message,
  roleLabel,
  uid,
  type Center,
  type Context,
  type Education,
  type People,
  type Session,
  type Staff,
  type Work,
} from "./model";
import {
  Add,
  Button,
  Dialog,
  Empty,
  ErrorBox,
  Field,
  Select,
  Toast,
  val,
  options,
  Badge,
  Table,
  Tabs,
} from "./ui";
import { Dashboard } from "./dashboard";
import {
  Groups,
  GroupDetail,
  Students,
  StudentDetail,
  MeetingDetail,
} from "./learning";
import {
  Setup,
  StaffPage,
  Reports,
  Imports,
  Tasks,
  PasskeyPage,
  FollowTeachers,
} from "./admin";
import { Courses, CourseDetail, Contests } from "./programs";

const sections = [
  {
    name: "العمل اليومي",
    items: [
      { key: "home", name: "متابعة اليوم", icon: LayoutDashboard },
      { key: "groups", name: "الشعب", icon: FolderTree },
      { key: "students", name: "الطلاب", icon: Users },
      {
        key: "work",
        name: "متابعة المعلّمين",
        icon: Activity,
        scope: "manager",
      },
      { key: "tasks", name: "التكليفات", icon: ClipboardCheck },
      { key: "duty", name: "دوام الموظفين", icon: CalendarDays },
    ],
  },
  {
    name: "البرامج",
    items: [
      { key: "courses", name: "الدورات", icon: BookOpen },
      { key: "recitation", name: "دورات التلاوة", icon: GraduationCap },
      { key: "contests", name: "المسابقات", icon: Trophy },
    ],
  },
  {
    name: "إدارة المركز",
    items: [{ key: "reports", name: "التقارير", icon: FileBarChart }],
  },
];
function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [hash, setHash] = useState(location.hash.slice(1));
  const [directory, setDirectory] = useState<DirectoryData>();
  const [directoryError, setDirectoryError] = useState("");
  const platformPortal = /^\/admin\/?$/.test(location.pathname);
  const centerId = /^\/c\/([^/]+)\/?$/.exec(location.pathname)?.[1];
  const center = directory?.centers.find(c => c.id === centerId);
  const publicAction = hash === "apply" || hash === "forgot" || /^(activate|reset)\//.test(hash);
  const readDirectory = useCallback(async () => {
    try {
      setDirectory(await api<DirectoryData>("/api/auth/directory"));
      setDirectoryError("");
    } catch (e) { setDirectoryError(message(e)); }
  }, []);
  useEffect(() => {
    const change = () => setHash(location.hash.slice(1));
    const expired = () => setSession(null);
    window.addEventListener("hashchange", change);
    window.addEventListener("session-expired", expired);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("session-expired", expired);
    };
  }, []);
  const load = useCallback(async () => {
    try {
      setSession(await api<Session>("/api/auth/me"));
    } catch {
      setSession(null);
    }
  }, []);
  useEffect(() => {
    void load();
    void readDirectory();
  }, [load, readDirectory]);
  const logout = async () => {
    await api("/api/auth/logout", "POST");
    setSession(null);
    go("");
  };
  if (hash === "platform" || hash.startsWith("platform/")) {
    const action = hash.slice(9);
    return <Redirect to={"/admin" + (action && action !== "login" ? "#" + action : "")} />;
  }
  if (directoryError && !directory) return <div className="standalone"><ErrorBox>{directoryError} <Button onClick={() => void readDirectory()}>إعادة المحاولة</Button></ErrorBox></div>;
  if (session === undefined || !directory)
    return (
      <div className="loading">
        <img src={logo} alt="" />
        <p>جارٍ فتح المنصة…</p>
      </div>
    );
  if (centerId && !center) return <div className="standalone"><Empty title="هذا المركز غير متاح"><a className="btn" href="/">اختيار مركز آخر</a></Empty></div>;
  if (publicAction || (platformPortal && !session?.platform) || (center && !session?.centers.some(c => c.id === center.id)))
    return <Auth key={hash} hash={hash} platform={platformPortal} center={center} brand={directory.brand} login={load} />;
  if (!platformPortal && !center) {
    if (hash && session?.centers.length === 1) {
      return <Redirect to={centerPath(session.centers[0].id) + "#" + hash} />;
    }
    return <Directory directory={directory} />;
  }
  if (!session) return null;
  if (session.mustChangePassword)
    return <ChangePassword forced platform={session.platform} done={load} logout={logout} />;
  if (session.platform && session.requiresMfa)
    return (
      <AuthenticatorMfa
        enrolled={session.hasAuthenticator}
        done={load}
        logout={logout}
      />
    );
  if (platformPortal && session.platform)
    return <Platform user={session} logout={logout} brand={directory.brand} refreshBrand={readDirectory} />;
  if (!session.centers.length)
    return (
      <div className="standalone">
        <Empty title="لا توجد عضوية مفعّلة في مركز">
          <Button onClick={() => void logout()}>تسجيل الخروج</Button>
        </Empty>
      </div>
    );
  return (
    <Workspace user={session} center={session.centers.find(c => c.id === centerId)!} hash={hash} logout={logout} reloadUser={async () => { await Promise.all([load(), readDirectory()]); }} />
  );
}
function Redirect({ to }: { to: string }) {
  useEffect(() => { location.replace(to); }, [to]);
  return null;
}
const demos = [
  { name: "مدير المركز", email: "admin@demo.local", pass: "Demo-Admin-2026!" },
  { name: "معلّم", email: "teacher@demo.local", pass: "Demo-Teacher-2026!" },
  {
    name: "إدارة المنصة",
    email: "platform@demo.local",
    pass: "Demo-Platform-2026!",
  },
];
function Auth({
  hash,
  platform,
  brand,
  center,
  login,
}: {
  hash: string;
  platform: boolean;
  brand: Brand;
  center?: PublicCenter;
  login: () => Promise<void>;
}) {
  const [demo, setDemo] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  const apply = hash === "apply";
  const activate = hash.startsWith("activate/");
  const forgot = hash === "forgot";
  const reset = hash.startsWith("reset/");
  const newPassword = activate || reset;
  const minimum = minimumPasswordLength(platform);
  const signInPage = !apply && !activate && !forgot && !reset;
  const portal = platform ? "platform" : "center";
  const loginLink = platform ? "/admin" : center ? centerPath(center.id) : "/";
  useEffect(() => {
    void api<{ demo: boolean }>("/api/auth/info")
      .then((x) => setDemo(x.demo))
      .catch(() => {});
  }, []);
  async function signIn(email: string, password: string, selected = center?.id) {
    await api("/api/auth/login", "POST", { email, password, portal, center: selected });
    if (selected && selected !== center?.id) { location.replace(centerPath(selected)); return; }
    go("");
    await login();
  }
  async function run(fn: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const password = String(f.get("password") ?? "");
      if (forgot) {
        await api("/api/auth/password/forgot", "POST", {
          email: val(f, "email"),
          portal,
          center: center?.id,
        });
        setDone(
          "إذا كان البريد مسجّلًا ستصلك رسالة الاستعادة عند تفعيل البريد. تواصل مع مدير المنصة إذا لم تصلك.",
        );
      } else if (reset) {
        if (password !== f.get("confirm"))
          throw new Error("تأكيد كلمة المرور غير مطابق.");
        await api("/api/auth/password/reset", "POST", {
          token: hash.split("/")[1],
          password,
          center: center?.id,
          portal,
        });
        setDone("تم تحديث كلمة المرور. يمكنك تسجيل الدخول من جديد.");
      } else if (apply) {
        await api("/api/auth/requests", "POST", {
          name: val(f, "name"),
          contact: val(f, "contact"),
          email: val(f, "email"),
        });
        setDone(
          "استلمت إدارة المنصة طلبك. سيتواصل معك مدير المنصة بعد مراجعته.",
        );
      } else if (activate) {
        const r = await api<{ email: string; center: string }>("/api/auth/activate", "POST", {
          token: hash.split("/")[1],
          password,
        });
        await signIn(r.email, password, r.center);
      } else await signIn(val(f, "email"), password);
    });
  }
  return (
    <main className="auth">
      <section className="auth-art">
        <div className="auth-arch" />
        <div className="auth-identity">
          <BrandMark brand={center ?? brand} general={!center} />
          <p>{center || platform ? brand.name : "إدارة المراكز القرآنية"}</p>
          <h1>{center?.name ?? (platform ? "إدارة المنصة" : brand.name)}</h1>
        </div>
      </section>
      <section className="auth-content">
        <div className="auth-form">
          <h2>
            {forgot
              ? "نسيت كلمة المرور"
              : reset
                ? "إعادة تعيين كلمة المرور"
                : apply
                  ? "انضمام مركز جديد"
                  : activate
                    ? "تفعيل الحساب"
                    : platform ? "دخول مدير المنصة" : "دخول المركز"}
          </h2>
          <p>
            {forgot
              ? "أدخل البريد المرتبط بحسابك."
              : newPassword
                ? "اختر كلمة مرور جديدة من " + minimum + " خانات على الأقل."
                : apply
                  ? "أرسل بيانات المركز لتراجعها إدارة المنصة."
                  : platform
                    ? "أدخل بيانات حساب إدارة المنصة، ثم رمز التحقق من التطبيق."
                    : "للمديرين والمعلّمين في المراكز المسجّلة."}
          </p>
          {error && <ErrorBox>{error}</ErrorBox>}
          {done ? (
            <div className="notice">{done}</div>
          ) : (
            <form onSubmit={submit} className="auth-fields">
              {apply && (
                <>
                  <Field label="اسم المركز">
                    <input name="name" required />
                  </Field>
                  <Field label="اسم المدير المقترح">
                    <input name="contact" required />
                  </Field>
                </>
              )}
              {!activate && !reset && (
                <Field label="البريد الإلكتروني">
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    dir="ltr"
                    placeholder="name@example.com"
                    required
                  />
                </Field>
              )}
              {!apply && !forgot && (
                <Field label="كلمة المرور">
                  <input
                    name="password"
                    type="password"
                    dir="ltr"
                    autoComplete={newPassword ? "new-password" : "current-password"}
                    minLength={newPassword ? minimum : undefined}
                    maxLength={newPassword ? 128 : undefined}
                    required
                  />
                </Field>
              )}
              {reset && (
                <Field label="تأكيد كلمة المرور">
                  <input
                    name="confirm"
                    type="password"
                    autoComplete="new-password"
                    required
                  />
                </Field>
              )}
              <Button type="submit" disabled={busy}>
                {forgot
                  ? "إرسال رابط الاستعادة"
                  : reset
                    ? "حفظ كلمة المرور"
                    : apply
                      ? "إرسال الطلب"
                      : activate
                        ? "تفعيل حسابي"
                        : "تسجيل الدخول"}
                <ArrowLeft size={17} />
              </Button>
            </form>
          )}
          {demo && signInPage && (
            <div className="demo">
              <small>تجربة المنصة ببيانات نموذجية</small>
              <div>
                {demos.filter((d) => (d.email === "platform@demo.local") === platform).map((d) => (
                  <Button
                    key={d.email}
                    kind="outline"
                    disabled={busy}
                    onClick={() => void run(() => signIn(d.email, d.pass))}
                  >
                    {d.name}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {signInPage && (
            <div>
              <a className="auth-link" href="#forgot">
                نسيت كلمة المرور؟
              </a>
            </div>
          )}
          {!signInPage ? (
            <a className="auth-link" href={loginLink}>العودة إلى تسجيل الدخول <ArrowLeft size={15} /></a>
          ) : (
            <div className="auth-switch">
              <a className="auth-link" href="/">
                {platform ? "بوابة دخول المركز" : "تغيير المركز"}
                <ArrowLeft size={15} />
              </a>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
type PlatformData = {
  requests: {
    id: string;
    name: string;
    email: string;
    contact: string;
    state: string;
    created: string;
    reason?: string;
  }[];
  centers: (Omit<Center, "roles" | "units"> & { active: boolean })[];
};
function Platform({
  user,
  logout,
  brand,
  refreshBrand,
}: {
  user: Session;
  logout: () => Promise<void>;
  brand: Brand;
  refreshBrand: () => Promise<void>;
}) {
  const [tab, setTab] = useState("centers");
  const [editBrand, setEditBrand] = useState(false);
  const [selected, setSelected] = useState("");
  const [configurationTab, setConfigurationTab] = useState("settings");
  const [creation, setCreation] = useState<{ id: string; withDirector: boolean }>();
  const [catalog, setCatalog] = useState<Catalog>();
  const [credentials, setCredentials] = useState<IssuedCredentials>();
  const [data, setData] = useState<PlatformData>();
  const [error, setError] = useState("");
  const [token, setToken] = useState("");
  const [decision, setDecision] = useState<{
    id: string;
    approve: boolean;
  } | null>(null);
  const [deleteCenter, setDeleteCenter] = useState<PlatformData["centers"][number]>();
  const reload = () =>
    api<PlatformData>("/api/auth/requests")
      .then(setData)
      .catch((e) => setError(message(e)));
  const openCenterAccounts = (id: string) => {
    setSelected(id);
    setConfigurationTab("staff");
    setTab("configuration");
  };
  useEffect(() => {
    void reload();
    void api<Catalog>("/api/auth/catalog")
      .then(setCatalog)
      .catch((e) => setError(message(e)));
  }, []);
  const current = data?.centers.find((x) => x.id === selected);
  return (
    <main className="standalone admin-platform">
      <div className="page-head">
        <div>
          <h1>إدارة المنصة</h1>
          <p>المراكز والكتالوج والمناهج وصلاحيات الحسابات</p>
        </div>
        <div className="actions">
          {tab === "centers" && (
            <Add onClick={() => setCreation({ id: uid(), withDirector: true })}>
              إضافة مركز
            </Add>
          )}
          <Button kind="outline" onClick={() => void logout()}>
            <LogOut size={17} />
            تسجيل الخروج
          </Button>
        </div>
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { value: "centers", name: "الطلبات والمراكز" },
          { value: "configuration", name: "إعدادات المراكز" },
          { value: "catalog", name: "كتالوج المنصة" },
          { value: "activity", name: "سجل النشاط" },
          { value: "permissions", name: "الصلاحيات" },
          { value: "brand", name: "هوية المنصة" },
          { value: "account", name: "حسابي" },
        ]}
      />
      {tab === "centers" && (
        <>
          <section className="panel">
            <h2>طلبات الانضمام</h2>
            {data?.requests.length ? (
              <Table headers={["المركز", "المدير", "البريد", "الحالة", ""]}>
                {data.requests.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td>
                    <td>{r.contact}</td>
                    <td>{r.email}</td>
                    <td>
                      <Badge
                        value={r.state}
                        text={
                          {
                            pending: "قيد المراجعة",
                            approved: "مقبول",
                            rejected: "مرفوض",
                          }[r.state]
                        }
                      />
                    </td>
                    <td>
                      {r.state === "pending" ? (
                        <div className="actions">
                          <Button
                            onClick={() =>
                              setDecision({ id: r.id, approve: true })
                            }
                          >
                            موافقة
                          </Button>
                          <Button
                            kind="outline"
                            onClick={() =>
                              setDecision({ id: r.id, approve: false })
                            }
                          >
                            رفض
                          </Button>
                        </div>
                      ) : (
                        r.reason
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <Empty />
            )}
          </section>
          <section className="panel">
            <h2>المراكز</h2>
            <Table headers={["المركز", "الحالة", ""]}>
              {data?.centers.map((x) => (
                <tr key={x.id}>
                  <td>{x.name}</td>
                  <td>
                    <Badge
                      value={x.active ? "active" : "closed"}
                      text={x.active ? "مفعّل" : "معلّق"}
                    />
                  </td>
                  <td>
                    <div className="actions">
                      {x.active && (
                        <Button
                          kind="outline"
                          onClick={() => openCenterAccounts(x.id)}
                        >
                          الحسابات
                        </Button>
                      )}
                      <Button
                        kind="outline"
                        onClick={() =>
                          void api(
                            "/api/auth/centers/" + x.id + "/active",
                            "PUT",
                            { value: !x.active },
                          )
                            .then(reload)
                            .catch((e) => setError(message(e)))
                        }
                      >
                        {x.active ? "تعليق" : "تفعيل"}
                      </Button>
                      <Button kind="outline" onClick={() => setDeleteCenter(x)}>حذف المركز</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </Table>
          </section>
        </>
      )}
      {tab === "catalog" && catalog && (
        <CatalogEditor catalog={catalog} saved={setCatalog} />
      )}
      {tab === "activity" && <PlatformActivity />}
      {tab === "permissions" && <PlatformPermissions />}
      {deleteCenter && (
        <Dialog title={"حذف " + deleteCenter.name} confirm="حذف المركز"
          close={() => setDeleteCenter(undefined)}
          submit={async (form) => {
            if (val(form, "name").trim() !== deleteCenter.name) throw new Error("اكتب اسم المركز كما يظهر للتأكيد.");
            const query = new URLSearchParams({ confirmName: val(form, "name").trim() });
            await api("/api/auth/centers/" + deleteCenter.id + "?" + query, "DELETE");
            if (selected === deleteCenter.id) setSelected("");
            await Promise.all([reload(), refreshBrand()]);
          }}>
          <p>سيختفي المركز من الدليل وتتوقف حساباته عن الدخول. ستبقى بياناته وسجل نشاطه محفوظين.</p>
          <Field label={"اكتب اسم المركز للتأكيد: " + deleteCenter.name}>
            <input name="name" required autoComplete="off" />
          </Field>
        </Dialog>
      )}
      {tab === "brand" && <section className="card panel"><BrandMark brand={brand} general /><h2>{brand.name}</h2>
        <Button onClick={() => setEditBrand(true)}>تعديل هوية المنصة</Button></section>}
      {editBrand && <Dialog title="تعديل هوية المنصة" close={() => setEditBrand(false)} submit={async form => {
        await api("/api/auth/brand", "PUT", { name: val(form, "name"), logo: await formLogo(form) });
        await refreshBrand();
      }}>
        <Field label="اسم المنصة"><input name="name" defaultValue={brand.name} maxLength={150} required /></Field>
        <Field label="الشعار العام"><input name="logo" type="file" accept="image/png,image/jpeg" /></Field>
        {brand.logo && <label><input type="checkbox" name="removeLogo" /> استعادة الشعار الافتراضي</label>}
      </Dialog>}
      {tab === "configuration" && (
        <>
          <section className="card panel">
            <Field label="اختر مركزًا">
              <Select
                options={options(data?.centers.filter((x) => x.active) ?? [])}
                value={selected}
                onChange={(id) => {
                  setSelected(id);
                  setConfigurationTab("settings");
                }}
                placeholder="اختر المركز"
              />
            </Field>
          </section>
          {current && (
            <CenterConfiguration
              key={current.id}
              center={{ ...current, roles: [], units: [] }}
              user={user}
              reload={reload}
              tab={configurationTab}
              onTab={setConfigurationTab}
            />
          )}
        </>
      )}
      {tab === "account" && <ChangePassword platform />}
      {creation && (
        <Dialog
          title="إضافة مركز"
          confirm="إنشاء المركز"
          close={() => setCreation(undefined)}
          submit={async (form) => {
            const result = await api<{
              center: PlatformData["centers"][number];
              credentials: IssuedCredentials | null;
            }>("/api/auth/centers/" + creation.id, "PUT", {
              name: val(form, "name"),
              timeZone: val(form, "timeZone"),
              director: creation.withDirector
                ? { name: val(form, "director"), email: val(form, "email") }
                : null,
            });
            await reload();
            openCenterAccounts(result.center.id);
            if (result.credentials?.token) setToken(result.credentials.token);
            if (result.credentials?.temporaryPassword)
              setCredentials(result.credentials);
          }}
        >
          <Field label="اسم المركز">
            <input name="name" maxLength={150} required />
          </Field>
          <Field label="المنطقة الزمنية">
            <input name="timeZone" defaultValue="Asia/Amman" dir="ltr" required />
          </Field>
          <label className="check-line">
            <input
              type="checkbox"
              checked={creation.withDirector}
              onChange={(e) =>
                setCreation({ ...creation, withDirector: e.target.checked })
              }
            />
            إنشاء حساب لمدير المركز
          </label>
          {creation.withDirector && (
            <div className="form-grid">
              <Field label="اسم مدير المركز">
                <input name="director" maxLength={150} required />
              </Field>
              <Field label="البريد الإلكتروني للمدير">
                <input name="email" type="email" dir="ltr" required />
              </Field>
            </div>
          )}
        </Dialog>
      )}
      {decision && (
        <Dialog
          title={decision.approve ? "الموافقة على انضمام المركز" : "رفض الطلب"}
          close={() => setDecision(null)}
          submit={async (f) => {
            const r = await api<{
              token?: string;
              credentials?: IssuedCredentials;
            }>("/api/auth/requests/" + decision.id + "/decision", "POST", {
              approve: decision.approve,
              reason: val(f, "reason"),
              temporary: true,
            });
            if (r.token) setToken(r.token);
            if (r.credentials?.temporaryPassword) setCredentials(r.credentials);
            await reload();
          }}
        >
          {decision.approve ? (
            <p>
              يُنشأ المركز وتظهر بيانات الدخول المؤقتة لحساب مدير منصة المركز.
            </p>
          ) : (
            <Field label="سبب الرفض">
              <textarea name="reason" required />
            </Field>
          )}
        </Dialog>
      )}
      {token && <Invite token={token} close={() => setToken("")} />}
      {credentials && (
        <TemporaryCredentials
          info={credentials}
          close={() => setCredentials(undefined)}
        />
      )}
    </main>
  );
}
export function Invite({ token, close }: { token: string; close: () => void }) {
  const link = location.origin + "/#activate/" + token;
  const [copied, setCopied] = useState(false);
  return (
    <Dialog title="رابط تفعيل الموظف" close={close}>
      <p>
        انسخ الرابط وأرسله مباشرة إلى صاحب الحساب. تنتهي صلاحيته بعد ثلاثة أيام.
      </p>
      <input value={link} readOnly dir="ltr" />
      <Button
        onClick={() =>
          void navigator.clipboard.writeText(link).then(() => setCopied(true))
        }
      >
        {copied ? "تم النسخ" : "نسخ الرابط"}
      </Button>
    </Dialog>
  );
}
function Workspace({
  user,
  center,
  hash,
  logout,
  reloadUser,
}: {
  user: Session;
  center: Center;
  hash: string;
  logout: () => Promise<void>;
  reloadUser: () => Promise<void>;
}) {
  const endpoint = base(center);
  const [data, setData] = useState<{
    id: string;
    people: People;
    education: Education;
    work: Work;
    staff: Staff[];
    catalog: Catalog;
  }>();
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  const [search, setSearch] = useState(false);
  const [q, setQ] = useState("");
  const isAdmin = center.roles.includes("admin");
  const isManager = isAdmin || center.roles.includes("manager");
  const isTeacher = center.roles.includes("teacher");
  const canConfigure = center.roles.includes("center-config");
  const operational = isManager || isTeacher;
  const configPage = canConfigure && (hash.startsWith("configuration") || !hash || (!operational && hash !== "password"));
  const refresh = useCallback(async () => {
    const [people, education, work, staff, catalog] = await Promise.all([
      api<People>(endpoint + "/people"),
      api<Education>(endpoint + "/education"),
      api<Work>(endpoint + "/work"),
      api<Staff[]>(endpoint + "/identity/staff"),
      api<Catalog>(endpoint + "/education/catalog"),
    ]);
    setData({ id: center.id, people, education, work, staff, catalog });
    setError("");
  }, [endpoint, center.id]);
  useEffect(() => {
    if (!configPage && operational) void refresh().catch((e) => setError(message(e)));
  }, [refresh, configPage, operational]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(id);
  }, [toast]);
  useEffect(() => {
    setDrawer(false);
    setMenu(false);
    setSearch(false);
  }, [hash]);
  const [raw = "", id = ""] = hash.split("/");
  const route = raw || (!isManager && isTeacher ? "groups" : "home");
  const recitationDetail =
    route === "recitation-course" ||
    (route === "course" &&
      data?.education.courses.some(
        (x) => x.id === id && x.type === "recitation",
      ));
  const nav = sections.map((s) => ({
    ...s,
    items: s.items
      .filter(
        (i) =>
          (i.scope !== "manager" || isManager) &&
          (i.key !== "home" || isManager),
      )
      .map((i) => ({
        ...i,
        name: i.key === "groups" && isTeacher && !isManager ? "شُعَبي" : i.name,
      })),
  }));
  const current =
    nav.flatMap((s) => s.items).find((x) => x.key === route)?.name ??
    (
      {
        group: "لوحة الشعبة",
        student: "ملف الطالب",
        meeting: "كشف الحصة",
        course: recitationDetail ? "تفاصيل دورة التلاوة" : "تفاصيل الدورة",
        "recitation-course": "تفاصيل دورة التلاوة",
        import: "استيراد الطلاب",
        passkey: "مفتاح إثبات الحضور",
        password: "تغيير كلمة المرور",
      } as Record<string, string>
    )[route] ??
    "الرئيسية";
  const ctx: Context | undefined =
    data?.id === center.id
      ? { center, user, ...data, refresh, notify: setToast }
      : undefined;
  let page: React.ReactNode;
  if (ctx) {
    const views: Record<string, () => React.ReactNode> = {
      home: () => (isManager ? <Dashboard c={ctx} /> : <Groups c={ctx} />),
      groups: () => <Groups c={ctx} />,
      group: () => <GroupDetail c={ctx} id={id} />,
      students: () => <Students c={ctx} />,
      student: () => <StudentDetail c={ctx} id={id} />,
      meeting: () => <MeetingDetail c={ctx} id={id} />,
      work: () => (isManager ? <FollowTeachers c={ctx} /> : <Empty />),
      tasks: () => <Tasks c={ctx} />,
      courses: () => <Courses c={ctx} />,
      recitation: () => <Courses c={ctx} recitation />,
      course: () => <CourseDetail c={ctx} id={id} />,
      "recitation-course": () => <CourseDetail c={ctx} id={id} />,
      contests: () => <Contests c={ctx} />,
      reports: () => <Reports c={ctx} />,
      import: () => (isAdmin ? <Imports c={ctx} /> : <Empty />),
      passkey: () => <PasskeyPage c={ctx} />,
      duty: () => <StaffDuty c={ctx} />,
      password: () => <ChangePassword />,
    };
    page = views[route]?.() ?? <Empty title="الصفحة غير متاحة" />;
  }
  if (configPage || (!operational && route === "password")) {
    const tabs = [{ key: "settings", name: "الإعدادات", icon: LayoutDashboard }, { key: "staff", name: "الحسابات", icon: Users }, { key: "structure", name: "الهيكل", icon: FolderTree }];
    const currentTab = ["settings", "structure", "staff", "groups", "duties", "contests", "catalog"].includes(id) ? id : "settings";
    return <main className="standalone local-configuration">
      <header className="page-head"><div><p>مدير منصة المركز</p><h1>{center.name}</h1></div><div className="actions">
        {operational && <a className="btn outline" href={isManager ? "#home" : "#groups"}>العمل اليومي</a>}
        <a className="btn outline" href="/">تغيير المركز</a>
        <a className="btn outline" href="#password">كلمة المرور</a>
        <Button kind="outline" onClick={() => void logout()}>تسجيل الخروج</Button>
      </div></header>
      {error && <ErrorBox>{error}</ErrorBox>}
      {route === "password" ? <ChangePassword /> : <CenterConfiguration center={center} user={user} reload={reloadUser}
        tab={currentTab} onTab={tab => go("configuration/" + tab)} />}
      <nav className="teacher-mobile-nav" aria-label="إدارة المركز">{tabs.map(({key, name, icon: Icon}) =>
        <a key={key} href={"#configuration/" + key} aria-current={configPage && currentTab === key ? "page" : undefined}>
          <span><Icon size={20} /></span>{name}</a>)}</nav>
    </main>;
  }
  return (
    <div className="app-shell">
      {drawer && (
        <button
          className="drawer-overlay"
          aria-label="إغلاق القائمة"
          onClick={() => setDrawer(false)}
        />
      )}
      <aside className={"sidebar " + (drawer ? "shown" : "")}>
        <div className="brand">
          <div className="logo-tile">
            {center.logo ? (
              <img src={center.logo} alt="" />
            ) : (
              <BookOpen size={21} />
            )}
          </div>
          <div>
            <strong>{center.name}</strong>
            <small>إدارة المراكز القرآنية</small>
          </div>
          <button
            className="mobile-only icon-button"
            aria-label="إغلاق القائمة"
            onClick={() => setDrawer(false)}
          >
            <X size={20} />
          </button>
        </div>
        <nav>
          {nav.map((s) => (
            <div key={s.name} className="nav-section">
              <p>{s.name}</p>
              {s.items.map(({ key, name, icon: Icon }) => (
                <a
                  href={"#" + key}
                  key={key}
                  className={
                    route === key ||
                    (key === "groups" &&
                      ["group", "meeting"].includes(route)) ||
                    (key === "students" && route === "student") ||
                    (key === "courses" &&
                      route === "course" &&
                      !recitationDetail) ||
                    (key === "recitation" && recitationDetail)
                      ? "selected"
                      : ""
                  }
                >
                  <Icon size={18} />
                  {name}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-footer">
          {canConfigure && <a href="#configuration/settings"><ShieldCheck size={17} />إعدادات المركز</a>}
          <a href="#passkey">
            <ShieldCheck size={17} />
            مفتاح إثبات الحضور
          </a>
          <button onClick={() => void logout()}>
            <LogOut size={17} />
            تسجيل الخروج
          </button>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="top-crumb">
            <button
              className="icon-button mobile-only"
              aria-label="القائمة"
              onClick={() => setDrawer(true)}
            >
              <Menu size={22} />
            </button>
            <span className="top-center" title={center.name}>
              {center.name}
            </span>
            <ChevronLeft size={14} />
            <strong>{current}</strong>
          </div>
          <div className="top-actions">
            <InboxButton key={center.id} center={center} refresh={refresh} />
            <button
              className="icon-button search-trigger"
              aria-label="البحث في الطلاب والشعب"
              onClick={() => {
                setQ("");
                setSearch(true);
              }}
            >
              <Search size={20} />
            </button>
            <div className="divider" />
            <button
              className="account"
              aria-label={user.name + " · " + (center.roleNames?.join("، ") || roleLabel(center.roles))}
              onClick={() => setMenu(!menu)}
              aria-expanded={menu}
            >
              <span className="avatar">
                <UserRound size={19} />
              </span>
              <span>
                <b>{user.name}</b>
                <small>{center.roleNames?.join("، ") || roleLabel(center.roles)}</small>
              </span>
              <ChevronDown size={15} />
            </button>
            {menu && (
              <div className="account-menu">
                <a href="#password">تغيير كلمة المرور</a>
                <a href="#passkey">
                  <ShieldCheck size={16} />
                  مفتاح إثبات الحضور
                </a>
                {user.platform && (
                  <a href="#platform">
                    <DoorOpen size={16} />
                    إدارة المنصة
                  </a>
                )}
                <button onClick={() => void logout()}>
                  <LogOut size={16} />
                  تسجيل الخروج
                </button>
              </div>
            )}
          </div>
        </header>
        <main className="content" key={center.id + "/" + hash}>
          {error && (
            <ErrorBox>
              {error}{" "}
              <Button
                kind="outline"
                onClick={() =>
                  void refresh().catch((e) => setError(message(e)))
                }
              >
                إعادة المحاولة
              </Button>
            </ErrorBox>
          )}
          {ctx ? (
            page
          ) : !error ? (
            <div className="loading compact">
              <CalendarDays size={25} />
              <p>جارٍ تجهيز بيانات المركز…</p>
            </div>
          ) : null}
        </main>
        {operational && (
          <nav className="teacher-mobile-nav" aria-label="العمل اليومي">
            {nav.flatMap(s => s.items).filter(({ key }) => (isManager ? ["home", "groups", "work", "reports"] : ["groups", "tasks", "duty"]).includes(key))
              .map(({ key, name, icon: Icon }) => {
                const selected = key === route || (key === "groups" && ["group", "meeting"].includes(route));
                return (
                  <a href={"#" + key} key={key} aria-current={selected ? "page" : undefined}>
                    <span><Icon size={20} /></span>
                    {key === "duty" ? "دوامي" : key === "home" ? "الآن" : name}
                  </a>
                );
              })}
          </nav>
        )}
      </div>
      {search && ctx && (
        <Dialog title="البحث في المركز" close={() => setSearch(false)}>
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="اسم طالب أو شعبة"
            aria-label="كلمة البحث"
          />
          {q.trim() && (
            <div className="search-results">
              {[
                ...ctx.people.students
                  .filter((x) => x.name.includes(q) || x.number.includes(q))
                  .slice(0, 8)
                  .map((x) => ({ name: x.name, hash: "student/" + x.id })),
                ...ctx.people.groups
                  .filter((x) => x.name.includes(q))
                  .slice(0, 8)
                  .map((x) => ({ name: x.name, hash: "group/" + x.id })),
              ].map((x) => (
                <a key={x.hash} href={"#" + x.hash}>
                  {x.name}
                  <ChevronLeft size={16} />
                </a>
              ))}
            </div>
          )}
        </Dialog>
      )}
      {toast && <Toast>{toast}</Toast>}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
