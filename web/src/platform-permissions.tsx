import { useEffect, useState } from "react";
import { api, fmt, message, uid, type RoleOption } from "./model";
import { Add, Badge, Button, CardHead, Dialog, Empty, ErrorBox, Field, Table, val } from "./ui";

type Role = RoleOption & {
  version: number;
  protected: boolean;
  requiredGrant: string | null;
  assigned: number;
  pending: number;
};
type Grant = Pick<RoleOption, "id" | "name" | "description">;
type PermissionData = { roles: Role[]; grants: Grant[] };
const path = "/api/auth/permissions";

export function PlatformPermissions() {
  const [data, setData] = useState<PermissionData>();
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ id: string; role?: Role }>();
  const [details, setDetails] = useState<Role>();
  const [removing, setRemoving] = useState<Role>();
  async function load() {
    setData(await api<PermissionData>(path));
    setError("");
  }
  useEffect(() => {
    void load().catch((error) => setError(message(error)));
  }, []);
  return (
    <section className="card">
      <CardHead title="الصلاحيات" desc="أدوار الحسابات ونطاق الوصول الذي يمنحه كل دور.">
        <Add onClick={() => setEditing({ id: uid() })}>إضافة صلاحية</Add>
      </CardHead>
      {error && <ErrorBox>{error}</ErrorBox>}
      {data ? (
        <Table headers={["الدور", "نطاق الصلاحيات", "الحسابات المسندة", ""]}>
          {data.roles.map((role) => (
            <tr key={role.id}>
              <td>{role.name}</td>
              <td>{role.protected ? "إدارة المنصة" : role.grants.map(id => data.grants.find(grant => grant.id === id)?.name).join("، ")}</td>
              <td>{fmt(role.assigned)}</td>
              <td>
                <div className="actions">
                  <Button kind="outline" onClick={() => setDetails(role)}>التفاصيل</Button>
                  {!role.protected && <Button kind="outline" onClick={() => setEditing({ id: role.id, role })}>تعديل</Button>}
                  {!role.protected && !role.requiredGrant && (
                    <Button kind="outline danger" onClick={() => setRemoving(role)}>حذف</Button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </Table>
      ) : !error && <Empty title="جارٍ تحميل الصلاحيات…" />}
      {data && editing && (
        <Dialog title={editing.role ? "تعديل صلاحية " + editing.role.name : "إضافة صلاحية"}
          close={() => setEditing(undefined)}
          submit={async (form) => {
            await api(path + "/" + editing.id, "PUT", {
              name: val(form, "name"),
              description: val(form, "description"),
              version: editing.role?.version ?? 0,
              grants: data.grants.filter(grant => grant.id === editing.role?.requiredGrant || form.has(grant.id)).map(grant => grant.id),
            });
            await load();
          }}>
          <Field label="اسم الدور"><input name="name" maxLength={80} defaultValue={editing.role?.name} required /></Field>
          <Field label="وصف الدور"><textarea name="description" rows={3} maxLength={600} defaultValue={editing.role?.description} required /></Field>
          <fieldset className="field">
            <legend>نطاق الصلاحيات</legend>
            {data.grants.map(grant => (
              <label className="check-line" key={grant.id}>
                <input type="checkbox" name={grant.id} defaultChecked={editing.role?.grants.includes(grant.id)}
                  disabled={grant.id === editing.role?.requiredGrant} />
                <span>{grant.name}<small className="subline">{grant.description}</small></span>
              </label>
            ))}
          </fieldset>
          {!!editing.role?.assigned && <p>سيُطبّق التعديل على {fmt(editing.role.assigned)} حساب مسند إليه هذا الدور.</p>}
        </Dialog>
      )}
      {details && (
        <Dialog title={details.name} close={() => setDetails(undefined)}>
          <p>{details.description}</p>
          {details.protected && <Badge value="closed" text="دور محمي" />}
          <p>الحسابات المسندة {fmt(details.assigned)} · الدعوات المعلّقة {fmt(details.pending)}</p>
          <ul>
            {data?.grants.filter(grant => details.grants.includes(grant.id)).map(grant => (
              <li key={grant.id}><strong>{grant.name}</strong> {grant.description}</li>
            ))}
          </ul>
        </Dialog>
      )}
      {removing && (
        <Dialog title={"حذف صلاحية " + removing.name} confirm="حذف الصلاحية" confirmKind="outline danger"
          close={() => setRemoving(undefined)}
          submit={async () => {
            await api(path + "/" + removing.id + "?version=" + removing.version, "DELETE");
            await load();
          }}>
          <p>{removing.assigned || removing.pending
            ? "أزل إسناد الدور من الحسابات والدعوات قبل حذفه."
            : "سيُحذف هذا الدور من خيارات إسناد الصلاحيات."}</p>
        </Dialog>
      )}
    </section>
  );
}
