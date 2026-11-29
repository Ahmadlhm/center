import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { chromium, request } from "@playwright/test";

const origin = process.env.CENTER_TEST_ORIGIN ?? "http://localhost:8088";
const main = "e751f402-dbd9-449f-9d01-40b525f06c29";
const teacherId = "79ba9bb4-6618-49b5-ae9e-bdc87e2eda0c";
const api = (center, resource) => "/api/centers/" + center + resource;
const unique = randomUUID().slice(0, 8);
const password = "abcdefgh";
const newContext = () =>
  request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } });
const admin = await newContext();
const teacher = await newContext();
const platform = await newContext();
const applicant = await newContext();

async function expectResponse(context, method, path, data, expected = 200) {
  const response = await context.fetch(path, { method, data });
  assert.equal(
    response.status(),
    expected,
    method +
      " " +
      path +
      " " +
      (response.status() === expected ? "" : await response.text()),
  );
  return response;
}
async function json(context, method, path, data) {
  return (await expectResponse(context, method, path, data)).json();
}
async function login(context, email, pass) {
  await json(context, "POST", "/api/auth/login", { email, password: pass });
}
const email = "center-" + unique + "@test.local";
let browser;
try {
  await Promise.all([
    expectResponse(applicant, "POST", "/api/auth/login", {
      email: "platform@demo.local",
      password: "Demo-Platform-2026!",
      portal: "center",
    }, 401),
    expectResponse(teacher, "POST", "/api/auth/login", {
      email: "teacher@demo.local",
      password: "Demo-Teacher-2026!",
      portal: "platform",
    }, 401),
  ]);
  await Promise.all([
    login(admin, "admin@demo.local", "Demo-Admin-2026!"),
    login(teacher, "teacher@demo.local", "Demo-Teacher-2026!"),
    login(platform, "platform@demo.local", "Demo-Platform-2026!"),
  ]);
  const [full, limited] = await Promise.all([
    json(admin, "GET", api(main, "/people")),
    json(teacher, "GET", api(main, "/people")),
  ]);
  assert.equal(full.groups.length, 8);
  assert(limited.groups.every((x) => x.teacher === teacherId));
  const group = full.groups.find((x) => x.teacher === teacherId);
  const other = full.groups.find((x) => x.teacher !== teacherId);
  const enrollment = full.enrollments.find(
    (e) => e.group === group.id && e.end === null,
  );
  const outsider = full.enrollments.find(
    (e) => e.group === other.id && e.end === null,
  );
  await expectResponse(
    teacher,
    "GET",
    api(main, "/education/students/" + outsider.student),
    undefined,
    403,
  );
  await expectResponse(platform, "GET", api(main, "/people"), undefined, 403);

  const pending = await json(applicant, "POST", "/api/auth/requests", {
    name: "مركز اختبار " + unique,
    contact: "مدير الاختبار",
    email,
  });
  const approval = await json(
    platform,
    "POST",
    "/api/auth/requests/" + pending.id + "/decision",
    { approve: true },
  );
  const second = approval.request.center;
  assert(approval.token);
  assert.equal(
    (
      await json(
        platform,
        "POST",
        "/api/auth/requests/" + pending.id + "/decision",
        { approve: true },
      )
    ).request.center,
    second,
  );
  await json(applicant, "POST", "/api/auth/activate", {
    token: approval.token,
    password,
  });
  await login(applicant, email, password);
  assert.deepEqual((await json(applicant, "GET", "/api/auth/me")).centers[0].roles, ["center-config"]);
  await json(applicant, "GET", api(second, "/people/configuration"));
  await expectResponse(applicant, "GET", "/api/auth/activity", undefined, 403);
  const empty = await json(applicant, "GET", api(second, "/people"));
  assert.equal(empty.groups.length, 0);
  await expectResponse(applicant, "GET", api(main, "/people"), undefined, 403);
  await expectResponse(
    teacher,
    "GET",
    api(second, "/education"),
    undefined,
    403,
  );
  const unit = randomUUID(),
    child = randomUUID();
  await json(platform, "PUT", api(second, "/people/units/" + unit), {
    name: "برنامج القراءة",
    kind: "برنامج",
    parent: null,
    active: true,
  });
  await json(platform, "PUT", api(second, "/people/units/" + child), {
    name: "المستوى الأول",
    kind: "مستوى",
    parent: unit,
    active: true,
  });
  await json(platform, "POST", api(second, "/people/rules"), {
    ...empty.rule,
    effective: empty.today,
    groupLimit: 2,
  });
  assert.equal(
    (await json(applicant, "GET", api(second, "/people"))).rule.groupLimit,
    2,
  );
  assert.equal(
    (await json(admin, "GET", api(main, "/people"))).rule.groupLimit,
    1,
  );

  const content = Buffer.from("%PDF-1.4\n% synthetic certificate smoke test\n");
  const upload = await admin.post(api(main, "/documents"), {
    multipart: {
      group: group.id,
      student: enrollment.student,
      title: "شهادة اختبار " + unique,
      category: "recitation",
      file: {
        name: "certificate.pdf",
        mimeType: "application/pdf",
        buffer: content,
      },
    },
  });
  assert.equal(upload.status(), 200, await upload.text());
  const item = await upload.json();
  assert(
    (
      await json(teacher, "GET", api(main, "/documents?group=" + group.id))
    ).some((x) => x.id === item.id),
  );
  assert(
    (
      await json(
        teacher,
        "GET",
        api(main, "/documents?student=" + enrollment.student),
      )
    ).some((x) => x.id === item.id),
  );
  const download = await expectResponse(
    teacher,
    "GET",
    api(main, "/documents/" + item.id + "/file"),
  );
  assert.deepEqual(await download.body(), content);
  await expectResponse(
    teacher,
    "GET",
    api(main, "/documents?group=" + other.id),
    undefined,
    403,
  );
  await expectResponse(
    applicant,
    "GET",
    api(second, "/documents/" + item.id + "/file"),
    undefined,
    404,
  );

  const date = full.today;
  for (const format of ["pdf", "xlsx"]) {
    const result = await expectResponse(
      admin,
      "GET",
      api(
        main,
        "/education/report?kind=counts&to=" + date + "&format=" + format,
      ),
    );
    assert((await result.body()).length > 1000);
  }
  const task = await json(admin, "POST", api(main, "/work/tasks"), {
    teacher: teacherId,
    title: "تكليف اختبار " + unique,
    detail: "متابعة",
    due: date,
    group: group.id,
    course: null,
  });
  await json(teacher, "PUT", api(main, "/work/tasks/" + task.id), {
    state: "submitted",
    reply: "تم",
  });
  await json(admin, "PUT", api(main, "/work/tasks/" + task.id), {
    state: "approved",
    reply: null,
  });

  const browserPath =
    process.env.CENTER_CHROME ??
    "C:/Program Files/Google/Chrome/Application/chrome.exe";
  browser = await chromium.launch({
    executablePath: fs.existsSync(browserPath) ? browserPath : undefined,
    headless: true,
  });
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    baseURL: origin,
    acceptDownloads: true,
  });
  const page = await desktop.newPage();
  const browserErrors = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.goto("/");
  await page.locator('a[href="/c/e751f402-dbd9-449f-9d01-40b525f06c29"]').click();
  await page.getByRole("button", { name: "مدير المركز", exact: true }).click();
  await page.getByRole("heading", { name: "الدوام الآن" }).waitFor();
  const directory = process.env.CENTER_TEST_ARTIFACTS ?? "../.local";
  fs.mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: directory + "/dashboard.png", fullPage: true });
  await page.goto("/#group/" + group.id);
  await page.getByRole("button", { name: "مجلد الشعبة" }).click();
  await page.getByText(item.title).waitFor();
  await page.goto("/#student/" + enrollment.student);
  await page.getByRole("button", { name: "الشهادات", exact: true }).click();
  await page.getByText(item.title).waitFor();
  assert.equal(browserErrors.length, 0, browserErrors.join("\n"));

  const phone = await browser.newContext({
    viewport: { width: 393, height: 852 },
    isMobile: true,
    deviceScaleFactor: 1,
    hasTouch: true,
    baseURL: origin,
    geolocation: { latitude: 31.955, longitude: 35.945, accuracy: 8 },
    permissions: ["geolocation"],
  });
  const mobile = await phone.newPage();
  await mobile.addInitScript(() => {
    let requestingLocation = false;
    const capture = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
    navigator.geolocation.getCurrentPosition = (...args) => {
      requestingLocation = true;
      return capture(...args);
    };
    for (const method of ["get", "create"]) {
      const request = navigator.credentials[method].bind(navigator.credentials);
      navigator.credentials[method] = (...args) => {
        if (!navigator.userActivation.isActive || requestingLocation)
          throw new DOMException("Credential request must begin from a tap before location", "NotAllowedError");
        return request(...args);
      };
    }
  });
  await mobile.goto("/");
  await mobile.locator('a[href="/c/e751f402-dbd9-449f-9d01-40b525f06c29"]').click();
  await mobile.getByRole("button", { name: "معلّم", exact: true }).click();
  await mobile.getByRole("heading", { name: "شُعَبي", exact: true }).waitFor();
  assert.equal(
    await mobile.locator('.teacher-day a[href^="#group/"]').count(),
    limited.groups.length,
  );
  await mobile.screenshot({
    path: directory + "/mobile-groups.png",
    fullPage: true,
  });
  assert(
    await mobile.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  const cdp = await phone.newCDPSession(mobile);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await mobile.goto("/#passkey");
  await mobile.getByRole("button", { name: "إضافة مفتاح مرور" }).click();
  await mobile.getByRole("button", { name: "متابعة التحقق" }).click();
  await mobile.getByText("أُضيف مفتاح المرور").waitFor();

  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Amman",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date());
  const end = time < "23:58" ? "23:59" : "23:59:59";
  const schedule = {
    group: group.id,
    course: null,
    date,
    from: time,
    to: end,
    kind: "theory",
    attendanceBy: teacherId,
    lessonBy: teacherId,
    practiceBy: teacherId,
    replaces: null,
  };
  const tomorrow = new Date(new Date(date).getTime() + 86400000)
    .toISOString()
    .slice(0, 10);
  const upcoming = await json(admin, "POST", api(main, "/education/meetings"), {
    ...schedule,
    date: tomorrow,
  });
  const duties = (day) => json(teacher, "GET", api(main, "/work/duties?date=" + day));
  const upcomingDuties = await duties(tomorrow);
  assert.equal(upcomingDuties.classes.find((row) => row.meeting === upcoming.id)?.status, "scheduled");
  assert(upcomingDuties.classes.every((row) => row.employee === teacherId));
  assert(!upcomingDuties.items.some((row) => row.employee === teacherId));
  const removed = await json(admin, "POST", api(main, "/education/meetings"), { ...schedule, date: tomorrow });
  const moved = await json(admin, "PUT", api(main, "/education/meetings/" + removed.id + "/schedule"), {
    version: removed.version, cancel: false, date: tomorrow, from: "10:00", to: "11:00", teacher: teacherId, reason: "تعديل وقت الاختبار",
  });
  assert.equal(moved.from, "10:00:00");
  await json(admin, "PUT", api(main, "/education/meetings/" + removed.id + "/schedule"), {
    version: moved.version, cancel: true, date: tomorrow, from: moved.from, to: moved.to, teacher: teacherId, reason: "إلغاء اختبار",
  });
  assert(!(await duties(tomorrow)).classes.some((row) => row.meeting === removed.id));
  const previousDay = new Date(new Date(date).getTime() - 86400000).toISOString().slice(0, 10);
  const ended = await json(admin, "POST", api(main, "/education/meetings"), {
    ...schedule, date: previousDay, from: "10:00", to: "11:00",
  });
  assert.equal((await duties(previousDay)).classes.find((row) => row.meeting === ended.id)?.status, "absent");
  const laterDay = (offset) => new Date(new Date(date).getTime() + offset * 86400000).toISOString().slice(0, 10);
  const regularDay = Array.from({ length: 7 }, (_, i) => laterDay(i + 8))
    .find((day) => group.days.includes(new Date(day).getUTCDay()));
  if (regularDay) {
    const regularPath = api(main, "/education/groups/" + group.id + "/meeting");
    const regular = await json(admin, "POST", regularPath, { date: regularDay });
    const rescheduled = await json(admin, "PUT", api(main, "/education/meetings/" + regular.id + "/schedule"), {
      version: regular.version, cancel: false, date: laterDay(16), from: "10:00", to: "11:00",
      teacher: teacherId, reason: "نقل الموعد التجريبي",
    });
    assert.equal(rescheduled.scheduledGroupDay, regularDay);
    await expectResponse(admin, "POST", regularPath, { date: regularDay }, 409);
    assert(!(await duties(regularDay)).classes.some((row) => row.group === group.id));
  }
  await mobile.goto("/#meeting/" + upcoming.id);
  await mobile.getByText("يتاح إثبات الحضور أثناء الحصة المفتوحة وفي وقتها المجدول.").waitFor();
  assert.equal(await mobile.getByRole("button", { name: "إثبات حضوري" }).count(), 0);
  await expectResponse(
    teacher,
    "POST",
    api(main, "/work/checkins/" + upcoming.id + "/options"),
    undefined,
    400,
  );

  const meeting = await json(admin, "POST", api(main, "/education/meetings"), schedule);
  if (process.env.CENTER_TEST_ANDROID_ATTESTATION === "true") {
    const enrollmentPath = api(main, "/identity/android-attendance");
    const options = await json(teacher, "POST", enrollmentPath + "/register/options");
    assert.equal(Buffer.from(options.challenge, "base64").length, 32);
    const proof = {
      id: options.id,
      chain: ["bm90LWEtdmFsaWQtY2VydGlmaWNhdGU=", "bm90LWEtdmFsaWQtY2VydGlmaWNhdGU="],
      signature: "aW52YWxpZA==",
    };
    await expectResponse(admin, "POST", enrollmentPath + "/register/complete", proof, 404);
    await expectResponse(teacher, "POST", enrollmentPath + "/register/complete", proof, 400);
    const next = await json(teacher, "POST", enrollmentPath + "/register/options");
    assert.notEqual(next.challenge, options.challenge);
    await expectResponse(teacher, "POST", enrollmentPath + "/register/complete", proof, 404);
    assert(!(await json(teacher, "GET", enrollmentPath)).some(({ id }) => id === options.id));
    await expectResponse(
      teacher, "POST", api(main, "/work/checkins/" + meeting.id),
      {
        id: next.id,
        android: { keyId: next.id, signature: proof.signature },
        latitude: 31.955,
        longitude: 35.945,
        accuracy: 8,
        captured: new Date().toISOString(),
      },
      404,
    );
    console.log("PASS: Android server challenges, account/action scoping, and rejection of untrusted keys.");
  }
  await mobile.goto("/#meeting/" + meeting.id);
  await mobile.getByRole("button", { name: "إثبات حضوري" }).click();
  const confirmation = mobile.getByRole("dialog", { name: "تأكيد الحضور" });
  await confirmation.getByRole("link", { name: "إعداد مفتاح على هذا الجهاز" }).waitFor();
  await confirmation.getByRole("button", { name: "متابعة التحقق" }).click();
  await mobile.getByText("تم إثبات حضورك").waitFor();
  assert.equal((await duties(date)).classes.find((row) => row.meeting === meeting.id)?.status, "verified");
  await mobile
    .getByRole("button", { name: "تحديد غير المرصودين كحاضرين" })
    .click();
  await mobile
    .getByLabel("ما الذي قُدّم في اللقاء؟")
    .fill("درس تجريبي في أحكام التلاوة");
  await mobile.getByRole("button", { name: "مراجعة الكشف", exact: true }).click();
  await mobile.getByRole("dialog", { name: "مراجعة كشف الحصة" })
    .getByRole("button", { name: "اعتماد الكشف" }).click();
  await mobile.getByText("اعتُمد الكشف").waitFor();
  const saved = await json(
    admin,
    "GET",
    api(main, "/education/meetings/" + meeting.id),
  );
  assert.equal(saved.meeting.state, "final");
  assert.equal(saved.attendanceWindow, null);
  await page.goto("/?duty=1#home");
  const duty = page.locator(".current-duty");
  await duty.getByRole("heading", { name: "الدوام الآن", exact: true }).waitFor();
  assert(await duty.getByRole("link", { name: group.name, exact: true }).count());
  assert(await duty.getByRole("link", {
    name: full.students.find(({ id }) => id === enrollment.student).name,
    exact: true,
  }).count());
  assert(await duty.getByText("محمد العلي", { exact: true }).count());
  assert.equal(
    await mobile.getByRole("button", { name: "إثبات حضوري" }).count(),
    0,
  );
  await expectResponse(
    teacher,
    "POST",
    api(main, "/work/checkins/" + meeting.id + "/options"),
    undefined,
    403,
  );
  assert.equal(
    saved.meeting.marks.every((x) => x.status === "present"),
    true,
  );
  await expectResponse(
    teacher,
    "PUT",
    api(main, "/education/meetings/" + meeting.id),
    { version: 1, marks: [], lesson: "", lessonCourse: null, finalize: false },
    409,
  );
  await expectResponse(
    admin,
    "DELETE",
    api(main, "/documents/" + item.id),
    undefined,
    204,
  );
  assert(
    !(
      await json(
        admin,
        "GET",
        api(main, "/documents?student=" + enrollment.student),
      )
    ).some((x) => x.id === item.id),
  );
  console.log(
    "PASS: registration, tenant isolation, scoped student access, certificate upload/list/download/delete, reports, tasks, desktop/mobile UI, passkeys, geofenced check-in, attendance and concurrent update.",
  );
} finally {
  await browser?.close();
  await Promise.all([
    admin.dispose(),
    teacher.dispose(),
    platform.dispose(),
    applicant.dispose(),
  ]);
}
