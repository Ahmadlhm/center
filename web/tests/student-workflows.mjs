import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, request } from "@playwright/test";

const origin = process.env.CENTER_TEST_ORIGIN ?? "http://localhost:8088";
const auth = "/api/auth";
const center = "/api/centers/e751f402-dbd9-449f-9d01-40b525f06c29";
const peoplePath = center + "/people";
const education = center + "/education";
const [admin, teacher, anonymous] = await Promise.all(
  Array.from({ length: 3 }, () =>
    request.newContext({
      baseURL: origin,
      extraHTTPHeaders: { Origin: origin },
    }),
  ),
);
let browser;
async function call(client, method, path, data, expected = 200) {
  const result = await client.fetch(path, { method, data });
  assert.equal(
    result.status(),
    expected,
    method + " " + path + ": " + (await result.text()),
  );
  return result.status() === 204 ? undefined : result.json();
}
try {
  await call(admin, "POST", auth + "/login", {
    email: "admin@demo.local",
    password: "Demo-Admin-2026!",
  });
  await call(teacher, "POST", auth + "/login", {
    email: "teacher@demo.local",
    password: "Demo-Teacher-2026!",
  });
  const [people, catalog] = await Promise.all([
    call(admin, "GET", peoplePath),
    call(admin, "GET", auth + "/catalog"),
  ]);
  const sequence = peoplePath + "/students/next-number";
  await call(anonymous, "GET", sequence, undefined, 401);
  const next = BigInt((await call(admin, "GET", sequence)).number);
  assert.equal((await call(teacher, "GET", sequence)).number, String(next));
  const first = randomUUID();
  const second = randomUUID();
  const firstPath = peoplePath + "/students/" + first;
  const secondPath = peoplePath + "/students/" + second;
  const noJuz = { estimatedJuz: 0, baselineJuz: [] };
  const marker = "اختبار طالب " + first.slice(0, 8).replace(/[0-9]/g, digit => "klmnopqrst"[Number(digit)]);
  await call(teacher, "PUT", firstPath, { name: marker }, 403);
  await call(
    admin,
    "PUT",
    firstPath,
    { name: marker, birth: "2100-01-01", ...noJuz },
    400,
  );
  const juzStart = catalog.juz.at(-1);
  for (const input of [{}, { estimatedJuz: 2, baselineJuz: [30] },
    { estimatedJuz: 2, baselineJuz: [30, 30] }, { estimatedJuz: 1, baselineJuz: [31] }]) {
    await call(admin, "PUT", firstPath, { name: marker, ...input }, 400);
  }
  const [firstResult, secondResult] = await Promise.all([
    call(admin, "PUT", firstPath, { name: marker, ...noJuz }),
    call(admin, "PUT", secondPath, {
      name: marker + " كامل",
      estimatedJuz: 1,
      baselineJuz: [juzStart.number],
    }),
  ]);
  assert.deepEqual(
    new Set([firstResult.number, secondResult.number]),
    new Set([String(next), String(next + 1n)]),
  );
  assert.equal(
    (
      await call(admin, "PUT", firstPath, {
        name: marker,
        number: "manual",
        ...noJuz,
      })
    ).number,
    firstResult.number,
  );
  assert.equal((await call(admin, "GET", sequence)).number, String(next + 2n));
  const read = (id) => call(admin, "GET", education + "/students/" + id);
  assert.deepEqual((await read(first)).memorized, { juz: 0, pages: 0 });
  assert.deepEqual((await read(second)).baseline, {
    juz: 1,
    pages: catalog.pages.filter(
      (p) => p.surah * 1000 + p.ayah >= juzStart.surah * 1000 + juzStart.ayah,
    ).length,
  });
  const batch = randomUUID();
  const external = String(next + 50n);
  const commit = center + "/import/commit";
  const importBody = {
    batch,
    rows: [
      { name: marker + " استيراد آلي" },
      { name: marker + " استيراد قديم", number: external },
    ],
  };
  assert.equal((await call(admin, "POST", commit, importBody)).count, 2);
  assert.equal((await call(admin, "POST", commit, importBody)).count, 2);
  assert.equal((await call(admin, "GET", sequence)).number, String(next + 52n));
  await call(
    admin,
    "POST",
    commit,
    { batch: randomUUID(), rows: [{ name: marker, number: external }] },
    400,
  );

  const [group, destination] = people.groups.filter(
    (g) => !g.end && g.start <= people.today,
  );
  assert(group && destination);
  const enrollment = firstPath + "/enrollment";
  const move = (group, closeGroup, expected = 200) =>
    call(
      admin,
      "POST",
      enrollment,
      { group, closeGroup, start: people.today },
      expected,
    );
  await move(null, null, 400);
  await move(group.id, null);
  await move(group.id, group.id, 400);
  const mark = {
    student: first,
    status: "present",
    practice: "done",
    note: null,
  };
  for (const [index, readings] of [
    [{ span: { surah: 1, from: 1, to: 7 }, kind: "new", result: "passed" }],
    [{ span: { surah: 1, from: 1, to: 7 }, kind: "new", result: "passed" }],
  ].entries()) {
    const meeting = await call(admin, "POST", education + "/meetings", {
      group: group.id,
      date: people.today,
      from: "09:0" + index,
      to: "11:00",
      kind: "mixed",
      attendanceBy: group.teacher,
      lessonBy: group.teacher,
      practiceBy: group.teacher,
    });
    await call(admin, "PUT", education + "/meetings/" + meeting.id, {
      version: meeting.version,
      marks: [{ ...mark, readings }],
      lesson: "اختبار اكتمال الصفحة",
      finalize: false,
    });
  }
  const complete = await read(first);
  assert.deepEqual(complete.memorized, { juz: 0, pages: 1 });
  assert.deepEqual(
    complete.progress.map((row) => row.added.pages),
    [1, 0],
  );
  const report = await call(
    admin,
    "GET",
    education + "/report?group=" + group.id,
  );
  assert.deepEqual(report.columns.slice(6), [
    "أجزاء أُكملت",
    "صفحات أُكملت",
    "مقاطع مراجعة",
  ]);
  assert.deepEqual(report.rows.find((row) => row[0] === marker).slice(6, 8), [
    "0",
    "1",
  ]);
  await move(destination.id, group.id);
  const after = (await read(first)).enrollments;
  assert(
    after.some((row) => row.group === group.id && row.end === people.today),
  );
  assert(after.some((row) => row.group === destination.id && row.end === null));

  const chrome =
    process.env.CENTER_CHROME ??
    "C:/Program Files/Google/Chrome/Application/chrome.exe";
  browser = await chromium.launch({
    executablePath: existsSync(chrome) ? chrome : undefined,
  });
  const page = await browser.newPage({ baseURL: origin });
  await page.goto("/");
  await page.locator('a[href="/c/e751f402-dbd9-449f-9d01-40b525f06c29"]').click();
  await page.getByRole("button", { name: "مدير المركز", exact: true }).click();
  await page.getByRole("link", { name: "الطلاب", exact: true }).first().click();
  await page.getByRole("button", { name: "إضافة طالب" }).click();
  const number = page.getByRole("dialog").locator('input[name="number"]');
  await page.waitForFunction(
    () => document.querySelector('input[name="number"]')?.value.length > 0,
  );
  assert.equal(await number.inputValue(), String(next + 52n));
  assert.equal(await number.getAttribute("readonly"), "");
  await page.getByRole("button", { name: "إلغاء", exact: true }).click();
  await page.goto("/#student/" + first);
  await page.getByRole("button", { name: "الشهادات", exact: true }).click();
  await page.getByRole("button", { name: "رفع شهادة" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('input[name="title"]').fill(marker);
  await dialog
    .locator('input[type="file"]')
    .evaluate((input) =>
      input.dispatchEvent(new Event("cancel", { bubbles: true })),
    );
  assert.equal(await dialog.isVisible(), true);
  assert.equal(
    await dialog.locator('input[name="title"]').inputValue(),
    marker,
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  const teacherId = (await call(teacher, "GET", auth + "/me")).id;
  const own = people.groups.find(g => g.teacher === teacherId && g.start <= people.today && (!g.end || people.today < g.end));
  const other = people.groups.find(g => g.teacher !== teacherId && g.start <= people.today && (!g.end || people.today < g.end));
  assert(own && other);
  const teacherStudentId = randomUUID();
  const register = peoplePath + "/students/" + teacherStudentId + "/register";
  const registration = { group: own.id, student: { name: marker + " من المعلم", ...noJuz } };
  await call(teacher, "POST", register, { ...registration, group: other.id }, 403);
  await call(teacher, "POST", register, { ...registration, student: { name: marker, birth: "2100-01-01" } }, 400);
  const registered = await call(teacher, "POST", register, registration);
  assert.equal(registered.number, String(next + 52n));
  assert.deepEqual(await call(teacher, "POST", register, registration), registered);
  assert.equal((await call(teacher, "GET", sequence)).number, String(next + 53n));
  await call(teacher, "PUT", peoplePath + "/students/" + teacherStudentId, { name: marker }, 403);
  await call(teacher, "POST", peoplePath + "/students/" + teacherStudentId + "/enrollment", {
    group: other.id, closeGroup: own.id, start: people.today,
  }, 403);
  const teacherProfile = await call(teacher, "GET", education + "/students/" + teacherStudentId);
  assert.equal(teacherProfile.enrollments.length, 1);
  assert.equal(teacherProfile.enrollments[0].group, own.id);

  const teacherContext = await browser.newContext({ baseURL: origin, storageState: await teacher.storageState(),
    viewport: { width: 390, height: 844 } });
  const teacherPage = await teacherContext.newPage();
  await teacherPage.goto("/c/e751f402-dbd9-449f-9d01-40b525f06c29#students");
  await teacherPage.getByRole("button", { name: "إضافة طالب", exact: true }).click();
  const createStudent = teacherPage.getByRole("dialog", { name: "إضافة طالب", exact: true });
  await createStudent.getByRole("combobox", { name: "الشعبة", exact: true }).click();
  assert.equal(await teacherPage.getByRole("option", { name: other.name, exact: true }).count(), 0);
  await teacherPage.getByRole("option", { name: own.name, exact: true }).click();
  await createStudent.getByRole("button", { name: "إلغاء", exact: true }).click();
  await teacherPage.goto("/c/e751f402-dbd9-449f-9d01-40b525f06c29#group/" + own.id);
  await teacherPage.getByRole("button", { name: "إضافة طالب", exact: true }).click();
  assert.match(await createStudent.getByRole("combobox", { name: "الشعبة", exact: true }).innerText(), new RegExp(own.name));
  const uiStudent = marker + " من صفحة الشعبة";
  await createStudent.getByLabel("اسم الطالب", { exact: true }).fill(uiStudent);
  await createStudent.locator('input[name="estimatedJuz"]').fill("1");
  await createStudent.getByRole("button", { name: "حفظ", exact: true }).click();
  await createStudent.getByText("حدّد الأجزاء المحفوظة بحيث يطابق عددها رصيد الحفظ.", { exact: true }).waitFor();
  await createStudent.getByRole("checkbox", { name: juzStart.name, exact: true }).check();
  await createStudent.getByRole("button", { name: "حفظ", exact: true }).click();
  await teacherPage.getByRole("heading", { name: uiStudent, exact: true }).waitFor();
  const added = await call(teacher, "GET", peoplePath);
  const addedStudent = added.students.find(student => student.name === uiStudent);
  assert(added.enrollments.some(row => row.student === addedStudent.id && row.group === own.id));
  assert.deepEqual(addedStudent.baselineJuz, [juzStart.number]);

  const legacy = people.students.find(student => student.estimatedJuz == null && student.baseline.some(span => span.surah === 114));
  if (legacy) {
    const legacyPath = peoplePath + "/students/" + legacy.id;
    const upgraded = await call(admin, "PUT", legacyPath, { ...legacy, ...noJuz });
    assert.deepEqual(upgraded.baseline, legacy.baseline);
    assert.deepEqual(upgraded.legacyBaseline, legacy.baseline);
  }
  await call(teacher, "DELETE", peoplePath + "/students/" + addedStudent.id, undefined, 403);
  await page.goto("/#student/" + first);
  await page.getByRole("button", { name: "حذف الطالب", exact: true }).click();
  const deletion = page.getByRole("dialog", { name: "حذف الطالب", exact: true });
  await deletion.getByRole("button", { name: "حذف الطالب", exact: true }).click();
  await deletion.waitFor({ state: "hidden" });
  const atEnd = await call(admin, "GET", peoplePath);
  assert(!atEnd.students.some(student => student.id === first));
  assert(atEnd.enrollments.filter(row => row.student === first).every(row => row.end <= people.today));
  assert.equal((await read(first)).student.archivedOn, people.today);
  assert.equal((await read(first)).memorized.pages, 1);
  await call(admin, "DELETE", firstPath, undefined, 204);
  await call(admin, "PUT", firstPath, { name: marker, ...noJuz }, 409);
  assert.equal((await call(admin, "GET", sequence)).number, String(next + 54n));
  console.log(
    "PASS: student numbering, required memorization details, legacy credit, enrollment, reports, teacher scope, and student archival.",
  );
} finally {
  await browser?.close();
  await Promise.all([admin.dispose(), teacher.dispose(), anonymous.dispose()]);
}
