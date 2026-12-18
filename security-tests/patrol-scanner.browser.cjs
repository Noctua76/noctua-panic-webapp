const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const test = require("node:test");
const puppeteer = require(process.env.AEGIS_PUPPETEER_MODULE || "puppeteer");

const root = path.resolve(__dirname, "..");
const qr = "SYNTHETIC-CHECKPOINT";
const slots = ["15:10", "16:40"].map(time => ({
  schedule_id: 81,
  schedule_type: "recurring",
  occurrence_id: `recurring:81:2027-01-15T${time}:00.000000`,
  checkpoint: "Synthetic checkpoint",
  scheduled_at: `2027-01-15T${time}:00`,
  scan_available_from: `2027-01-15T${time.slice(0, 3)}00:00`,
  scan_available_until: "2027-01-15T18:00:00",
  status: "overdue",
  scan_enabled: true,
}));

async function openPatrolBoard(t){
  const submissions = [];
  const records = new Map();
  const errors = [];
  let rejectNextScan = false;
  const server = http.createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, "http://synthetic.invalid");
      if(pathname === "/config.js"){
        res.setHeader("Content-Type", "text/javascript");
        return res.end("window.AEGIS_CONFIG={backendBase:location.origin+'/api'};");
      }

      if(pathname.startsWith("/api/")){
        assert.equal(req.headers.authorization, "Bearer synthetic-session");
        res.setHeader("Content-Type", "application/json");
        if(pathname === "/api/guard/patrols/board"){
          const patrols = slots.filter(row => !records.has(row.occurrence_id));
          return res.end(JSON.stringify({
            status: "ok", site: { name: "Synthetic site" },
            patrols, completed_patrols: [...records.values()],
          }));
        }

        assert.equal(pathname, "/api/patrol/scan");
        assert.equal(req.method, "POST");
        let body = "";
        for await(const chunk of req) body += chunk;
        const submission = JSON.parse(body);
        submissions.push(submission);
        assert.equal(submission.qr_token, qr);
        assert.equal(submission.schedule_type, "recurring");
        assert.equal(submission.schedule_id, 81);
        assert.deepEqual(
          [submission.latitude, submission.longitude, submission.accuracy], [51.5, -0.1, 4]
        );
        const slot = slots.find(row => row.occurrence_id === submission.occurrence_id);
        assert.ok(slot);
        assert.equal(records.has(slot.occurrence_id), false, "an occurrence was submitted twice");

        if(rejectNextScan){
          rejectNextScan = false;
          res.statusCode = 409;
          return res.end(JSON.stringify({ status: "error", message: "Synthetic scan rejected" }));
        }

        const record = {
          ...slot, status: "completed", scan_enabled: false,
          completion_status: "completed", patrol_time: "2027-01-15T17:20:00Z",
        };
        records.set(slot.occurrence_id, record);
        return res.end(JSON.stringify({
          status: "ok", occurrence_id: record.occurrence_id, patrol: record,
        }));
      }

      if(["/patrol.html", "/push.js", "/demo-guidance.js"].includes(pathname)){
        res.setHeader("Content-Type", pathname.endsWith(".js") ? "text/javascript" : "text/html");
        return res.end(readFileSync(path.join(root, pathname.slice(1))));
      }
      res.writeHead(404).end();
    }catch(error){
      errors.push(error.message);
      res.writeHead(500).end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || await puppeteer.executablePath(),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage();
  t.after(() => browser.close());
  let navigations = 0;
  page.on("framenavigated", frame => {
    if(frame === page.mainFrame()) navigations++;
  });
  page.on("pageerror", error => errors.push(error.message));
  await page.setRequestInterception(true);
  page.on("request", request => {
    if(request.url().startsWith(origin + "/")) return request.continue();
    if(request.url() === "https://unpkg.com/html5-qrcode"){
      return request.respond({ contentType: "text/javascript", body: "" });
    }
    return request.abort();
  });
  await page.evaluateOnNewDocument(qrValue => {
    delete window.Notification;
    localStorage.setItem("aegis_guard_session", JSON.stringify({
      guard: { id: 2, full_name: "Synthetic guard", access_mode: "standard" },
      session: { id: 3 },
    }));
    localStorage.setItem("guard_session_token", "synthetic-session");

    const fixture = window.scannerFixture = {
      cameras: [], activeCameras: 0, cameraFails: false, gpsFails: false, confirmations: [],
    };
    Object.defineProperty(navigator, "geolocation", { value: {
      getCurrentPosition(resolve, reject){
        if(fixture.gpsFails) reject({ message: "Synthetic GPS unavailable" });
        else resolve({ coords: { latitude: 51.5, longitude: -0.1, accuracy: 4 } });
      },
    } });
    window.Html5Qrcode = class {
      constructor(){
        fixture.cameras.push(this);
      }
      async start(_device, _options, decode){
        this.decode = () => decode("PATROL:" + qrValue);
        if(fixture.cameraFails) throw new Error("Synthetic camera unavailable");
        if(fixture.activeCameras) throw new Error("The earlier camera was not closed");
        this.isScanning = true;
        fixture.activeCameras++;
      }
      async stop(){
        if(!this.isScanning) throw new Error("Camera is not running");
        this.isScanning = false;
        fixture.activeCameras--;
      }
      clear(){
        if(this.isScanning) throw new Error("Camera must stop before clear");
        this.cleared = true;
      }
    };
    const setTimeout = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) => {
      if(delay !== 3000) return setTimeout(callback, delay, ...args);
      fixture.confirmations.push(() => callback(...args));
      // Capture the confirmation callback so the test can deliver it at a controlled point.
      return setTimeout(() => {}, 60000);
    };
  }, qr);

  await page.goto(origin + "/patrol.html");
  await page.waitForFunction(() => document.querySelectorAll("#activeList article button").length === 2);

  const pick = minutes => page.$$eval("#activeList article", (rows, value) => {
    const row = rows.find(element => element.querySelector(".time").textContent.includes(value));
    if(!row) throw new Error("Expected active patrol not found");
    row.querySelector("button").click();
  }, minutes);
  const start = async () => {
    await page.click("#startScanBtn");
    await page.waitForFunction(() => !document.querySelector("#stopBtn").disabled);
  };
  const expectResult = message => page.waitForFunction(
    text => document.querySelector("#resultBox").textContent.includes(text), {}, message
  );
  const finish = async () => {
    const [submission] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/api/patrol/scan")),
      page.evaluate(() => {
        const camera = window.scannerFixture.cameras.at(-1);
        return Promise.all([camera.decode(), camera.decode()]);
      }),
    ]);
    return submission.json();
  };
  return {
    page, pick, start, expectResult, finish, submissions, records,
    rejectNext: () => { rejectNextScan = true; },
    assertOnePage(){
      assert.equal(navigations, 1, "the Patrol Board reloaded");
      assert.deepEqual(errors, []);
    },
  };
}

