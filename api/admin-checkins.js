const BASE = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const SECRET = process.env.SUPABASE_SECRET_KEY;
const { requireAdmin } = require("./_lib/admin-access");
const COOKIE = "tc_admin_session";
const SESSIONS = new Set(["session-1","session-2","session-3","session-4","session-5","session-6","session-7"]);

function json(res, status, data) { res.status(status).json(data); }
function validOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return req.method === "GET";
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
async function getAdmin(req) {
  return requireAdmin(req, ["super_admin", "checkin_staff"]);
}
const dbHeaders = () => ({ apikey: SECRET, Authorization: "Bearer " + SECRET, "Content-Type": "application/json" });
async function db(path, options = {}) {
  const response = await fetch(BASE + "/rest/v1/" + path, { ...options, headers: { ...dbHeaders(), ...(options.headers || {}) } });
  const text = await response.text();
  let data = [];
  try { data = text ? JSON.parse(text) : []; } catch { throw new Error("Invalid database response."); }
  if (!response.ok) {
    const error = new Error("Database request failed.");
    error.status = response.status;
    error.code = data.code;
    throw error;
  }
  return { data, response };
}
function cleanSearch(value) {
  return String(value || "").replace(/[,%()_*]/g, " ").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}
async function checkinsFor(sessionKey, generalIds, ministerIds) {
  const result = new Map();
  const requests = [];
  if (generalIds.length) requests.push(db("attendee_checkins?select=id,general_registration_id,checked_in_at,checked_in_by&session_key=eq." + sessionKey + "&general_registration_id=in.(" + generalIds.join(",") + ")"));
  if (ministerIds.length) requests.push(db("attendee_checkins?select=id,minister_registration_id,checked_in_at,checked_in_by&session_key=eq." + sessionKey + "&minister_registration_id=in.(" + ministerIds.join(",") + ")"));
  const responses = await Promise.all(requests);
  for (const response of responses) for (const row of response.data) {
    const key = row.general_registration_id ? "general:" + row.general_registration_id : "minister:" + row.minister_registration_id;
    result.set(key, { checked_in: true, checked_in_at: row.checked_in_at, checked_in_by: row.checked_in_by });
  }
  return result;
}
async function searchAttendees(sessionKey, term) {
  const encoded = encodeURIComponent(term);
  const tokens = term.split(" ").filter(Boolean).slice(0, 4);
  const nameMatch = tokens.length > 1 ? "and(first_name.ilike.*" + encodeURIComponent(tokens[0]) + "*,last_name.ilike.*" + encodeURIComponent(tokens.slice(1).join(" ")) + "*)" : "first_name.ilike.*" + encoded + "*,last_name.ilike.*" + encoded;
  const generalFilter = "or=(" + nameMatch + ",phone.ilike.*" + encoded + "*,registration_reference.ilike.*" + encoded + "*)";
  const ministerFilter = "or=(full_name.ilike.*" + encoded + "*,phone.ilike.*" + encoded + "*,registration_reference.ilike.*" + encoded + "*)";
  const [general, ministers] = await Promise.all([
    db("registrations?select=id,registration_reference,first_name,last_name,phone&" + generalFilter + "&order=created_at.desc&limit=15"),
    db("minister_registrations?select=id,registration_reference,full_name,phone&" + ministerFilter + "&order=created_at.desc&limit=15")
  ]);
  const generalRows = general.data.map((row) => ({ id: row.id, type: "general", name: [row.first_name, row.last_name].filter(Boolean).join(" "), phone: row.phone, reference: row.registration_reference }));
  const ministerRows = ministers.data.map((row) => ({ id: row.id, type: "minister", name: row.full_name, phone: row.phone, reference: row.registration_reference }));
  const checked = await checkinsFor(sessionKey, generalRows.map((row) => row.id), ministerRows.map((row) => row.id));
  return [...generalRows, ...ministerRows].map((row) => ({ ...row, ...(checked.get(row.type + ":" + row.id) || { checked_in: false }) }));
}

