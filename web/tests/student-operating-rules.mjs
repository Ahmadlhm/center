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
const peoplePath = `/api/centers/${center}/people`;
const education = `/api/centers/${center}/education`;
let browser;

async function call(client, method, path, data, expected = 200) {
  const response = await client.fetch(path, { method, data });
  assert.equal(response.status(), expected, `${method} ${path}: ${await response.text()}`);
  if (expected < 400 && expected !== 204) return response.json();
}
const login = (client, email, password, portal = "center") =>
  call(client, "POST", "/api/auth/login", { email, password, portal, center: portal === "center" ? center : null });

try {
  await Promise.all([
    login(platform, "platform@demo.local", "Demo-Platform-2026!", "platform"),
    login(admin, "admin@demo.local", "Demo-Admin-2026!"),
    login(teacher, "teacher@demo.local", "Demo-Teacher-2026!"),
    login(colleague, "omar@demo.local", "Demo-Omar-2026!"),
  ]);
  const { today, rule, groups } = await call(admin, "GET", peoplePath);
  const mine = (await call(teacher, "GET", "/api/auth/me")).id;
  const group = groups.find(x => x.teacher === mine);
  const anotherGroup = groups.find(x => x.teacher !== mine);
  const rulesPath = peoplePath + "/rules";
  const input = { ...rule, effective: today, groupLimit: 2, monthlyAbsenceLimit: 0, monthlyUnpreparedLimit: 1 };
  await call(teacher, "POST", rulesPath, input, 403);
  await call(platform, "POST", rulesPath, { ...input, monthlyAbsenceLimit: -1 }, 400);
  await call(platform, "POST", rulesPath, { ...input, monthlyUnpreparedLimit: 32 }, 400);
  const savedRule = await call(platform, "POST", rulesPath, input);
  await call(platform, "PUT", rulesPath + "/" + savedRule.version, { ...input, monthlyUnpreparedLimit: 0 });
  const currentRule = (await call(admin, "GET", peoplePath)).rule;
  assert.equal(currentRule.monthlyAbsenceLimit, 0);
  assert.equal(currentRule.monthlyUnpreparedLimit, 0);

  const minimum = `${peoplePath}/groups/${group.id}/recitation-minimum`;
  await call(colleague, "PUT", minimum, { pages: 2 }, 403);
  await call(admin, "PUT", minimum, { pages: 2 }, 403);
  await call(teacher, "PUT", minimum, {}, 400);
  await call(teacher, "PUT", minimum, { pages: -1 }, 400);
  await call(teacher, "PUT", minimum, { pages: 605 }, 400);
  assert.equal((await call(colleague, "GET", peoplePath)).groupRecitationMinimums[group.id], undefined);

  const chrome = process.env.CENTER_CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined });
  const platformBrowser = await browser.newContext({ ...options, storageState: await platform.storageState() });
  const platformPage = await platformBrowser.newPage();
  await platformPage.goto("/admin");
  await platformPage.getByRole("button", { name: "إعدادات المراكز", exact: true }).click();
  await platformPage.getByRole("combobox").click();
  await platformPage.getByRole("option", { name: "مركز نداء الخير القرآني", exact: true }).click();
  await platformPage.getByRole("button", { name: "قواعد التشغيل", exact: true }).click();
  await platformPage.getByRole("button", { name: "ضبط القواعد", exact: true }).click();
  const ruleDialog = platformPage.getByRole("dialog", { name: "ضبط قواعد التشغيل", exact: true });
  await ruleDialog.locator('input[name="monthlyAbsenceLimit"]').fill("0");
  await ruleDialog.locator('input[name="monthlyUnpreparedLimit"]').fill("0");
  await ruleDialog.getByRole("button", { name: "حفظ", exact: true }).click();
  await ruleDialog.waitFor({ state: "hidden" });
  assert.equal((await call(admin, "GET", peoplePath)).rule.monthlyUnpreparedLimit, 0);

  const mobile = { width: 390, height: 844 };
  const teacherBrowser = await browser.newContext({ ...options, storageState: await teacher.storageState(), viewport: mobile });
  const teacherPage = await teacherBrowser.newPage();
  await teacherPage.goto(`/c/${center}#group/${group.id}`);
  await teacherPage.getByRole("button", { name: "ضبط الحد الأدنى", exact: true }).click();
  const dialog = teacherPage.getByRole("dialog", { name: "ضبط الحد الأدنى للتسميع", exact: true });
  await dialog.getByRole("spinbutton").fill("2");
  await dialog.getByRole("button", { name: "حفظ", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await call(teacher, "GET", peoplePath)).groupRecitationMinimums[group.id], 2);

  const create = async (label, groups) => {
    const id = randomUUID();
    const student = await call(admin, "PUT", `${peoplePath}/students/${id}`, {
      name: `اختبار ${label} ${id.slice(0, 5)}`, estimatedJuz: 0, baselineJuz: [],
    });
    for (const group of groups) {
      await call(admin, "POST", `${peoplePath}/students/${id}/enrollment`, { group, start: today });
    }
    return student;
  };
  const absent = await create("غائب", [group.id, anotherGroup.id]);
  const excused = await create("معذور", [group.id]);
  const skipped = await create("لم يسمّع", [group.id]);
  const short = await create("تسميع قصير", [group.id]);
  const reached = await create("تسميع كافٍ", [group.id]);
  const mark = (student, status, practice = null, readings = [], note = null) =>
    ({ student: student.id, status, practice, readings, note });
  const firstPage = { span: { surah: 1, from: 1, to: 7 }, kind: "review", result: "passed" };
  const secondPage = { span: { surah: 2, from: 1, to: 5 }, kind: "new", result: "passed" };
  const statuses = new Map([
    [absent.id, mark(absent, "absent")],
    [excused.id, mark(excused, "excused")],
    [skipped.id, mark(skipped, "present", "skip", [], "غير مستعد")],
    [short.id, mark(short, "present", "done", [firstPage, { ...firstPage, kind: "new" }, { ...secondPage, result: "repeat" }])],
    [reached.id, mark(reached, "present", "done", [firstPage, secondPage])],
  ]);
  const session = (selected, date = today, kind = "mixed") => call(admin, "POST", education + "/meetings", {
    group: selected.id, date, from: "18:00", to: "19:00", kind,
    attendanceBy: selected.teacher, lessonBy: selected.teacher, practiceBy: selected.teacher,
  });
  const finish = (meeting, changes, lesson = "درس الاختبار") => call(admin, "PUT", `${education}/meetings/${meeting.id}`, {
    version: meeting.version, lesson, finalize: true,
    marks: meeting.marks.map(row => changes.get(row.student) ?? { ...row, status: "present", practice: "optional" }),
  });
  const profile = (student, client = admin) => call(client, "GET", `${education}/students/${student.id}`);
  const totals = async (student, client) => {
    const result = (await profile(student, client)).monthly;
    return [result.absenceDays, result.unpreparedDays];
  };

  const draft = await session(group);
  assert.equal((await call(teacher, "GET", `${education}/meetings/${draft.id}`)).minimumRecitationPages, 2);
  const first = await finish(draft, statuses);
  const second = await finish(await session(group), statuses);
  assert.equal(first.minimumRecitationPages, 2);
  assert.deepEqual(await totals(absent), [1, 0]);
  assert.deepEqual(await totals(excused), [0, 0]);
  assert.deepEqual(await totals(skipped), [0, 1]);
  assert.deepEqual(await totals(short), [0, 1]);
  assert.deepEqual(await totals(reached), [0, 0]);

  const unsettled = await session(group);
  await call(admin, "PUT", `${education}/meetings/${unsettled.id}`, {
    version: unsettled.version, lesson: "", finalize: false, marks: [mark(short, "absent")],
  });
  assert.deepEqual(await totals(short), [0, 1]);

  await call(teacher, "PUT", minimum, { pages: 1 });
  assert.equal((await call(teacher, "GET", `${education}/meetings/${first.id}`)).minimumRecitationPages, 2);
  assert((await profile(short)).progress.find(x => x.id === first.id).belowRecitationMinimum);
  const next = await finish(await session(group), statuses);
  assert.equal(next.minimumRecitationPages, 1);
  assert.equal((await profile(short)).progress.find(x => x.id === next.id).belowRecitationMinimum, false);

  const studentPage = await teacherBrowser.newPage();
  await studentPage.goto(`/c/${center}#student/${short.id}`);
  await studentPage.getByText("تجاوز الحد", { exact: true }).waitFor();
  await studentPage.getByText("تسميع دون الحد الأدنى", { exact: true }).first().waitFor();

  await finish(await session(anotherGroup), new Map([[absent.id, mark(absent, "absent")]]));
  for (const meeting of [first, second, next]) {
    await call(admin, "PUT", `${education}/meetings/${meeting.id}/schedule`, { version: meeting.version, cancel: true, reason: "اختبار الإلغاء" });
  }
  assert.deepEqual(await totals(absent), [1, 0]);
  assert.deepEqual(await totals(absent, teacher), [0, 0]);
  assert.deepEqual(await totals(short), [0, 0]);

  const verified = (await profile(short)).monthly;
  assert.equal(verified.month, today.slice(0, 7) + "-01");
  assert.equal(verified.monthlyAbsenceLimit, 0);
  assert.equal(verified.monthlyUnpreparedLimit, 0);
  console.log("PASS: monthly student limits, scoped teacher configuration, recitation page coverage, snapshots, finalized day counts, and mobile student feedback.");
} finally {
  await browser?.close();
  await Promise.all([platform.dispose(), admin.dispose(), teacher.dispose(), colleague.dispose()]);
}
