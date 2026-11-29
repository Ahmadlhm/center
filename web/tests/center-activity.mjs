import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, request } from "@playwright/test";

const origin = process.env.CENTER_TEST_ORIGIN ?? "http://localhost:8088";
const auth = "/api/auth";
const options = { baseURL: origin, extraHTTPHeaders: { Origin: origin } };
const platform = await request.newContext(options);
const manager = await request.newContext(options);
const chrome = process.env.CENTER_CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const suffix = randomUUID().slice(0, 8);
const name = "مركز تدقيق " + suffix;
let browser;

async function call(client, method, path, data, status = 200) {
  const response = await client.fetch(path, { method, data });
  assert.equal(response.status(), status, method + " " + path + " " + await response.text());
  return status < 400 && status !== 204 ? response.json() : undefined;
}

try {
  await call(platform, "POST", auth + "/login", {
    email: "platform@demo.local", password: "Demo-Platform-2026!", portal: "platform",
  });
  const request = await call(manager, "POST", auth + "/requests", {
    name, contact: "مدير منصة المركز", email: suffix + "@example.test",
  });
  const approval = await call(platform, "POST", auth + "/requests/" + request.id + "/decision", {
    approve: true, temporary: true,
  });
  const center = approval.request.center;
  const local = "/api/centers/" + center;
  const credentials = approval.credentials;
  await call(manager, "POST", auth + "/login", {
    email: credentials.email, password: credentials.temporaryPassword, portal: "center", center,
  });
  const me = await call(manager, "GET", auth + "/me");
  assert.deepEqual(me.centers[0].roles, ["center-config"]);
  await call(manager, "POST", auth + "/password/change", {
    currentPassword: credentials.temporaryPassword, password: "abcdefgh",
  }, 204);
  await call(manager, "GET", local + "/people/configuration");
  await call(manager, "GET", auth + "/activity", undefined, 403);
  await call(manager, "DELETE", auth + "/centers/" + center + "?" + new URLSearchParams({ confirmName: name }), undefined, 403);

  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined });
  const centerContext = await browser.newContext({ ...options, storageState: await manager.storageState(), viewport: { width: 390, height: 844 } });
  const workspace = await centerContext.newPage();
  await workspace.goto("/c/" + center);
  await workspace.getByRole("button", { name: "الهيكل والفترات", exact: true }).waitFor();
  assert.equal(await workspace.getByRole("button", { name: "التعليم والتلاوة", exact: true }).count(), 0);
  await workspace.getByRole("button", { name: "كتالوج المركز", exact: true }).click();
  await workspace.getByRole("heading", { name: "مستويات التلاوة", exact: true }).waitFor();
  await workspace.getByRole("button", { name: "أنواع اللقاءات", exact: true }).click();
  await workspace.getByRole("heading", { name: "لقاءات دورات التلاوة", exact: true }).waitFor();
  assert.equal(await workspace.getByRole("button", { name: "مستويات المسابقة", exact: true }).count(), 0);
  const catalogPath = local + "/education/catalog";
  const before = await call(manager, "GET", catalogPath);
  const groupTypes = workspace.locator("section.card").filter({ has: workspace.getByText("لقاءات الشعب", { exact: true }) });
  await groupTypes.getByRole("row").nth(1).getByRole("button", { name: "حذف", exact: true }).click();
  const typeName = "درس " + suffix;
  await groupTypes.getByLabel("اسم نوع اللقاء").first().fill(typeName);
  await workspace.getByRole("button", { name: "حفظ الكتالوج", exact: true }).click();
  await workspace.getByRole("button", { name: "تراجع عن التعديلات", exact: true }).waitFor({ state: "hidden" });
  const after = await call(manager, "GET", catalogPath);
  assert.equal(after.groupTypes[0].active, false);
  assert.equal(after.groupTypes[1].name, typeName);
  assert.equal((await call(platform, "GET", auth + "/catalog")).groupTypes[0].name, before.groupTypes[0].name);
  await workspace.getByRole("button", { name: "المسابقات", exact: true }).click();
  await workspace.getByRole("heading", { name: "المسابقات", exact: true }).waitFor();
  assert.equal(await workspace.getByRole("heading", { name: "إعدادات فئات المسابقة", exact: true }).count(), 0);
  await workspace.getByRole("button", { name: "إضافة مسابقة", exact: true }).click();
  const createContest = workspace.getByRole("dialog", { name: "إضافة مسابقة", exact: true });
  const contestName = "مسابقة " + suffix;
  const categoryNames = ["الحافظ الصغير", "المستوى المتقدم"];
  const categories = createContest.getByLabel("الاسم", { exact: true });
  assert.equal(await categories.count(), 1);
  assert.equal(await categories.first().inputValue(), "");
  await createContest.getByLabel("اسم المسابقة", { exact: true }).fill(contestName);
  await categories.first().fill(categoryNames[0]);
  await createContest.getByRole("button", { name: "إضافة فئة", exact: true }).click();
  await categories.nth(1).fill(categoryNames[1]);
  await createContest.getByRole("button", { name: "حفظ", exact: true }).click();
  await createContest.waitFor({ state: "hidden" });
  await workspace.getByRole("heading", { name: contestName, exact: true }).waitFor();
  await workspace.getByRole("button", { name: "تعديل المسابقة", exact: true }).click();
  const editContest = workspace.getByRole("dialog", { name: "تعديل المسابقة", exact: true });
  assert.deepEqual(await editContest.getByLabel("الاسم", { exact: true }).evaluateAll(inputs => inputs.map(input => input.value)), categoryNames);
  categoryNames[1] = "المستوى الثاني";
  await editContest.getByLabel("الاسم", { exact: true }).nth(1).fill(categoryNames[1]);
  await editContest.getByRole("button", { name: "حفظ", exact: true }).click();
  await editContest.waitFor({ state: "hidden" });
  const contests = (await call(manager, "GET", local + "/education/configuration")).competitions;
  assert.deepEqual(contests.find(x => x.name === contestName).categories.map(x => x.name), categoryNames);

  const platformContext = await browser.newContext({ ...options, storageState: await platform.storageState() });
  const admin = await platformContext.newPage();
  await admin.goto("/admin");
  await admin.getByRole("button", { name: "كتالوج المنصة", exact: true }).click();
  await admin.getByRole("heading", { name: "كتالوج المنصة", exact: true }).waitFor();
  assert.equal(await admin.getByRole("button", { name: "قوالب المسابقة الافتراضية", exact: true }).count(), 0);
  await admin.getByRole("button", { name: "سجل النشاط", exact: true }).click();
  await admin.getByText("center.catalog.update", { exact: true }).first().waitFor();
  const auditPath = auth + "/activity?center=" + center;
  const history = await call(platform, "GET", auditPath);
  assert(history.items.some((item) => item.action === "center.catalog.update" && item.by === me.id));
  assert(history.items.some((item) => item.action === "request.approved"));

  await call(platform, "DELETE", auth + "/centers/" + center + "?confirmName=incorrect", undefined, 400);
  await admin.getByRole("button", { name: "الطلبات والمراكز", exact: true }).click();
  const centerRow = admin.getByRole("row").filter({ hasText: name }).filter({ has: admin.getByRole("button", { name: "حذف المركز", exact: true }) });
  await centerRow.getByRole("button", { name: "حذف المركز", exact: true }).click();
  const dialog = admin.getByRole("dialog");
  await dialog.getByLabel(/اكتب اسم المركز للتأكيد/).fill(name);
  await dialog.getByRole("button", { name: "حذف المركز", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert(!(await call(platform, "GET", auth + "/requests")).centers.some((item) => item.id === center));
  assert(!(await call(manager, "GET", auth + "/directory")).centers.some((item) => item.id === center));
  await call(manager, "GET", auth + "/me", undefined, 401);
  await call(platform, "PUT", auth + "/centers/" + center + "/active", { value: true }, 404);
  assert((await call(platform, "GET", auditPath)).items.some((item) => item.action === "center.delete"));
  const apiLog = await call(platform, "GET", auditPath + "&kind=api");
  assert(apiLog.items.some((item) => item.action === "DELETE" && item.status === 204 && item.by));
  assert(apiLog.items.every((item) => !item.target.includes("?") && !item.target.includes(credentials.temporaryPassword)));
  console.log("PASS: onboarding role, audit isolation, meeting type changes, centralized competition settings, activity, and safe center deletion.");
} finally {
  await browser?.close();
  await Promise.all([platform.dispose(), manager.dispose()]);
}
