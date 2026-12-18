const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../patrol.html"), "utf8");
const start = source.indexOf("async function submitScan(");
const end = source.indexOf("function dismissScanConfirmationLater(", start);
assert.ok(start > 0 && end > start);

function scanContext(reply = {}, status = 200) {
  const submitted = [];
  const rendered = [];
  const context = {
    selectedPatrol: {
      schedule_id: 81, schedule_type: "recurring", checkpoint: "Synthetic checkpoint",
      scheduled_at: "2027-01-15T15:45:00.000", occurrence_id: "recurring:81:2027-01-15T15:45:00.000000",
    },
    isReadOnlySession: () => false,
    moduleStatusEl: {},
    startScanBtn: {},
    getCurrentPosition: async () => ({ latitude: 0, longitude: 0, accuracy: 3 }),
    API_BASE_URL: "http://synthetic.invalid",
    localStorage: { getItem: () => "synthetic" },
    fetch: async (_url, request) => {
      submitted.push(JSON.parse(request.body));
      return { status, ok: status < 400, json: async () => reply };
    },
    formatTime: iso => iso,
    labelStatus: status => ({ completed: "Completed", completed_late: "Completed Late" })[status],
    showResult: (...args) => rendered.push(args),
  };
  vm.runInNewContext(source.slice(start, end), context);
  return { context, submitted, rendered };
}

test("QR submission sends the selected occurrence and confirms the same occurrence from the server", async () => {
  const key = "recurring:81:2027-01-15T15:45:00.000000";
  const { context, submitted, rendered } = scanContext({
    status: "ok", occurrence_id: key, scan_window: { scheduled_at: "2027-01-15T15:45:00.000" },
  });
  const completion = await context.submitScan(context.selectedPatrol, "synthetic-qr");
  assert.equal(completion.occurrence_id, key);
  assert.equal(completion.status, "completed");
  assert.equal(completion.scan_enabled, false);
  assert.deepEqual(submitted.map(row => [row.schedule_id, row.schedule_type, row.occurrence_id]), [[81, "recurring", key]]);
  assert.match(rendered[0][1], /Scheduled: 2027-01-15T15:45:00.000/);
});

test("an older Patrol Board cannot submit a schedule-only request from the updated app", async () => {
  const { context, submitted } = scanContext();
  delete context.selectedPatrol.occurrence_id;
  await assert.rejects(context.submitScan(context.selectedPatrol, "synthetic-qr"), /Refresh the Patrol Board and select/);
  assert.deepEqual(submitted, []);
});

test("expired selections surface the server message and a different success ID is never confirmed", async () => {
  const closed = scanContext({ status: "error", message: "The selected patrol scan window has closed." }, 409);
  await assert.rejects(closed.context.submitScan(closed.context.selectedPatrol, "synthetic-qr"), /selected patrol scan window has closed/);
  assert.deepEqual(closed.rendered, []);
  const other = scanContext({ status: "ok", occurrence_id: "recurring:81:2027-01-15T16:45:00.000000" });
  await assert.rejects(other.context.submitScan(other.context.selectedPatrol, "synthetic-qr"), /selected patrol was not confirmed/);
  assert.deepEqual(other.rendered, []);
});