async function loadAttendanceReport(sessionKey) {
  const { data: checkins, response } = await db(
    "attendee_checkins?select=id,general_registration_id,minister_registration_id,checked_in_at,checked_in_by&session_key=eq." +
    sessionKey + "&order=checked_in_at.asc",
    { headers: { Range: "0-4999", Prefer: "count=exact" } }
  );
  const countHeader = response.headers.get("content-range") || "";
  const total = Number(countHeader.split("/")[1] || checkins.length);
  const generalIds = checkins.map((row) => row.general_registration_id).filter(Boolean);
  const ministerIds = checkins.map((row) => row.minister_registration_id).filter(Boolean);
  const people = new Map();
  const chunks = (items, size = 100) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
  const [generalGroups, ministerGroups] = await Promise.all([
    Promise.all(chunks(generalIds).map((ids) => ids.length ? db(
      "registrations?select=id,first_name,last_name,email,phone,registration_reference&id=in.(" + ids.join(",") + ")"
    ) : Promise.resolve({ data: [] }))),
    Promise.all(chunks(ministerIds).map((ids) => ids.length ? db(
      "minister_registrations?select=id,full_name,email,phone,registration_reference&id=in.(" + ids.join(",") + ")"
    ) : Promise.resolve({ data: [] })))
  ]);
  for (const group of generalGroups) for (const row of group.data) {
    people.set("general:" + row.id, {
      type: "General attendee",
      name: [row.first_name, row.last_name].filter(Boolean).join(" "),
      email: row.email || "",
      phone: row.phone || "",
      reference: row.registration_reference || ""
    });
  }
  for (const group of ministerGroups) for (const row of group.data) {
    people.set("minister:" + row.id, {
      type: "Pastor / minister",
      name: row.full_name || "",
      email: row.email || "",
      phone: row.phone || "",
      reference: row.registration_reference || ""
    });
  }
  const attendees = checkins.map((row) => {
    const key = row.general_registration_id ? "general:" + row.general_registration_id : "minister:" + row.minister_registration_id;
    const person = people.get(key);
    return {
      ...(person || { type: row.general_registration_id ? "General attendee" : "Pastor / minister", name: "Registration unavailable", email: "", phone: "", reference: "" }),
      checked_in_at: row.checked_in_at,
      checked_in_by: row.checked_in_by
    };
  });
  return { attendees, total, truncated: total > checkins.length };
}

async function handlePost(req, res, admin) {
  if (!req.headers.origin || !validOrigin(req)) return json(res, 403, { error: "Forbidden." });
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { return json(res, 400, { error: "Invalid request." }); } }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "Invalid request." });
  const sessionKey = String(body.session_key || "");
  const attendeeType = String(body.attendee_type || "");
  const attendeeId = String(body.attendee_id || "");
  if (!SESSIONS.has(sessionKey) || !["general", "minister"].includes(attendeeType) || !/^[0-9a-f-]{36}$/i.test(attendeeId)) {
    return json(res, 400, { error: "Choose a valid attendee and event session." });
  }
  const table = attendeeType === "general" ? "registrations" : "minister_registrations";
  const idColumn = attendeeType === "general" ? "general_registration_id" : "minister_registration_id";
  try {
    const attendee = await db(table + "?select=id&id=eq." + encodeURIComponent(attendeeId) + "&limit=1");
    if (!attendee.data.length) return json(res, 404, { error: "This registration could not be found. Refresh the search and try again." });
    const inserted = await db("attendee_checkins", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ [idColumn]: attendeeId, session_key: sessionKey, checked_in_by: admin.email })
    });
    const row = inserted.data[0];
    return json(res, 201, { checkin: { checked_in: true, checked_in_at: row.checked_in_at, checked_in_by: row.checked_in_by }, already_checked_in: false });
  } catch (error) {
    if (error.code === "23505" || error.status === 409) {
      try {
        const existing = await db("attendee_checkins?select=checked_in_at,checked_in_by&" + idColumn + "=eq." + encodeURIComponent(attendeeId) + "&session_key=eq." + sessionKey + "&limit=1");
        if (existing.data.length) return json(res, 200, { checkin: { checked_in: true, checked_in_at: existing.data[0].checked_in_at, checked_in_by: existing.data[0].checked_in_by }, already_checked_in: true });
      } catch { /* Return the generic failure below. */ }
    }
    console.error("Event check-in write failed:", error.status || "unknown");
    return json(res, 500, { error: "Unable to record this check-in. Please try again." });
  }
}
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (!validOrigin(req)) return json(res, 403, { error: "Forbidden." });
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return json(res, 405, { error: "Method not allowed." });
  }
  let admin;
  try { admin = await getAdmin(req); } catch { return json(res, 503, { error: "Admin service is temporarily unavailable." }); }
  if (admin.error) return json(res, admin.status, { error: admin.error });
  admin.email = admin.admin.email;
  if (req.method === "POST") return handlePost(req, res, admin);
  const query = req.query || {};
  const sessionKey = String(query.session_key || "");
  const term = cleanSearch(query.search);
  if (!SESSIONS.has(sessionKey)) return json(res, 400, { error: "Select a valid event session." });
  if (query.report === "1") {
    if (admin.admin.role !== "super_admin") return json(res, 403, { error: "Only a super administrator can view attendance contact reports." });
    try {
      const report = await loadAttendanceReport(sessionKey);
      return json(res, 200, report);
    } catch (error) {
      console.error("Attendance report retrieval failed:", error.status || "unknown");
      return json(res, 500, { error: "Unable to retrieve this session attendance report right now." });
    }
  }
  if (term.length < 2) return json(res, 200, { attendees: [] });
  try {
    const attendees = await searchAttendees(sessionKey, term);
    return json(res, 200, { attendees });
  } catch (error) {
    console.error("Event check-in search failed:", error.status || "unknown");
    return json(res, 500, { error: "Unable to search registrations right now." });
  }
};