test("two selections with the same QR submit and record their exact IDs on one Patrol Board", { timeout: 30000 }, async t => {
  const h = await openPatrolBoard(t);
  const first = slots[0].occurrence_id;
  const second = slots[1].occurrence_id;
  await h.pick(":10");
  await h.start();
  assert.equal((await h.finish()).occurrence_id, first);
  await h.expectResult("Patrol Completed Successfully");
  await h.page.waitForFunction(() => window.scannerFixture.confirmations.length === 1);
  assert.deepEqual([...h.records.keys()], [first]);
  assert.equal(await h.page.$$eval("#activeList article button", buttons => buttons.length), 1);

  await h.pick(":40");
  await h.start();
  const afterOldCallbacks = await h.page.evaluate(async () => {
    const fixture = window.scannerFixture;
    fixture.confirmations[0]();
    await fixture.cameras[0].decode();
    return {
      visible: document.querySelector("#scanPanel").classList.contains("show"),
      running: fixture.activeCameras,
      selected: document.querySelector("#selectedDetails").textContent,
    };
  });
  assert.equal(afterOldCallbacks.visible, true);
  assert.equal(afterOldCallbacks.running, 1);
  assert.match(afterOldCallbacks.selected, /:40/);
  assert.deepEqual(h.submissions.map(row => row.occurrence_id), [first]);

  assert.equal((await h.finish()).occurrence_id, second);
  await h.expectResult("Patrol Completed Successfully");
  assert.deepEqual(h.submissions.map(row => row.occurrence_id), [first, second]);
  assert.deepEqual([...h.records.keys()], [first, second]);
  await h.page.waitForFunction(() => window.scannerFixture.confirmations.length === 2);
  await h.page.evaluate(() => window.scannerFixture.confirmations[1]());
  assert.equal(await h.page.$eval("#scanPanel", panel => panel.classList.contains("show")), false);
  assert.equal(await h.page.evaluate(() => window.scannerFixture.activeCameras), 0);
  h.assertOnePage();
});

test("Stop, camera failure, GPS failure and Backend rejection allow a fresh attempt", { timeout: 30000 }, async t => {
  const h = await openPatrolBoard(t);
  const { page } = h;
  await h.pick(":10");
  await h.start();
  await page.click("#stopBtn");
  await page.waitForFunction(() => !document.querySelector("#startScanBtn").disabled);
  await page.evaluate(() => window.scannerFixture.cameras[0].decode());
  assert.deepEqual(h.submissions, []);

  await page.evaluate(() => { window.scannerFixture.cameraFails = true; });
  await page.click("#startScanBtn");
  await h.expectResult("Synthetic camera unavailable");
  await page.evaluate(() => {
    window.scannerFixture.cameraFails = false;
    window.scannerFixture.gpsFails = true;
  });
  await h.start();
  await page.evaluate(() => window.scannerFixture.cameras.at(-1).decode());
  await h.expectResult("Synthetic GPS unavailable");
  assert.deepEqual(h.submissions, []);

  await page.evaluate(() => { window.scannerFixture.gpsFails = false; });
  h.rejectNext();
  await h.start();
  assert.equal((await h.finish()).status, "error");
  await h.expectResult("Synthetic scan rejected");
  assert.equal(h.records.size, 0);

  await h.start();
  assert.equal((await h.finish()).occurrence_id, slots[0].occurrence_id);
  await h.expectResult("Patrol Completed Successfully");
  assert.deepEqual(h.submissions.map(row => row.occurrence_id), Array(2).fill(slots[0].occurrence_id));
  assert.deepEqual([...h.records.keys()], [slots[0].occurrence_id]);
  assert.ok(await page.evaluate(() => window.scannerFixture.cameras.every(camera => camera.cleared)));
  h.assertOnePage();
});
