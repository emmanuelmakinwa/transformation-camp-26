(() => {
  const $ = (selector) => document.querySelector(selector);
  const rows = $("#rows");
  const status = $("#status");
  let attendees = [];
  let timer;
  let request = 0;
  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);
  const date = (value) => { const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleString(); };
  async function api(url, options) {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...options });
    if (response.status === 401) { location.replace("/admin/login"); throw new Error("Your admin session has expired."); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "The request could not be completed.");
    return data;
  }
  function render() {
    rows.innerHTML = attendees.map((person, index) => {
      const checked = person.checked_in;
      const statusHtml = checked
        ? '<strong>Checked in</strong><br><small>' + escape(date(person.checked_in_at)) + '</small>'
        : '<span>Not checked in</span>';
      const action = checked
        ? '<button type="button" class="button-secondary" disabled>Already checked in</button>'
        : '<button type="button" data-index="' + index + '">Check in</button>';
      return '<tr><td><strong>' + escape(person.name) + '</strong></td><td>' + (person.type === "minister" ? "Pastor / minister" : "General attendee") + '</td><td>' + escape(person.phone) + '</td><td>' + escape(person.reference) + '</td><td>' + statusHtml + '</td><td>' + action + '</td></tr>';
    }).join("");
    rows.querySelectorAll("button[data-index]").forEach((button) => button.addEventListener("click", () => checkIn(Number(button.dataset.index), button)));
  }
  async function search() {
    const current = ++request;
    const term = $("#search").value.trim();
    attendees = [];
    render();
    if (term.length < 2) { status.textContent = "Enter at least 2 characters to search registrations."; return; }
    status.textContent = "Searching both registration databases…";
    try {
      const query = new URLSearchParams({ session_key: $("#session").value, search: term });
      const data = await api("/api/admin-checkins?" + query);
      if (current !== request) return;
      attendees = data.attendees || [];
      render();
      status.textContent = attendees.length ? attendees.length + " matching registration(s). Select Check in to record attendance." : "No matching completed registrations were found.";
    } catch (error) {
      if (current !== request) return;
      status.textContent = error.message;
    }
  }
  async function checkIn(index, button) {
    const person = attendees[index];
    if (!person || person.checked_in) return;
    button.disabled = true;
    button.textContent = "Recording…";
    status.textContent = "Recording check-in…";
    try {
      const data = await api("/api/admin-checkins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_key: $("#session").value, attendee_type: person.type, attendee_id: person.id })
      });
      person.checked_in = true;
      person.checked_in_at = data.checkin.checked_in_at;
      person.checked_in_by = data.checkin.checked_in_by;
      render();
      loadReport();
      status.textContent = data.already_checked_in ? "This attendee was already checked in for this session." : "Check-in recorded successfully.";
    } catch (error) {
      button.disabled = false;
      button.textContent = "Check in";
      status.textContent = error.message;
    }
  }

  let reportAttendees = [];
  let reportTruncated = false;
  let reportRequest = 0;
  function visibleReportRows() {
    const term = $("#report-search").value.trim().toLowerCase();
    if (!term) return reportAttendees;
    return reportAttendees.filter((person) =>
      [person.name, person.email, person.phone, person.reference, person.type]
        .some((value) => String(value || "").toLowerCase().includes(term))
    );
  }
  function renderReport() {
    const filtered = visibleReportRows();
    $("#report-total").textContent = String(reportAttendees.length);
    $("#report-rows").innerHTML = filtered.map((person) =>
      "<tr><td><strong>" + escape(person.name) + "</strong></td>" +
      "<td>" + escape(person.type) + "</td>" +
      "<td>" + escape(person.email || "—") + "</td>" +
      "<td>" + escape(person.phone || "—") + "</td>" +
      "<td>" + escape(person.reference || "—") + "</td>" +
      "<td>" + escape(date(person.checked_in_at)) + "</td>" +
      "<td>" + escape(person.checked_in_by || "—") + "</td></tr>"
    ).join("");
    if (!filtered.length) {
      $("#report-rows").innerHTML = '<tr><td colspan="7">No attendance records match this filter.</td></tr>';
    }
    $("#export-report").disabled = filtered.length === 0 || reportTruncated;
  }
  async function loadReport() {
    const current = ++reportRequest;
    reportAttendees = [];
    reportTruncated = false;
    renderReport();
    $("#report-status").textContent = "Loading attendance records for this session…";
    try {
      const query = new URLSearchParams({ session_key: $("#session").value, report: "1" });
      const data = await api("/api/admin-checkins?" + query);
      if (current !== reportRequest) return;
      reportAttendees = Array.isArray(data.attendees) ? data.attendees : [];
      reportTruncated = Boolean(data.truncated);
      renderReport();
      $("#report-status").textContent = reportTruncated
        ? "Showing the first 5,000 records. Refine or request a paginated report before exporting the complete session."
        : reportAttendees.length
          ? reportAttendees.length + " attendee(s) checked in for this session."
          : "No one has been checked in for this session yet.";
    } catch (error) {
      if (current !== reportRequest) return;
      $("#report-status").textContent = error.message;
    }
  }
  function csvCell(value) {
    let text = String(value ?? "");
    if (/^[\s]*[=+@\-]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }
  function exportReport() {
    const people = visibleReportRows();
    if (!people.length) return;
    const columns = [
      ["Name", "name"], ["Registration type", "type"], ["Email", "email"],
      ["Phone", "phone"], ["Registration reference", "reference"],
      ["Checked in at", "checked_in_at"], ["Recorded by", "checked_in_by"]
    ];
    const lines = [
      columns.map(([label]) => csvCell(label)).join(","),
      ...people.map((person) => columns.map(([, key]) => csvCell(person[key])).join(","))
    ];
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "transformation-camp-" + $("#session").value + "-attendance.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }
  $("#report-search").addEventListener("input", renderReport);
  $("#export-report").addEventListener("click", exportReport);
  $("#search").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(search, 250); });
  $("#session").addEventListener("change", () => { clearTimeout(timer); search(); loadReport(); });
  $("#refresh").addEventListener("click", () => { search(); loadReport(); });
  $("#logout").addEventListener("click", async () => {
    try { await fetch("/api/admin-auth", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "logout" }) }); }
    finally { location.replace("/admin/login"); }
  });
  search();
  loadReport();
})();
