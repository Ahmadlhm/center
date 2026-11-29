import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, request } from "@playwright/test";

const origin = process.env.CENTER_TEST_ORIGIN ?? "http://localhost:8088";
const options = { baseURL: origin, extraHTTPHeaders: { Origin: origin } };
const platform = await request.newContext(options);
const director = await request.newContext(options);
const teacher = await request.newContext(options);
const chrome = process.env.CENTER_CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const center = randomUUID();
const name = "مركز جدول الدوام " + center.slice(0, 8);
const auth = "/api/auth";
const path = "/api/centers/" + center;
let browser;

async function call(client, method, url, data, expected = 200) {
  const response = await client.fetch(url, { method, data });
  assert.equal(response.status(), expected, method + " " + url + " " + await response.text());
  if (expected < 400 && expected !== 204) return response.json();
}
async function firstLogin(client, credentials) {
  await call(client, "POST", auth + "/login", {
    email: credentials.email, password: credentials.temporaryPassword, portal: "center", center,
  });
  await call(client, "POST", auth + "/password/change", {
    currentPassword: credentials.temporaryPassword, password: "abcdefgh",
  }, 204);
  return call(client, "GET", auth + "/me");
}
const addDays = (date, days) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
const times = ({ from, to }) => [from.slice(0, 5), to.slice(0, 5)];

