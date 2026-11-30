import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, request } from "@playwright/test";

const origin = process.env.CENTER_TEST_ORIGIN ?? "http://localhost:8088";
const chrome =
  process.env.CENTER_CHROME ??
  "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({
  executablePath: existsSync(chrome) ? chrome : undefined,
});
const apiOptions = { baseURL: origin, extraHTTPHeaders: { Origin: origin } };
const director = await request.newContext(apiOptions);
const teacher = await request.newContext(apiOptions);
const auth = "/api/auth";

async function call(client, method, path, data, status = 200) {
  const response = await client.fetch(path, {
    method,
    data,
    headers: { Origin: origin },
  });
  assert.equal(response.status(), status, method + " " + path);
  return status < 400 && status !== 204 ? response.json() : undefined;
}

async function firstLogin(client, credentials, roles, center, password) {
  await call(client, "POST", auth + "/login", {
    email: credentials.email,
    password: credentials.temporaryPassword,
    portal: "center", center,
  });
  const initial = await call(client, "GET", auth + "/me");
  assert.equal(initial.mustChangePassword, true);
  assert.deepEqual(
    initial.centers.map(({ id, roles }) => ({ id, roles })),
    [{ id: center, roles }],
  );
  const people = "/api/centers/" + center + "/people";
  await call(client, "GET", people, undefined, 403);
  await call(
    client,
    "POST",
    auth + "/password/change",
    { currentPassword: credentials.temporaryPassword, password },
    204,
  );
  await call(client, "GET", people);
}

