import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, request } from "@playwright/test";

const origin = process.env.CENTER_TEST_ORIGIN ?? "http://localhost:8088";
const chrome = process.env.CENTER_CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const options = { baseURL: origin, extraHTTPHeaders: { Origin: origin } };
const platform = await request.newContext(options);
const staff = await request.newContext(options);
const auth = "/api/auth";
const permissions = auth + "/permissions";
const center = "e751f402-dbd9-449f-9d01-40b525f06c29";
const local = "/api/centers/" + center;
const staffPath = local + "/identity/staff";
const suffix = randomUUID().slice(0, 8);
const roleName = "دور تجريبي " + suffix;
const details = "وصف دور تجريبي لاختبار إسناد الصلاحيات";
let browser;

async function call(client, method, path, data, expected = 200) {
  const response = await client.fetch(path, { method, data });
  assert.equal(response.status(), expected, method + " " + path + " " + await response.text());
  if (expected < 400 && expected !== 204) return response.json();
}

try {
  await call(platform, "POST", auth + "/login", {
    email: "platform@demo.local", password: "Demo-Platform-2026!", portal: "platform",
  });
  assert.equal((await call(platform, "GET", auth + "/me")).name, "admin");
  await call(staff, "GET", permissions, undefined, 401);
  const list = async () => (await call(platform, "GET", permissions)).roles;
  const builtIn = (await list()).find(role => role.id === "teacher");
  assert.equal(builtIn.requiredGrant, "teacher");
  await call(platform, "DELETE", permissions + "/teacher?version=" + builtIn.version, undefined, 403);
  await call(platform, "PUT", permissions + "/teacher", { ...builtIn, grants: ["admin"] }, 400);
  await call(platform, "DELETE", permissions + "/super-admin?version=1", undefined, 403);

  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined });
  const context = await browser.newContext({ ...options, storageState: await platform.storageState(), viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto("/admin");
  await page.getByRole("button", { name: "الصلاحيات", exact: true }).click();
  await page.getByRole("button", { name: "إضافة صلاحية", exact: true }).click();
  const create = page.getByRole("dialog", { name: "إضافة صلاحية", exact: true });
  await create.getByLabel("اسم الدور").fill(roleName);
  await create.getByLabel("وصف الدور").fill(details);
  await create.getByRole("checkbox", { name: /^معلّم/ }).check();
  await create.getByRole("button", { name: "حفظ", exact: true }).click();
  await create.waitFor({ state: "hidden" });
  const roleRow = page.getByRole("row").filter({ hasText: roleName });
  await roleRow.getByRole("button", { name: "التفاصيل", exact: true }).click();
  const detailsDialog = page.getByRole("dialog", { name: roleName, exact: true });
  await detailsDialog.getByText(details, { exact: true }).waitFor();
  await detailsDialog.getByRole("button", { name: "إغلاق", exact: true }).click();
  const created = (await list()).find(role => role.name === roleName);
  assert.deepEqual(created.grants, ["teacher"]);

  const staffName = "موظف اختبار " + suffix;
  const staffEmail = "permissions-" + suffix + "@example.test";
  const credentials = await call(platform, "POST", staffPath + "/invite", {
    name: staffName, email: staffEmail, roles: [created.id], units: [],
  });
  await call(staff, "POST", auth + "/login", {
    email: staffEmail, password: credentials.temporaryPassword, portal: "center", center,
  });
  await call(staff, "POST", auth + "/password/change", {
    currentPassword: credentials.temporaryPassword, password: "abcdefgh",
  }, 204);
  const employee = await call(staff, "GET", auth + "/me");
  assert.deepEqual(employee.centers[0].roles, ["teacher"]);
  assert.deepEqual(employee.centers[0].roleNames, [roleName]);
  const report = local + "/education/report?kind=work";
  await call(staff, "GET", report, undefined, 403);
  await call(staff, "GET", permissions, undefined, 403);
  await call(platform, "DELETE", permissions + "/" + created.id + "?version=" + created.version, undefined, 409);

  await roleRow.getByRole("button", { name: "تعديل", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "تعديل صلاحية " + roleName, exact: true });
  await edit.getByRole("checkbox", { name: /^مدير المتابعة/ }).check();
  await edit.getByRole("checkbox", { name: /^مدير منصة المركز/ }).check();
  await edit.getByRole("button", { name: "حفظ", exact: true }).click();
  await edit.waitFor({ state: "hidden" });
  await call(staff, "GET", report);
  await call(staff, "GET", local + "/people/configuration");
  const assignable = await call(staff, "GET", local + "/identity/roles/configuration");
  assert(!assignable.some(role => role.id === created.id));
  await call(staff, "POST", staffPath + "/invite", {
    name: "موظف آخر", email: "blocked-" + staffEmail, roles: [created.id], units: [],
  }, 403);
  await call(staff, "PUT", permissions + "/" + created.id, { ...created, grants: ["admin"] }, 403);
  await call(platform, "PUT", permissions + "/" + created.id, created, 409);
  const configured = (await call(platform, "GET", staffPath + "/configuration")).find(user => user.id === employee.id);
  assert.deepEqual(configured.assignedRoles, [created.id]);
  assert(configured.roles.includes("center-config"));
  await call(platform, "PUT", staffPath + "/" + employee.id, { roles: ["teacher"], active: true, units: [] });
  await call(staff, "GET", report, undefined, 403);
  await call(staff, "GET", local + "/people/configuration", undefined, 403);

  await roleRow.getByRole("button", { name: "حذف", exact: true }).click();
  const remove = page.getByRole("dialog", { name: "حذف صلاحية " + roleName, exact: true });
  await remove.getByRole("button", { name: "حذف الصلاحية", exact: true }).click();
  await remove.waitFor({ state: "hidden" });
  assert(!(await list()).some(role => role.id === created.id));
  const activity = (await call(platform, "GET", auth + "/activity?source=identity")).items;
  for (const action of ["permission.create", "permission.update", "permission.delete"]) {
    assert(activity.some(item => item.action === action && item.actor === "admin" && item.target === created.id));
  }
  console.log("PASS: platform role lifecycle, protected defaults, assigned role names, live authorization, delegation limits, and admin audit display.");
} finally {
  await browser?.close();
  await Promise.all([platform.dispose(), staff.dispose()]);
}
