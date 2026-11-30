import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, request } from "@playwright/test";

const origin = process.env.CENTER_TEST_ORIGIN ?? "http://localhost:8088";
const options = { baseURL: origin, extraHTTPHeaders: { Origin: origin } };
const [platform, admin, teacher, colleague] = await Promise.all(
  Array.from({ length: 4 }, () => request.newContext(options)),
);
const center = "e751f402-dbd9-449f-9d01-40b525f06c29";
const path = `/api/centers/${center}`;
const people = path + "/people";
const education = path + "/education";
const work = path + "/work";
const suffix = randomUUID().slice(0, 8).replace(/[0-9]/g, digit => "klmnopqrst"[Number(digit)]);
let browser;

async function call(client, method, url, data, expected = 200) {
  const response = await client.fetch(url, { method, data });
  assert.equal(response.status(), expected, `${method} ${url}: ${await response.text()}`);
  if (expected < 400 && expected !== 204) return response.json();
}
const login = (client, email, password, portal = "center") =>
  call(client, "POST", "/api/auth/login", { email, password, portal, center: portal === "center" ? center : null });
const report = (client, query, expected = 200) => call(client, "GET", education + "/report?" + new URLSearchParams(query), undefined, expected);

try {
  await Promise.all([
    login(platform, "platform@demo.local", "Demo-Platform-2026!", "platform"),
    login(admin, "admin@demo.local", "Demo-Admin-2026!"),
    login(teacher, "teacher@demo.local", "Demo-Teacher-2026!"),
    login(colleague, "omar@demo.local", "Demo-Omar-2026!"),
  ]);
  const [{ today, groups }, mine] = await Promise.all([
    call(admin, "GET", people), call(teacher, "GET", "/api/auth/me"),
  ]);
  const other = groups.find(x => x.teacher !== mine.id);
  const root = randomUUID();
  const child = randomUUID();
  await call(platform, "PUT", `${people}/units/${root}`, { name: "قسم اختبار التكليف", kind: "قسم", active: true });
  await call(platform, "PUT", `${people}/units/${child}`, { name: "فرع اختبار التكليف", kind: "فرع", parent: root, active: true });
  const group = randomUUID();
  const groupInput = { name: `شعبة اختبار الأسماء ${suffix}`, unit: child, teacher: mine.id, start: today,
    schedule: [{ day: 0, from: "16:00", to: "18:00" }] };
  await call(platform, "PUT", `${people}/groups/${group}`, groupInput);
  await call(platform, "PUT", `${people}/groups/${randomUUID()}`, { ...groupInput, name: "شعبة لنفس المعلّم" });

  const task = { title: "تكليف تجريبي للقسم", detail: "جهّز نشاطًا للشعبة", due: today, unit: root, requestId: randomUUID() };
  await call(teacher, "POST", work + "/tasks", task, 403);
  await call(admin, "POST", work + "/tasks", { ...task, allTeachers: true }, 400);
  await call(admin, "POST", work + "/tasks", { ...task, unit: randomUUID() }, 400);
  await call(admin, "POST", work + "/tasks", { ...task, group }, 400);
  assert.deepEqual(await call(admin, "POST", work + "/tasks", task), { count: 1 });
  assert.deepEqual(await call(admin, "POST", work + "/tasks", task), { count: 1 });
  await call(admin, "POST", work + "/tasks", { ...task, title: "عنوان آخر" }, 409);
  const unitAssignments = (await call(teacher, "GET", work)).tasks.filter(x => x.requestId === task.requestId);
  assert.equal(unitAssignments.length, 1);
  assert.equal(unitAssignments[0].unit, root);
  assert(!(await call(colleague, "GET", work)).tasks.some(x => x.requestId === task.requestId));
  const single = await call(admin, "POST", work + "/tasks", { ...task, requestId: null, teacher: mine.id, unit: null, group });
  assert.equal(single.teacher, mine.id);

  const record = { name: `محمّد يوسف ${suffix}`, contact: "(٠٧٩) ١٢٣-٤٥٦٧", estimatedJuz: 0, baselineJuz: [] };
  const student = randomUUID();
  const create = `${people}/students/${student}/register`;
  for (const bad of [{ name: "456" }, { name: "محمّد ٩" }, { contact: "أ ب" }, { contact: "+012345678" }]) {
    await call(teacher, "POST", create, { group, student: { ...record, ...bad } }, 400);
  }
  const saved = await call(teacher, "POST", create, { group, student: record });
  assert.equal(saved.contact, "0791234567");
  assert.equal((await call(teacher, "POST", create, { group, student: { ...record, contact: "۰۷۹۱۲۳۴۵۶۷" } })).id, saved.id);
  await call(admin, "PUT", `${people}/students/${student}`, { ...record, name: "أ" }, 400);
  await call(admin, "PUT", `${people}/students/${student}`, { ...record, contact: "123" }, 400);
  const importPath = path + "/import/commit";
  const batch = randomUUID();
  const importName = `طالب صالح ${suffix}`;
  await call(admin, "POST", importPath, { batch, rows: [{ name: importName }, { name: "طالب آخر", contact: "invalid" }] }, 400);
  assert(!(await call(admin, "GET", people)).students.some(x => x.name === importName));
  assert.equal((await call(admin, "POST", importPath, { batch, rows: [{ name: importName, contact: "+962 79 123 4567" }] })).count, 1);

  const counts = (await call(platform, "GET", people + "/configuration")).groupStudentCounts;
  assert.equal(counts[group], 1);
  const rosterPath = `${people}/configuration/groups/${group}/students`;
  await call(admin, "GET", rosterPath, undefined, 403);
  await call(teacher, "GET", rosterPath, undefined, 403);
  assert.deepEqual(await call(platform, "GET", rosterPath), [{ id: saved.id, number: saved.number, name: saved.name }]);
  const groupReport = { kind: "group-roster", group, to: today };
  assert.deepEqual((await report(teacher, groupReport)).rows, [[groupInput.name, mine.name, saved.number, saved.name]]);
  await report(teacher, { ...groupReport, group: other.id }, 403);

  const course = randomUUID();
  const courseName = "دورة كشف الأسماء";
  await call(admin, "PUT", `${education}/courses/${course}`, {
    name: courseName, type: "central", teachers: [mine.id], groups: [group], students: [student], status: "active", criterion: "manual",
  });
  assert.deepEqual((await report(teacher, { kind: "course-roster", course, to: today })).rows, [[courseName, saved.number, saved.name]]);
  await report(colleague, { kind: "course-roster", course, to: today }, 403);
  const demoTajweed = (await call(admin, "GET", education)).courses.find(x => x.type === "recitation");
  const tajweed = await report(teacher, { kind: "recitation-roster", course: demoTajweed.id, to: today });
  assert.equal(tajweed.rows.length, demoTajweed.students.length);
  assert(tajweed.rows.every(row => row[1] && row[2]));

  const contest = randomUUID();
  const category = randomUUID();
  await call(platform, "PUT", `${education}/competitions/${contest}`, {
    name: "مسابقة كشف الأسماء", date: today, multiple: false,
    categories: [{ id: category, name: "فئة الاختبار" }],
  });
  await call(teacher, "PUT", `${education}/competitions/${contest}/entries`, { student, category });
  assert((await report(teacher, { kind: "competitions", competition: contest, to: today })).rows
    .some(row => row[3] === saved.name && row.at(-1) === saved.number));

  for (const [format, signature] of [["pdf", "%PDF"], ["xlsx", "PK"]]) {
    const query = new URLSearchParams({ ...groupReport, format });
    const response = await teacher.get(education + "/report?" + query);
    assert.equal(response.status(), 200);
    assert.equal((await response.body()).subarray(0, signature.length).toString(), signature);
  }

  const chrome = process.env.CENTER_CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined });
  const viewport = { width: 390, height: 844 };
  const platformBrowser = await browser.newContext({ ...options, storageState: await platform.storageState(), viewport });
  const settings = await platformBrowser.newPage();
  settings.setDefaultTimeout(60_000);
  await settings.goto("/admin");
  await settings.getByRole("button", { name: "إعدادات المراكز", exact: true }).click();
  await settings.getByRole("combobox").click();
  await settings.getByRole("option", { name: "مركز نداء الخير القرآني", exact: true }).click();
  await settings.getByRole("button", { name: "الشعب", exact: true }).click();
  const card = settings.locator(".group-card").filter({ hasText: groupInput.name });
  await card.getByText("1 طالبًا", { exact: true }).waitFor();
  await card.getByRole("button", { name: "كشف الطلاب", exact: true }).click();
  await settings.getByRole("dialog").getByText(saved.name, { exact: true }).waitFor();

  const adminBrowser = await browser.newContext({ ...options, storageState: await admin.storageState(), viewport });
  const page = await adminBrowser.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`/c/${center}#tasks`);
  await page.getByRole("button", { name: "إضافة تكليف", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "تكليف جديد", exact: true });
  const broadcastTitle = `تكليف تجريبي للجميع ${suffix}`;
  await dialog.locator('input[name="title"]').fill(broadcastTitle);
  await dialog.locator('textarea[name="detail"]').fill("مراجعة الخطة");
  await dialog.getByRole("combobox").first().click();
  await page.getByRole("option", { name: "جميع المعلّمين", exact: true }).click();
  await dialog.getByRole("button", { name: "حفظ", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  for (const client of [teacher, colleague]) {
    assert((await call(client, "GET", work)).tasks.some(x => x.allTeachers && x.title === broadcastTitle));
  }

  await page.goto(`/c/${center}#student/${saved.id}`);
  await page.getByRole("button", { name: "تعديل البيانات", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "تعديل بيانات الطالب", exact: true });
  await edit.locator('input[name="name"]').fill("456");
  await edit.getByRole("button", { name: "حفظ", exact: true }).click();
  await edit.getByRole("alert").getByText(/أدخل اسم طالب/).waitFor();
  await edit.locator('input[name="name"]').fill(saved.name);
  await edit.locator('input[name="contact"]').fill("هاتف");
  await edit.getByRole("button", { name: "حفظ", exact: true }).click();
  await edit.getByRole("alert").getByText(/أدخل رقم هاتف ولي الأمر/).waitFor();
  await edit.getByRole("button", { name: "إلغاء", exact: true }).click();

  await page.goto(`/c/${center}#reports`);
  await page.getByRole("combobox").first().click();
  await page.getByRole("option", { name: "أسماء طلاب الشعب", exact: true }).click();
  await page.getByRole("button", { name: "عرض التقرير", exact: true }).click();
  await page.getByRole("cell", { name: saved.name, exact: true }).waitFor();
  console.log("PASS: bulk task recipients and retries, student validation, configuration rosters, scoped name reports, exports and phone-width UI.");
} finally {
  await browser?.close();
  await Promise.all([platform.dispose(), admin.dispose(), teacher.dispose(), colleague.dispose()]);
}