try {
  await call(platform, "POST", auth + "/login", {
    email: "platform@demo.local", password: "Demo-Platform-2026!", portal: "platform",
  });
  const created = await call(platform, "PUT", auth + "/centers/" + center, {
    name, timeZone: "Asia/Amman", director: { name: "مدير الاختبار", email: center + "@example.test" },
  });
  await firstLogin(director, created.credentials);
  const teacherName = "معلّم الجدول";
  const teacherAccount = await call(platform, "POST", path + "/identity/staff/invite", {
    name: teacherName, email: "teacher-" + center + "@example.test", roles: ["teacher"], units: [],
  });
  const teacherId = (await firstLogin(teacher, teacherAccount)).id;

  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined });
  const viewport = { width: 390, height: 844 };
  const context = await browser.newContext({ ...options, storageState: await platform.storageState(), viewport });
  const page = await context.newPage();
  await page.goto("/admin");
  await page.getByRole("button", { name: "إعدادات المراكز", exact: true }).click();
  await page.getByRole("combobox").click();
  await page.getByRole("option", { name, exact: true }).click();
  await page.getByRole("button", { name: "الشعب", exact: true }).click();
  await page.getByRole("button", { name: "إضافة شعبة", exact: true }).click();
  const form = page.getByRole("dialog", { name: "إضافة شعبة", exact: true });
  await form.getByLabel("اسم الشعبة").fill("شعبة بموعدين");
  await form.getByRole("combobox").filter({ hasText: "اختر معلّمًا" }).click();
  await page.getByRole("option", { name: teacherName, exact: true }).click();
  for (const [day, from, to] of [["السبت", "15:00", "19:00"], ["الأحد", "16:00", "18:00"]]) {
    await form.getByRole("checkbox", { name: day, exact: true }).check();
    const fields = form.getByRole("group", { name: day, exact: true });
    await fields.getByLabel("وقت البداية").fill(from);
    await fields.getByLabel("وقت النهاية").fill(to);
  }
  assert(await form.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth + 1));
  await form.getByRole("button", { name: "حفظ", exact: true }).click();
  await form.waitFor({ state: "hidden" });
  const data = await call(platform, "GET", path + "/people/configuration");
  const group = data.groups[0];
  assert.deepEqual(group.schedule.map(slot => [slot.day, ...times(slot)]), [[0, "16:00", "18:00"], [6, "15:00", "19:00"]]);
  await page.getByRole("button", { name: "تعديل الشعبة", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "تعديل الشعبة", exact: true });
  assert.equal(await edit.getByRole("group", { name: "السبت", exact: true }).getByLabel("وقت النهاية").inputValue(), "19:00");
  assert.equal(await edit.getByRole("group", { name: "الأحد", exact: true }).getByLabel("وقت البداية").inputValue(), "16:00");
  await edit.getByRole("button", { name: "إلغاء", exact: true }).click();

  const saturday = addDays(data.today, (6 - new Date(data.today).getUTCDay() + 7) % 7 + 7);
  const sunday = addDays(saturday, 1);
  const meetingPath = path + "/education/groups/" + group.id + "/meeting";
  const duties = async date => (await call(teacher, "GET", path + "/work/duties?date=" + date)).classes.find(item => item.group === group.id);
  assert.equal((await duties(saturday)).meeting, null);
  assert.deepEqual(times(await duties(saturday)), ["15:00", "19:00"]);
  assert.deepEqual(times(await duties(sunday)), ["16:00", "18:00"]);
  const saturdayMeeting = await call(teacher, "POST", meetingPath, { date: saturday });
  const sundayMeeting = await call(teacher, "POST", meetingPath, { date: sunday });
  assert.deepEqual(times(saturdayMeeting), ["15:00", "19:00"]);
  assert.deepEqual(times(sundayMeeting), ["16:00", "18:00"]);
  assert.equal((await duties(sunday)).meeting, sundayMeeting.id);
  await call(teacher, "POST", meetingPath, { date: addDays(sunday, 1) }, 400);

  const groupPath = path + "/people/groups/" + group.id;
  for (const schedule of [[], [group.schedule[0], group.schedule[0]], [{ day: 0, from: "18:00", to: "16:00" }], [{ day: 0, to: "16:00" }]]) {
    await call(platform, "PUT", groupPath, { ...group, schedule }, 400);
  }
  const { schedule: _, ...legacy } = group;
  await call(platform, "PUT", groupPath, { ...legacy, from: "11:00" }, 409);
  assert.deepEqual((await call(platform, "PUT", groupPath, legacy)).schedule, group.schedule);
  const effective = addDays(sunday, 7);
  const revised = group.schedule.map(slot => slot.day === 0 ? { ...slot, from: "17:00" } : slot);
  await call(platform, "PUT", groupPath, { ...group, effective, schedule: revised });
  assert.deepEqual(times(await call(teacher, "POST", meetingPath, { date: sunday })), ["16:00", "18:00"]);
  assert.deepEqual(times(await call(teacher, "POST", meetingPath, { date: effective })), ["17:00", "18:00"]);

  const directorContext = await browser.newContext({ ...options, storageState: await director.storageState(), viewport });
  const groupPage = await directorContext.newPage();
  await groupPage.goto("/c/" + center + "#group/" + group.id);
  const saturdayRow = groupPage.getByRole("row").filter({ hasText: "السبت" });
  await saturdayRow.getByText("19:00", { exact: true }).waitFor();
  await groupPage.getByRole("row").filter({ hasText: "الأحد" }).getByText("16:00", { exact: true }).waitFor();
  await groupPage.getByRole("button", { name: "الحصص والدروس", exact: true }).click();
  await groupPage.getByRole("button", { name: "إضافة لقاء", exact: true }).click();
  const meetingForm = groupPage.getByRole("dialog", { name: "جدولة لقاء", exact: true });
  await meetingForm.getByLabel("التاريخ", { exact: true }).fill(saturday);
  assert.equal(await meetingForm.getByLabel("البداية", { exact: true }).inputValue(), "15:00");
  assert.equal(await meetingForm.getByLabel("النهاية", { exact: true }).inputValue(), "19:00");
  await call(platform, "DELETE", auth + "/centers/" + center + "?" + new URLSearchParams({ confirmName: name }), undefined, 204);
  console.log("PASS: independent weekday hours, mobile group form, scoped duties, generated encounters, schedule revisions, and legacy compatibility.");
} finally {
  await browser?.close();
  await Promise.all([platform.dispose(), director.dispose(), teacher.dispose()]);
}