try {
  const context = await browser.newContext({ baseURL: origin });
  const page = await context.newPage();
  assert.equal((await call(context.request, "GET", auth + "/info")).demo, true);
  const suffix = randomUUID().slice(0, 8);
  const name = "مركز اختبار " + suffix;
  const manager = {
    name: "مدير اختبار " + suffix,
    email: "director-" + suffix + "@example.test",
  };
  const email = "teacher-" + suffix + "@example.test";

  await page.goto("/");
  await page.getByRole("link", { name: "بوابة مدير المنصة" }).click();
  await page.getByRole("button", { name: "إدارة المنصة", exact: true }).click();
  await page.getByRole("button", { name: "إضافة مركز", exact: true }).click();
  await call(context.request, "POST", auth + "/password/change", {
    currentPassword: "Demo-Platform-2026!", password: "abcdefgh",
  }, 400);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("اسم المركز", { exact: true }).fill(name);
  await dialog.getByLabel("اسم مدير المركز", { exact: true }).fill(manager.name);
  await dialog.getByLabel("البريد الإلكتروني للمدير").fill(manager.email);
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) =>
        /\/api\/auth\/centers\/[^/]+$/.test(response.url()) &&
        response.request().method() === "PUT",
    ),
    dialog.getByRole("button", { name: "إنشاء المركز" }).click(),
  ]);
  assert.equal(created.status(), 200);
  const result = await created.json();
  const { id } = result.center;
  const credentials = page
    .getByRole("dialog")
    .filter({ hasText: "بيانات دخول مؤقتة" });
  await credentials.waitFor();
  assert.equal(
    await credentials.getByLabel("البريد الإلكتروني").inputValue(),
    manager.email,
  );
  assert.ok(await credentials.getByLabel("كلمة المرور المؤقتة").inputValue());
  await credentials.getByRole("button", { name: "إغلاق" }).click();
  await page.getByRole("row", { name: new RegExp(manager.name) }).waitFor();

  await page.getByRole("button", { name: "الطلبات والمراكز" }).click();
  await page
    .getByRole("row", { name: new RegExp(name) })
    .getByRole("button", { name: "الحسابات", exact: true })
    .click();
  await page.getByRole("button", { name: "إضافة حساب", exact: true }).click();
  await dialog.getByLabel("اسم الموظف").fill("معلّم اختبار " + suffix);
  await dialog.getByLabel("البريد الإلكتروني").fill(email);
  assert.equal(
    await dialog.getByRole("checkbox", { name: "معلّم" }).isChecked(),
    true,
  );
  await dialog.getByRole("button", { name: "حفظ", exact: true }).click();
  await credentials.waitFor();
  const teacherCredentials = {
    email: await credentials.getByLabel("البريد الإلكتروني").inputValue(),
    temporaryPassword: await credentials.getByLabel("كلمة المرور المؤقتة").inputValue(),
  };
  assert.equal(teacherCredentials.email, email);
  assert.ok(teacherCredentials.temporaryPassword);
  await credentials.getByRole("button", { name: "إغلاق" }).click();

  const managerPassword = "Center-Director-" + suffix + "!";
  const teacherPassword = "abcdefgh";
  await firstLogin(director, result.credentials, ["admin"], id, managerPassword);
  const teacherUi = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 } });
  await call(teacherUi.request, "POST", auth + "/login", {
    email, password: teacherCredentials.temporaryPassword, portal: "center", center: id,
  });
  await call(teacherUi.request, "POST", auth + "/password/change", {
    currentPassword: teacherCredentials.temporaryPassword, password: teacherPassword.slice(0, 7),
  }, 400);
  const change = await teacherUi.newPage();
  await change.goto("/c/" + id);
  assert.equal(await change.getByLabel("كلمة المرور الجديدة", { exact: true }).getAttribute("minlength"), "8");
  await change.getByLabel("كلمة المرور المؤقتة", { exact: true }).fill(teacherCredentials.temporaryPassword);
  await change.getByLabel("كلمة المرور الجديدة", { exact: true }).fill(teacherPassword);
  await change.getByLabel("تأكيد كلمة المرور الجديدة", { exact: true }).fill(teacherPassword);
  await change.getByRole("button", { name: "تحديث كلمة المرور" }).click();
  await change.getByRole("heading", { name: "شُعَبي", exact: true }).waitFor();
  await teacherUi.close();
  await call(teacher, "POST", auth + "/login", { email, password: teacherPassword, portal: "center", center: id });
  const create = auth + "/centers/";
  const payload = { name, timeZone: "Asia/Amman", director: manager };
  await call(director, "PUT", create + randomUUID(), payload, 403);
  await call(teacher, "PUT", create + randomUUID(), payload, 403);
  assert.equal(
    (await call(context.request, "PUT", create + id, payload)).credentials,
    null,
  );

  const secondId = randomUUID();
  const second = await call(context.request, "PUT", create + secondId, {
    ...payload,
    name: name + " ب",
  });
  assert.ok(second.credentials.temporaryPassword);
  assert.equal(second.credentials.token, null);
  const secondAccount = await request.newContext(apiOptions);
  const login = { email: manager.email, password: managerPassword, portal: "center" };
  await call(secondAccount, "POST", auth + "/login", { ...login, center: secondId }, 401);
  await call(secondAccount, "POST", auth + "/login", login, 401);
  await firstLogin(secondAccount, second.credentials, ["admin"], secondId, "Independent-Second-" + suffix);
  const secondSession = await call(secondAccount, "GET", auth + "/me");
  const session = await call(director, "GET", auth + "/me");
  assert.deepEqual(session.centers.map(c => c.id), [id]);
  assert.notEqual(session.id, secondSession.id);
  const local = "/api/centers/" + id;
  const settings = local + "/people/configuration";
  const staffPath = local + "/identity/staff";
  const teacherSession = await call(teacher, "GET", auth + "/me");
  const teacherPath = staffPath + "/" + teacherSession.id;
  await call(teacher, "DELETE", staffPath + "/" + session.id, undefined, 403);
  await call(director, "DELETE", teacherPath, undefined, 403);
  await call(director, "GET", settings, undefined, 403);
  const kindsPath = local + "/people/unit-kinds";
  const catalogPath = local + "/education/catalog";
  const globalCatalog = await call(context.request, "GET", auth + "/catalog");
  const centerKinds = ["مسار", "حلقة"];
  await call(director, "PUT", kindsPath, { kinds: centerKinds }, 403);
  await call(teacher, "PUT", kindsPath, { kinds: centerKinds }, 403);
  await call(secondAccount, "PUT", kindsPath, { kinds: centerKinds }, 403);
  await call(director, "PUT", catalogPath, globalCatalog, 403);
  await call(teacher, "PUT", catalogPath, globalCatalog, 403);
  await call(secondAccount, "PUT", catalogPath, globalCatalog, 403);
  const assign = { roles: ["center-config", "admin"], units: [], active: true };
  await call(director, "PUT", local + "/identity/staff/" + session.id, assign, 403);
  await call(context.request, "PUT", local + "/identity/staff/" + session.id, assign);
  await call(director, "GET", settings);
  const localUi = await browser.newContext({ baseURL: origin, storageState: await director.storageState(), viewport: { width: 390, height: 844 } });
  const workspace = await localUi.newPage();
  await workspace.goto("/c/" + id);
  await workspace.getByRole("button", { name: "بيانات المركز", exact: true }).waitFor();
  await workspace.getByRole("button", { name: "الهيكل والفترات", exact: true }).click();
  const catalogBefore = (await call(context.request, "GET", auth + "/catalog")).unitKinds;
  await workspace.getByRole("button", { name: "تسميات الوحدات", exact: true }).click();
  const kindDialog = workspace.getByRole("dialog", { name: "تسميات وحدات المركز" });
  const kindsField = kindDialog.getByLabel("التسميات المتاحة");
  assert.equal(await kindsField.inputValue(), catalogBefore.join("\n"));
  await kindsField.fill(centerKinds.join("\n"));
  await kindDialog.getByRole("button", { name: "حفظ", exact: true }).click();
  await kindDialog.waitFor({ state: "hidden" });
  assert.deepEqual((await call(director, "GET", settings)).unitKinds, centerKinds);
  await call(director, "PUT", kindsPath, { kinds: ["مسار", " مسار "] }, 400);
  assert.deepEqual((await call(context.request, "GET", auth + "/catalog")).unitKinds, catalogBefore);
  assert.equal((await call(context.request, "GET", "/api/centers/" + secondId + "/people/configuration")).unitKinds, null);

  await workspace.getByRole("button", { name: "إضافة وحدة", exact: true }).click();
  const unitDialog = workspace.getByRole("dialog", { name: "إضافة وحدة تنظيمية" });
  await unitDialog.getByLabel("اسم الوحدة").fill("وحدة اختبار " + suffix);
  await unitDialog.getByRole("combobox").first().click();
  await workspace.getByRole("option", { name: centerKinds[1], exact: true }).click();
  await unitDialog.getByRole("button", { name: "حفظ", exact: true }).click();
  await workspace.getByRole("row").filter({ hasText: "وحدة اختبار " + suffix }).getByText(centerKinds[1], { exact: true }).waitFor();
  await workspace.getByRole("button", { name: "كتالوج المركز", exact: true }).click();
  await workspace.getByRole("button", { name: "أنواع الوحدات", exact: true }).click();
  await workspace.getByRole("button", { name: "تعديل التسميات", exact: true }).click();
  assert.equal(await kindDialog.getByLabel("التسميات المتاحة").inputValue(), centerKinds.join("\n"));
  await kindDialog.getByRole("button", { name: "إلغاء", exact: true }).click();
  await workspace.getByRole("button", { name: "مناهج التلاوة", exact: true }).click();
  for (const level of ["التمهيدية", "المتوسطة", "المتقدمة"]) {
    const section = workspace.locator("details").filter({ has: workspace.locator("summary").filter({ hasText: level }) });
    await section.locator("summary").click();
    assert.equal(await section.getByLabel("عدد الأجزاء التي يختارها الطالب").count(), 0);
  }
  const ijaza = workspace.locator("details").filter({ has: workspace.locator("summary").filter({ hasText: "الإجازة" }) });
  await ijaza.locator("summary").click();
  assert.equal(await ijaza.getByLabel("عدد الأجزاء التي يختارها الطالب").inputValue(), "2");
  await workspace.getByRole("button", { name: "فصول المنير", exact: true }).click();
  const chapterTitle = "الفصل المخصص للمركز";
  await workspace.getByLabel("عنوان الفصل 1", { exact: true }).fill(chapterTitle);
  await workspace.getByRole("button", { name: "حفظ الكتالوج", exact: true }).click();
  await workspace.getByRole("button", { name: "تراجع عن التعديلات", exact: true }).waitFor({ state: "hidden" });
  const effectiveCatalog = await call(director, "GET", catalogPath);
  assert.equal(effectiveCatalog.chapters[0].title, chapterTitle);
  assert.equal((await call(context.request, "GET", auth + "/catalog")).chapters[0].title, globalCatalog.chapters[0].title);
  assert.equal((await call(secondAccount, "GET", "/api/centers/" + secondId + "/education/catalog")).chapters[0].title, globalCatalog.chapters[0].title);

  const firstLevel = effectiveCatalog.levels.find(level => level.key === "التمهيدية");
  firstLevel.chooseJuz = 1;
  const localType = { key: randomUUID(), name: "تطبيق المركز", lesson: true, practice: false };
  effectiveCatalog.tajweedTypes.push(localType);
  effectiveCatalog.contestLevels[0].name = "فئة المسابقة لهذا المركز";
  const savedCatalog = await call(director, "PUT", catalogPath, effectiveCatalog);
  assert.equal(savedCatalog.levels.find(level => level.key === firstLevel.key).chooseJuz, 0);
  assert(savedCatalog.tajweedTypes.some(type => type.key === localType.key));
  assert.equal(savedCatalog.contestLevels[0].name, "فئة المسابقة لهذا المركز");
  await call(director, "PUT", catalogPath, effectiveCatalog, 409);

  const rulesPath = local + "/people/rules";
  const baseline = await call(director, "GET", settings);
  const student = randomUUID();
  await call(director, "PUT", local + "/people/students/" + student, { name: "طالب اختبار", estimatedJuz: 0, baselineJuz: [] });
  const course = randomUUID();
  const coursePath = local + "/education/courses/" + course;
  const teacherId = teacherSession.id;
  await call(director, "PUT", coursePath, {
    name: "دورة تلاوة من كتالوج المركز", type: "recitation", level: firstLevel.key,
    teachers: [teacherId], groups: [], students: [student], status: "active", criterion: "manual",
  });
  assert.equal((await call(director, "GET", coursePath)).curriculum.chapters[0].title, chapterTitle);
  await call(director, "PUT", coursePath + "/students/" + student + "/memorization", { juz: [1] }, 400);
  await call(director, "PUT", coursePath + "/students/" + student + "/grade", { state: "passed" });
  const meeting = await call(director, "POST", local + "/education/meetings", {
    course, date: baseline.today, from: "10:00", to: "11:00", kind: localType.key,
    attendanceBy: teacherId, lessonBy: teacherId, practiceBy: teacherId,
  });
  savedCatalog.chapters[0].title = "عنوان الفصل بعد التعديل";
  savedCatalog.tajweedTypes.find(type => type.key === localType.key).name = "نوع لقاء محدّث";
  await call(director, "PUT", catalogPath, savedCatalog);
  assert.equal((await call(director, "GET", coursePath)).curriculum.chapters[0].title, chapterTitle);
  const oldMeeting = await call(director, "GET", local + "/education/meetings/" + meeting.id);
  assert.equal(oldMeeting.types.find(type => type.key === localType.key).name, localType.name);

  const rule = await call(director, "POST", rulesPath, { ...baseline.rule, effective: baseline.today, groupLimit: 2 });
  await workspace.reload();
  await workspace.getByRole("button", { name: "الهيكل والموقع", exact: true }).click();
  await workspace.getByRole("button", { name: "قواعد التشغيل", exact: true }).click();
  const activeRule = workspace.getByRole("row").filter({ has: workspace.getByText("سارية", { exact: true }) });
  await activeRule.getByRole("button", { name: "تعديل", exact: true }).click();
  const ruleDialog = workspace.getByRole("dialog", { name: "تعديل قواعد التشغيل" });
  await ruleDialog.getByLabel("أقصى عدد شعب للطالب", { exact: true }).fill("3");
  await ruleDialog.getByRole("button", { name: "حفظ", exact: true }).click();
  await ruleDialog.waitFor({ state: "hidden" });
  const edited = (await call(director, "GET", settings)).rule;
  assert.notEqual(edited.version, rule.version);
  assert.equal((await call(director, "GET", settings)).rule.groupLimit, 3);
  await call(teacher, "DELETE", rulesPath + "/" + edited.version, undefined, 403);
  await activeRule.getByRole("button", { name: "حذف", exact: true }).click();
  const retireDialog = workspace.getByRole("dialog", { name: "حذف قاعدة التشغيل" });
  await retireDialog.getByRole("button", { name: "حذف القاعدة", exact: true }).click();
  await activeRule.waitFor({ state: "detached" });
  const afterDeletion = await call(director, "GET", settings);
  assert.equal(afterDeletion.rule.groupLimit, baseline.rule.groupLimit);
  assert(afterDeletion.rules.some(entry => entry.version === edited.version && entry.retiredOn === baseline.today));
  assert(afterDeletion.rules.every(entry => entry.retiredOn === baseline.today));
  await workspace.getByRole("link", { name: "الحسابات", exact: true }).click();
  await workspace.getByRole("button", { name: "إضافة حساب", exact: true }).click();
  assert.equal(await workspace.getByRole("checkbox", { name: "مدير منصة المركز" }).count(), 0);
  await workspace.getByRole("button", { name: "إلغاء", exact: true }).click();
  await call(director, "DELETE", staffPath + "/" + session.id, undefined, 403);
  await call(director, "DELETE", "/api/centers/" + secondId + "/identity/staff/" + secondSession.id, undefined, 403);
  const teacherRow = workspace.getByRole("row", { name: new RegExp("معلّم اختبار " + suffix) });
  await teacherRow.getByText(email, { exact: true }).waitFor();
  await teacherRow.getByRole("button", { name: "تعديل", exact: true }).click();
  const loginEmail = workspace.getByRole("dialog").getByLabel("البريد الإلكتروني لتسجيل الدخول");
  assert.equal(await loginEmail.inputValue(), email);
  assert.equal(await loginEmail.isEditable(), false);
  await workspace.getByRole("dialog").getByRole("button", { name: "إلغاء", exact: true }).click();
  const visibleStaff = await call(teacher, "GET", staffPath);
  assert(visibleStaff.every(account => !("email" in account)));
  await call(teacher, "GET", staffPath + "/configuration", undefined, 403);
  await teacherRow.getByRole("button", { name: "حذف الحساب", exact: true }).click();
  const deleteDialog = workspace.getByRole("dialog", { name: "حذف حساب معلّم اختبار " + suffix });
  await deleteDialog.getByRole("button", { name: "إلغاء", exact: true }).click();
  await teacherRow.getByRole("button", { name: "حذف الحساب", exact: true }).click();
  await deleteDialog.getByRole("button", { name: "حذف الحساب", exact: true }).click();
  await teacherRow.waitFor({ state: "detached" });
  await call(teacher, "GET", auth + "/me", undefined, 401);
  await call(teacher, "POST", auth + "/login", { email, password: teacherPassword, portal: "center", center: id }, 401);
  const deleted = (await call(director, "GET", staffPath)).find(account => account.id === teacherSession.id);
  assert.equal(deleted.active, false);
  assert.equal(deleted.name, "معلّم اختبار " + suffix);
  await call(director, "PUT", teacherPath, { roles: ["teacher"], units: [], active: true }, 404);
  const replacement = await call(director, "POST", staffPath + "/invite", {
    name: "معلّم جديد " + suffix, email, roles: ["teacher"], units: [],
  });
  await call(director, "DELETE", teacherPath, undefined, 204);
  await firstLogin(teacher, replacement, ["teacher"], id, "Replacement-" + suffix + "!");
  assert.notEqual((await call(teacher, "GET", auth + "/me")).id, teacherSession.id);
  await workspace.getByRole("link", { name: "العمل اليومي" }).click();
  await workspace.getByRole("heading", { name: "الدوام الآن" }).waitFor();
  await localUi.close();
  await call(director, "GET", "/api/centers/" + secondId + "/people/configuration", undefined, 403);
  await call(director, "PUT", auth + "/brand", { name: "تجربة" }, 403);
  await call(director, "POST", local + "/identity/staff/invite", { ...manager, email, roles: ["center-config"], units: [] }, 403);
  await call(director, "GET", "/api/centers/" + secondId + "/people", undefined, 403);
  await call(context.request, "PUT", local + "/identity/profile", { name: name + " الأول", timeZone: "Asia/Amman" });
  const directory = await call(secondAccount, "GET", auth + "/directory");
  assert.deepEqual(Object.keys(directory.centers.find(c => c.id === id)).sort(), ["id", "logo", "name"]);
  const reset = await call(context.request, "POST", local + "/identity/staff/" + session.id + "/temporary");
  assert.ok(reset.temporaryPassword);
  assert.equal((await call(secondAccount, "GET", auth + "/me")).id, secondSession.id);
  await call(context.request, "PUT", create + secondId + "/active", { value: false });
  assert.equal((await call(context.request, "GET", auth + "/directory")).centers.some(c => c.id === secondId), false);
  await call(secondAccount, "GET", "/api/centers/" + secondId + "/people", undefined, 403);
  await secondAccount.dispose();
  await call(
    teacher, "GET", "/api/centers/" + secondId + "/people", undefined, 403,
  );
  const thirdId = randomUUID();
  const third = await call(context.request, "PUT", create + thirdId, {
    name: name + " ج",
    timeZone: "Asia/Amman",
  });
  assert.equal(third.center.id, thirdId);
  assert.equal(third.credentials, null);
  assert.deepEqual(
    await call(
      context.request, "GET", "/api/centers/" + thirdId + "/identity/staff/configuration",
    ),
    [],
  );
  console.log("PASS: center provisioning, isolated catalog and rule settings, preserved course and meeting history, and scoped account deletion.");
} finally {
  await Promise.all([director.dispose(), teacher.dispose(), browser.close()]);
}
