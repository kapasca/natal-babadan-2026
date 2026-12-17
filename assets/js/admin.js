const APP_CONFIG = window.NATAL_BABADAN_CONFIG;
const sb = window.supabase.createClient(APP_CONFIG.supabaseUrl, APP_CONFIG.supabaseKey);
const JADWAL_META = Object.fromEntries(
  APP_CONFIG.sessions.map(({ id, shortLabel, fullLabel }) => [id, { shortLabel, fullLabel }])
);
const WILAYAH_MASTER = APP_CONFIG.wilayah;

let rawRows = [];
let enrichedRows = [];
let realtimeChannel = null;
let sortState = { key: "created_at", dir: "desc" };
let isLoadingData = false;
let manualSyncRequested = false;
let hasCompleteDataSnapshot = false;
let reloadAfterCurrentLoad = false;
let realtimeRefreshTimer = null;
const ADMIN_PAGE_SIZE = 500;
const REALTIME_REFRESH_DELAY_MS = 3000;
const SYNC_STATUS_MIN_VISIBLE_MS = 2700;
const ADMIN_SELECT_COLUMNS = [
  "id",
  "created_at",
  "status_kehadiran",
  "nama_perwakilan",
  "wilayah",
  "lingkungan",
  "jadwal_misa",
  "jadwal_malam_natal",
  "jadwal_hari_raya",
  "status_jadwal",
  "jumlah_orang",
  "motor_unit",
  "mobil_kecil_unit",
  "mobil_besar_unit",
  "angkot_online_unit",
  "jalan_kaki_unit",
  "transportasi_lain_jenis",
  "transportasi_lain_unit",
  "kebutuhan_khusus",
  "kebutuhan_khusus_lain",
  "alasan_tidak_hadir",
  "alasan_tidak_hadir_lain",
  "komuni_di_rumah"
].join(",");

const filterJadwalEl = document.getElementById("filter-jadwal");
const filterWilayahEl = document.getElementById("filter-wilayah");
const filterLingkunganEl = document.getElementById("filter-lingkungan");
const adminLiveStatus = document.getElementById("admin-live-status");
const adminLiveClock = document.getElementById("admin-live-clock");
const syncButton = document.getElementById("refresh-btn");
const adminNavbar = document.querySelector(".admin-navbar");
const adminMenuToggle = document.getElementById("admin-menu-toggle");

function setAdminMenuOpen(isOpen) {
  adminNavbar.classList.toggle("menu-open", isOpen);
  adminMenuToggle.setAttribute("aria-expanded", String(isOpen));
  adminMenuToggle.setAttribute("aria-label", isOpen ? "Tutup menu tindakan" : "Buka menu tindakan");
}

adminMenuToggle.addEventListener("click", () => {
  setAdminMenuOpen(!adminNavbar.classList.contains("menu-open"));
});

adminNavbar.querySelector(".topbar-actions").addEventListener("click", (event) => {
  const actionButton = event.target instanceof Element ? event.target.closest("button") : null;
  if (actionButton?.id === "refresh-btn" && isLoadingData) return;
  if (actionButton) setAdminMenuOpen(false);
});

document.addEventListener("click", (event) => {
  if (!adminNavbar.contains(event.target)) setAdminMenuOpen(false);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setAdminMenuOpen(false);
});

document.getElementById("view-detail-btn").addEventListener("click", () => {
  document.getElementById("detail-section").scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "start"
  });
});

function updateAdminLiveClock() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  adminLiveClock.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

updateAdminLiveClock();
setInterval(updateAdminLiveClock, 1000);

Object.entries(JADWAL_META).forEach(([id, meta]) => {
  const opt = document.createElement("option");
  opt.value = id;
  opt.textContent = meta.fullLabel;
  filterJadwalEl.appendChild(opt);
});

Object.keys(WILAYAH_MASTER).forEach((w) => {
  const opt = document.createElement("option");
  opt.value = w;
  opt.textContent = w;
  filterWilayahEl.appendChild(opt);
});

function populateLingkunganFilter(selectedWilayah) {
  filterLingkunganEl.innerHTML = '<option value="">Semua Lingkungan</option>';
  const list =
    selectedWilayah && WILAYAH_MASTER[selectedWilayah] ? WILAYAH_MASTER[selectedWilayah] : Array.from(new Set(Object.values(WILAYAH_MASTER).flat())).sort((a, b) => a.localeCompare(b, "id"));

  list.forEach((ling) => {
    const opt = document.createElement("option");
    opt.value = ling;
    opt.textContent = ling;
    filterLingkunganEl.appendChild(opt);
  });
}

populateLingkunganFilter("");

filterWilayahEl.addEventListener("change", () => {
  populateLingkunganFilter(filterWilayahEl.value);
  renderDetailTable();
});

const loginView = document.getElementById("login-view");
const dashboardView = document.getElementById("dashboard-view");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.style.display = "none";
  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;
  const btn = document.getElementById("login-btn");

  btn.disabled = true;
  btn.textContent = "Memeriksa akun...";
  const { error } = await sb.auth.signInWithPassword({ email, password });
  btn.disabled = false;
  btn.textContent = "Masuk ke Dashboard";

  if (error) {
    loginError.textContent = "Login gagal: " + error.message;
    loginError.style.display = "block";
  }
});

document.getElementById("logout-btn").addEventListener("click", async () => {
  await sb.auth.signOut();
});

sb.auth.onAuthStateChange(async (_event, session) => {
  if (session && session.user) {
    loginView.style.display = "none";
    dashboardView.style.display = "block";
    subscribeRealtime();
    await loadAllData();
  } else {
    dashboardView.style.display = "none";
    loginView.style.display = "block";
    if (realtimeRefreshTimer !== null) {
      clearTimeout(realtimeRefreshTimer);
      realtimeRefreshTimer = null;
    }
    reloadAfterCurrentLoad = false;
    if (realtimeChannel) {
      sb.removeChannel(realtimeChannel);
      realtimeChannel = null;
    }
  }
});

async function loadAllData() {
  if (realtimeRefreshTimer !== null) {
    clearTimeout(realtimeRefreshTimer);
    realtimeRefreshTimer = null;
  }

  if (isLoadingData) {
    reloadAfterCurrentLoad = true;
    return;
  }

  isLoadingData = true;
  hasCompleteDataSnapshot = false;
  const isManualSync = manualSyncRequested;
  const syncStartedAt = Date.now();
  adminLiveStatus.textContent = "";
  adminLiveStatus.classList.add("is-syncing");
  adminLiveStatus.classList.remove("live-status-error");
  adminLiveStatus.setAttribute("aria-label", "Menyinkronkan data dashboard");
  adminLiveStatus.title = "Mengambil dan menyinkronkan semua data...";
  const loadedRows = [];
  let offset = 0;
  let hasLoadError = false;

  try {
    while (true) {
      const { data, error } = await sb
        .from("kehadiran_misa_natal")
        .select(ADMIN_SELECT_COLUMNS)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + ADMIN_PAGE_SIZE - 1);

      if (error) throw error;
      if (!data || data.length === 0) break;

      loadedRows.push(...data);
      offset += data.length;
    }

    rawRows = loadedRows;
    hasCompleteDataSnapshot = true;
    enrichAndRender();
  } catch (err) {
    hasLoadError = true;
    hasCompleteDataSnapshot = false;
    console.error("Gagal memuat data dashboard:", err);
    alert("Gagal mengambil data: " + err.message);
  } finally {
    if (isManualSync) {
      const remainingButtonTime = 2000 - (Date.now() - syncStartedAt);
      if (remainingButtonTime > 0) {
        await new Promise((resolve) => setTimeout(resolve, remainingButtonTime));
      }
      if (!reloadAfterCurrentLoad) {
        syncButton.classList.remove("is-syncing");
        syncButton.setAttribute("aria-busy", "false");
        manualSyncRequested = false;
      }
    }

    const remainingVisibleTime = SYNC_STATUS_MIN_VISIBLE_MS - (Date.now() - syncStartedAt);
    if (remainingVisibleTime > 0) {
      await new Promise((resolve) => setTimeout(resolve, remainingVisibleTime));
    }

    adminLiveStatus.classList.remove("is-syncing");
    adminLiveStatus.classList.toggle("live-status-error", hasLoadError);
    if (hasLoadError) {
      adminLiveStatus.textContent = "";
      adminLiveStatus.setAttribute("aria-label", "Gagal menyinkronkan data dashboard");
      adminLiveStatus.title = "Sinkronisasi gagal. Periksa koneksi, lalu coba refresh.";
    } else {
      adminLiveStatus.removeAttribute("aria-label");
      adminLiveStatus.textContent = "LIVE";
      adminLiveStatus.title = `Data berhasil disinkronkan pukul ${adminLiveClock.textContent}`;
    }

    isLoadingData = false;
    if (adminNavbar.classList.contains("menu-open")) setAdminMenuOpen(false);
    if (reloadAfterCurrentLoad) {
      reloadAfterCurrentLoad = false;
      scheduleRealtimeRefresh();
    }
  }
}

function scheduleRealtimeRefresh() {
  if (realtimeRefreshTimer !== null) return;
  realtimeRefreshTimer = setTimeout(() => {
    realtimeRefreshTimer = null;
    if (isLoadingData) {
      reloadAfterCurrentLoad = true;
      return;
    }
    loadAllData();
  }, REALTIME_REFRESH_DELAY_MS);
}

function subscribeRealtime() {
  if (realtimeChannel) sb.removeChannel(realtimeChannel);
  realtimeChannel = sb
    .channel("admin-kehadiran-babadan")
    .on("postgres_changes", { event: "*", schema: "public", table: "kehadiran_misa_natal" }, () => scheduleRealtimeRefresh())
    .subscribe();
}

function isAbsentRow(row) {
  return row.status_kehadiran === "tidak_bisa_ikut";
}

function getSelectedSessions(row) {
  if (isAbsentRow(row)) return [];
  const malam = Array.isArray(row.jadwal_malam_natal) ? row.jadwal_malam_natal : [];
  const raya = Array.isArray(row.jadwal_hari_raya) ? row.jadwal_hari_raya : [];
  const merged = [...malam, ...raya].filter((s) => JADWAL_META[s]);
  if (merged.length > 0) return Array.from(new Set(merged));
  return JADWAL_META[row.jadwal_misa] ? [row.jadwal_misa] : [];
}

function normalizeKey(row) {
  const cleanName = (row.nama_perwakilan || "").toLowerCase().replace(/\s+/g, " ").trim();
  const cleanWilayah = (row.wilayah || "").toLowerCase().replace(/\s+/g, " ").trim();
  const cleanLingkungan = (row.lingkungan || "").toLowerCase().replace(/\s+/g, " ").trim();
  const mode = isAbsentRow(row) ? "tidak_bisa_ikut" : "akan_hadir";
  const sesiKey = getSelectedSessions(row).sort().join(",");
  return `${cleanName}|${cleanWilayah}|${cleanLingkungan}|${mode}|${sesiKey}|${row.jumlah_orang}`;
}

function formatTransportText(row) {
  if (isAbsentRow(row)) return "-";
  const parts = [];
  if (row.motor_unit > 0) parts.push(`${row.motor_unit} Motor`);
  if (row.mobil_kecil_unit > 0) parts.push(`${row.mobil_kecil_unit} Mobil kecil`);
  if (row.mobil_besar_unit > 0) parts.push(`${row.mobil_besar_unit} Mobil besar`);
  if (row.angkot_online_unit > 0) parts.push(`${row.angkot_online_unit} Drop Off`);
  if (row.jalan_kaki_unit > 0) parts.push(`${row.jalan_kaki_unit} Jalan kaki`);
  if (row.transportasi_lain_unit > 0) {
    parts.push(`${row.transportasi_lain_unit} ${row.transportasi_lain_jenis || "Lain-lain"}`);
  }
  return parts.length ? parts.join(", ") : "-";
}

function formatKebutuhanText(row) {
  const list = Array.isArray(row.kebutuhan_khusus) ? [...row.kebutuhan_khusus] : [];
  if (row.kebutuhan_khusus_lain) list.push(row.kebutuhan_khusus_lain);
  return list;
}

function formatAlasanTidakHadir(row) {
  const list = Array.isArray(row.alasan_tidak_hadir) ? [...row.alasan_tidak_hadir] : [];
  if (row.alasan_tidak_hadir_lain) list.push(row.alasan_tidak_hadir_lain);
  return list;
}

function enrichAndRender() {
  const freq = {};
  rawRows.forEach((r) => {
    const k = normalizeKey(r);
    freq[k] = (freq[k] || 0) + 1;
  });

  enrichedRows = rawRows.map((r) => {
    const absent = isAbsentRow(r);
    const sessions = getSelectedSessions(r);
    const kebList = formatKebutuhanText(r);
    const alasanList = formatAlasanTidakHadir(r);
    const komuniRumah = Boolean(r.komuni_di_rumah);
    const isSituasional = !absent && r.status_jadwal === "situasional";
    const isSuspectDup = freq[normalizeKey(r)] > 1;

    const sessionsOrAlasanText = absent
      ? alasanList.length
        ? `Tidak ikut: ${alasanList.join(", ")}`
        : "Tidak bisa ikut"
      : sessions.map((id) => JADWAL_META[id]?.shortLabel || id).join(", ") || "-";

    const kebOrKomuniText = absent ? (komuniRumah ? "Mengharapkan komuni di rumah" : "-") : kebList.length ? kebList.join(", ") : "-";

    const statusParts = [];
    if (isSuspectDup) statusParts.push("Dugaan Duplikat");
    if (absent) {
      statusParts.push("Tidak Bisa Ikut");
      if (komuniRumah) statusParts.push("Komuni di Rumah");
    } else {
      statusParts.push(isSituasional ? "Belum Yakin / Situasional" : "Sudah Pasti");
    }

    return {
      ...r,
      isAbsent: absent,
      komuniRumah,
      alasanList,
      sessions,
      sessionsText: sessionsOrAlasanText,
      wilayah_lingkungan: `${r.wilayah || ""} — ${r.lingkungan || ""}`,
      isSituasional,
      isSuspectDup,
      statusSort: statusParts.join(" | "),
      transportText: formatTransportText(r),
      kebutuhanList: kebList,
      kebutuhanText: kebOrKomuniText
    };
  });

  renderKPIs();
  renderJadwalAndParkirTables();
  renderWilayahGrid();
  updateSortIndicators();
  renderDetailTable();
}

function renderKPIs() {
  const hadirRows = enrichedRows.filter((r) => !r.isAbsent);

  const perSesi = {
    "2026-12-24_17:00": { umat: 0, entries: 0 },
    "2026-12-24_20:00": { umat: 0, entries: 0 },
    "2026-12-25_07:00": { umat: 0, entries: 0 },
    "2026-12-25_09:00": { umat: 0, entries: 0 }
  };

  hadirRows.forEach((r) => {
    r.sessions.forEach((sesiId) => {
      if (!perSesi[sesiId]) return;
      perSesi[sesiId].umat += Number(r.jumlah_orang || 0);
      perSesi[sesiId].entries += 1;
    });
  });

  const setCard = (prefix, umat, entries) => {
    document.getElementById(`${prefix}-umat`).textContent = `${Number(umat || 0).toLocaleString("id-ID")} umat`;
    document.getElementById(`${prefix}-entries`).textContent = `(${Number(entries || 0).toLocaleString("id-ID")} entri)`;
  };

  setCard("kpi-malam-1700", perSesi["2026-12-24_17:00"].umat, perSesi["2026-12-24_17:00"].entries);
  setCard("kpi-malam-2000", perSesi["2026-12-24_20:00"].umat, perSesi["2026-12-24_20:00"].entries);
  setCard("kpi-raya-0700", perSesi["2026-12-25_07:00"].umat, perSesi["2026-12-25_07:00"].entries);
  setCard("kpi-raya-0900", perSesi["2026-12-25_09:00"].umat, perSesi["2026-12-25_09:00"].entries);

  const totalMalamUmat = perSesi["2026-12-24_17:00"].umat + perSesi["2026-12-24_20:00"].umat;
  const totalMalamEntries = perSesi["2026-12-24_17:00"].entries + perSesi["2026-12-24_20:00"].entries;
  setCard("kpi-total-malam", totalMalamUmat, totalMalamEntries);

  const totalRayaUmat = perSesi["2026-12-25_07:00"].umat + perSesi["2026-12-25_09:00"].umat;
  const totalRayaEntries = perSesi["2026-12-25_07:00"].entries + perSesi["2026-12-25_09:00"].entries;
  setCard("kpi-total-raya", totalRayaUmat, totalRayaEntries);
}

function renderJadwalAndParkirTables() {
  const stats = {};
  Object.keys(JADWAL_META).forEach((id) => {
    stats[id] = {
      rombongan: 0,
      umat: 0,
      kursiRoda: 0,
      alatBantu: 0,
      stroller: 0,
      lansia: 0,
      pendengaran: 0,
      hamil: 0,
      kebLain: 0,
      motor: 0,
      mobilKecil: 0,
      mobilBesar: 0,
      angkotOnline: 0,
      jalanKaki: 0,
      transLain: 0
    };
  });

  enrichedRows
    .filter((r) => !r.isAbsent)
    .forEach((r) => {
      const kebs = Array.isArray(r.kebutuhan_khusus) ? r.kebutuhan_khusus : [];
      r.sessions.forEach((sesiId) => {
        const s = stats[sesiId];
        if (!s) return;
        s.rombongan += 1;
        s.umat += Number(r.jumlah_orang || 0);
        if (kebs.includes("Membawa kursi roda") || kebs.includes("Kursi roda")) s.kursiRoda += 1;
        if (kebs.includes("Membawa alat bantu jalan") || kebs.includes("Alat bantu jalan")) s.alatBantu += 1;
        if (kebs.includes("Membawa stroller / bayi") || kebs.includes("Stroller / Bayi")) s.stroller += 1;
        if (kebs.includes("Lansia butuh akses dekat pintu")) s.lansia += 1;
        if (kebs.includes("Gangguan pendengaran")) s.pendengaran += 1;
        if (kebs.includes("Ibu hamil / menyusui")) s.hamil += 1;
        if (r.kebutuhan_khusus_lain) s.kebLain += 1;

        s.motor += Number(r.motor_unit || 0);
        s.mobilKecil += Number(r.mobil_kecil_unit || 0);
        s.mobilBesar += Number(r.mobil_besar_unit || 0);
        s.angkotOnline += Number(r.angkot_online_unit || 0);
        s.jalanKaki += Number(r.jalan_kaki_unit || 0);
        s.transLain += Number(r.transportasi_lain_unit || 0);
      });
    });

  let jadwalHtml = "";
  let sumTot = { rombongan: 0, umat: 0, kursiRoda: 0, alatBantu: 0, stroller: 0, lansia: 0, pendengaran: 0, hamil: 0, kebLain: 0 };

  Object.entries(JADWAL_META).forEach(([id, meta]) => {
    const s = stats[id];
    sumTot.rombongan += s.rombongan;
    sumTot.umat += s.umat;
    sumTot.kursiRoda += s.kursiRoda;
    sumTot.alatBantu += s.alatBantu;
    sumTot.stroller += s.stroller;
    sumTot.lansia += s.lansia;
    sumTot.pendengaran += s.pendengaran;
    sumTot.hamil += s.hamil;
    sumTot.kebLain += s.kebLain;

    jadwalHtml += `
    <tr>
      <td><strong>${escapeHtml(meta.fullLabel)}</strong></td>
      <td class="num">${s.rombongan.toLocaleString("id-ID")}</td>
      <td class="num"><strong>${s.umat.toLocaleString("id-ID")}</strong></td>
      <td class="num">${s.kursiRoda}</td>
      <td class="num">${s.alatBantu}</td>
      <td class="num">${s.stroller}</td>
      <td class="num">${s.lansia}</td>
      <td class="num">${s.pendengaran}</td>
      <td class="num">${s.hamil}</td>
      <td class="num">${s.kebLain}</td>
    </tr>
  `;
  });

  jadwalHtml += `
  <tr class="total-row">
    <td>Jumlah Kumulatif Per Sesi</td>
    <td class="num">${sumTot.rombongan.toLocaleString("id-ID")}</td>
    <td class="num">${sumTot.umat.toLocaleString("id-ID")}</td>
    <td class="num">${sumTot.kursiRoda}</td>
    <td class="num">${sumTot.alatBantu}</td>
    <td class="num">${sumTot.stroller}</td>
    <td class="num">${sumTot.lansia}</td>
    <td class="num">${sumTot.pendengaran}</td>
    <td class="num">${sumTot.hamil}</td>
    <td class="num">${sumTot.kebLain}</td>
  </tr>
`;
  document.getElementById("jadwal-rekap-body").innerHTML = jadwalHtml;

  let parkirHtml = "";
  let pTot = { motor: 0, mobilKecil: 0, mobilBesar: 0, angkotOnline: 0, jalanKaki: 0, transLain: 0, all: 0 };

  Object.entries(JADWAL_META).forEach(([id, meta]) => {
    const s = stats[id];
    const rowVehicles = s.motor + s.mobilKecil + s.mobilBesar + s.angkotOnline + s.transLain;
    pTot.motor += s.motor;
    pTot.mobilKecil += s.mobilKecil;
    pTot.mobilBesar += s.mobilBesar;
    pTot.angkotOnline += s.angkotOnline;
    pTot.jalanKaki += s.jalanKaki;
    pTot.transLain += s.transLain;
    pTot.all += rowVehicles;

    parkirHtml += `
    <tr>
      <td><strong>${escapeHtml(meta.fullLabel)}</strong></td>
      <td class="num">${s.motor.toLocaleString("id-ID")}</td>
      <td class="num">${s.mobilKecil.toLocaleString("id-ID")}</td>
      <td class="num">${s.mobilBesar.toLocaleString("id-ID")}</td>
      <td class="num">${s.angkotOnline.toLocaleString("id-ID")}</td>
      <td class="num">${s.jalanKaki.toLocaleString("id-ID")}</td>
      <td class="num">${s.transLain.toLocaleString("id-ID")}</td>
      <td class="num"><strong>${rowVehicles.toLocaleString("id-ID")}</strong></td>
    </tr>
  `;
  });

  parkirHtml += `
  <tr class="total-row">
    <td>Total Kendaraan Per Sesi</td>
    <td class="num">${pTot.motor.toLocaleString("id-ID")}</td>
    <td class="num">${pTot.mobilKecil.toLocaleString("id-ID")}</td>
    <td class="num">${pTot.mobilBesar.toLocaleString("id-ID")}</td>
    <td class="num">${pTot.angkotOnline.toLocaleString("id-ID")}</td>
    <td class="num">${pTot.jalanKaki.toLocaleString("id-ID")}</td>
    <td class="num">${pTot.transLain.toLocaleString("id-ID")}</td>
    <td class="num">${pTot.all.toLocaleString("id-ID")}</td>
  </tr>
`;
  document.getElementById("parkir-rekap-body").innerHTML = parkirHtml;
}

function renderWilayahGrid() {
  const wMap = {};
  Object.entries(WILAYAH_MASTER).forEach(([w, lings]) => {
    wMap[w] = { umat: 0, entries: 0, absentUmat: 0, absentEntries: 0, lings: {} };
    lings.forEach((l) => {
      wMap[w].lings[l] = { umat: 0, entries: 0, absentUmat: 0, absentEntries: 0 };
    });
  });

  enrichedRows.forEach((r) => {
    const w = r.wilayah || "Lainnya";
    const l = r.lingkungan || "Lainnya";
    if (!wMap[w]) wMap[w] = { umat: 0, entries: 0, absentUmat: 0, absentEntries: 0, lings: {} };
    if (!wMap[w].lings[l]) wMap[w].lings[l] = { umat: 0, entries: 0, absentUmat: 0, absentEntries: 0 };

    if (r.isAbsent) {
      wMap[w].absentUmat += Number(r.jumlah_orang || 0);
      wMap[w].absentEntries += 1;
      wMap[w].lings[l].absentUmat += Number(r.jumlah_orang || 0);
      wMap[w].lings[l].absentEntries += 1;
    } else {
      wMap[w].umat += Number(r.jumlah_orang || 0);
      wMap[w].entries += 1;
      wMap[w].lings[l].umat += Number(r.jumlah_orang || 0);
      wMap[w].lings[l].entries += 1;
    }
  });

  document.getElementById("wilayah-grid").innerHTML = Object.entries(wMap)
    .map(([wName, wData]) => {
      const lingRows = Object.entries(wData.lings)
        .map(([lName, lData]) => {
          const absentNote = lData.absentEntries > 0 ? ` • Tidak hadir: ${lData.absentUmat} umat (${lData.absentEntries} entri)` : "";
          return `
      <div class="ling-row">
        <span>${escapeHtml(lName)}</span>
        <strong>${lData.umat} hadir (${lData.entries} entri)${absentNote}</strong>
      </div>
    `;
        })
        .join("");

      const wAbsentNote = wData.absentEntries > 0 ? ` • Tidak hadir: ${wData.absentUmat} umat (${wData.absentEntries} entri)` : "";
      return `
    <div class="wilayah-box">
      <div class="wilayah-top">
        <span>${escapeHtml(wName)}</span>
        <span>${wData.umat.toLocaleString("id-ID")} hadir (${wData.entries.toLocaleString("id-ID")} entri)${wAbsentNote}</span>
      </div>
      <div class="ling-list">${lingRows}</div>
    </div>
  `;
    })
    .join("");
}

function getFilteredRows() {
  const q = document.getElementById("search-input").value.trim().toLowerCase();
  const fJadwal = filterJadwalEl.value;
  const fWilayah = filterWilayahEl.value;
  const fLingkungan = filterLingkunganEl.value;
  const fStatus = document.getElementById("filter-status").value;

  const filtered = enrichedRows.filter((r) => {
    if (fJadwal && (r.isAbsent || !r.sessions.includes(fJadwal))) return false;
    if (fWilayah && r.wilayah !== fWilayah) return false;
    if (fLingkungan && r.lingkungan !== fLingkungan) return false;
    if (fStatus === "hadir" && r.isAbsent) return false;
    if (fStatus === "pasti" && (r.isAbsent || r.isSituasional)) return false;
    if (fStatus === "situasional" && (r.isAbsent || !r.isSituasional)) return false;
    if (fStatus === "tidak_hadir" && !r.isAbsent) return false;
    if (fStatus === "komuni_rumah" && !r.komuniRumah) return false;
    if (fStatus === "needs" && (r.isAbsent || r.kebutuhanList.length === 0)) return false;
    if (fStatus === "dup" && !r.isSuspectDup) return false;
    if (q) {
      const hay = `${r.nama_perwakilan} ${r.wilayah} ${r.lingkungan} ${r.sessionsText} ${r.statusSort} ${r.transportText} ${r.kebutuhanText}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    const k = sortState.key;
    let va = a[k];
    let vb = b[k];

    if (k === "created_at") {
      va = new Date(va || 0).getTime();
      vb = new Date(vb || 0).getTime();
    } else if (k === "jumlah_orang") {
      va = Number(va || 0);
      vb = Number(vb || 0);
    } else {
      va = String(va ?? "").toLowerCase();
      vb = String(vb ?? "").toLowerCase();
    }

    if (va < vb) return sortState.dir === "asc" ? -1 : 1;
    if (va > vb) return sortState.dir === "asc" ? 1 : -1;
    return 0;
  });
}

function updateSortIndicators() {
  document.querySelectorAll(".sort-ind").forEach((el) => {
    el.textContent = "";
  });
  const activeEl = document.getElementById(`sort-ind-${sortState.key}`);
  if (activeEl) activeEl.textContent = sortState.dir === "asc" ? "▲" : "▼";
}

document.querySelectorAll("th.sortable").forEach((th) => {
  th.addEventListener("click", () => {
    const key = th.getAttribute("data-sort");
    if (sortState.key === key) {
      sortState.dir = sortState.dir === "asc" ? "desc" : "asc";
    } else {
      sortState.key = key;
      sortState.dir = key === "jumlah_orang" || key === "created_at" ? "desc" : "asc";
    }
    updateSortIndicators();
    renderDetailTable();
  });
});

function truncateTableText(value, maxLength = 25) {
  const text = String(value ?? "");
  const characters = Array.from(text);
  return characters.length > maxLength ? `${characters.slice(0, maxLength).join("")}...` : text;
}

function renderDetailTable() {
  const rows = getFilteredRows();
  const tbody = document.getElementById("detail-table-body");
  const summaryStatsEl = document.getElementById("filter-summary-stats");

  const totalEntries = rows.length;
  const totalUmatHadir = rows.filter((r) => !r.isAbsent).reduce((sum, r) => sum + Number(r.jumlah_orang || 0), 0);
  const totalUmatAbsent = rows.filter((r) => r.isAbsent).reduce((sum, r) => sum + Number(r.jumlah_orang || 0), 0);
  const totalKomuniEntries = rows.filter((r) => r.komuniRumah).length;
  const totalVehicleUnits = rows
    .filter((r) => !r.isAbsent)
    .reduce(
      (sum, r) => sum + Number(r.motor_unit || 0) + Number(r.mobil_kecil_unit || 0) + Number(r.mobil_besar_unit || 0) + Number(r.angkot_online_unit || 0) + Number(r.transportasi_lain_unit || 0),
      0
    );
  const totalWalkingGroups = rows.filter((r) => !r.isAbsent).reduce((sum, r) => sum + Number(r.jalan_kaki_unit || 0), 0);

  if (summaryStatsEl) {
    summaryStatsEl.innerHTML = `
    <span><strong>${totalEntries.toLocaleString("id-ID")}</strong> Entri / Rombongan</span>
    <span><strong>${totalUmatHadir.toLocaleString("id-ID")}</strong> Umat Hadir</span>
    <span><strong>${totalUmatAbsent.toLocaleString("id-ID")}</strong> Tidak Hadir</span>
    <span><strong>${totalKomuniEntries.toLocaleString("id-ID")}</strong> Entri Komuni Rumah</span>
    <span><strong>${totalVehicleUnits.toLocaleString("id-ID")}</strong> Unit Kendaraan</span>
    <span><strong>${totalWalkingGroups.toLocaleString("id-ID")}</strong> Kelompok Jalan Kaki</span>
  `;
  }

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="9" title="Tidak ada data yang cocok dengan filter." style="text-align:center; padding:20px; color:#5A645F;">Tidak ada data yang cocok dengan filter.</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map((r) => {
      const dt = new Date(r.created_at);
      const timeStr = isNaN(dt.getTime()) ? "-" : dt.toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
      const timeTooltip = isNaN(dt.getTime()) ? "-" : dt.toLocaleString("id-ID");
      const fullName = String(r.nama_perwakilan ?? "");
      const fullWilayah = String(r.wilayah ?? "");
      const fullLingkungan = String(r.lingkungan ?? "");
      const fullLocation = `${fullWilayah} — ${fullLingkungan}`;
      const wilayahDisplay = fullWilayah.replace(/\bWilayah\b/g, "Wil.");
      const lingkunganDisplay = fullLingkungan.replace(/\bLingkungan\b/g, "Lgk.");
      const scheduleTooltip = r.isAbsent
        ? r.sessionsText
        : r.sessions.map((id) => JADWAL_META[id]?.fullLabel || id).join("; ") || "-";
      const numberText = String(r.jumlah_orang ?? "-");
      const transportText = String(r.transportText ?? "");
      const fullNeedsText = String(r.kebutuhanText ?? "");

      let statusBadge = "";
      if (r.isAbsent) {
        statusBadge = '<span class="badge-absent">Tidak Bisa Ikut</span>';
        if (r.komuniRumah) {
          statusBadge += ' <span class="badge-komuni">Komuni di Rumah</span>';
        }
      } else {
        statusBadge = r.isSituasional ? '<span class="badge-situasional">Belum Yakin / Situasional</span>' : '<span class="badge-ok">Sudah Pasti</span>';
      }
      const dupBadge = r.isSuspectDup ? ' <span class="badge-dup">Dugaan Duplikat</span>' : "";
      const scheduleText = r.isAbsent
        ? r.sessionsText
        : r.sessions
            .map((id) => (JADWAL_META[id]?.shortLabel || id).replace(/\s•\s/g, ", "))
            .join("\u00a0\u00a0•\u00a0\u00a0") || "-";
      const statusTooltipParts = [
        r.isAbsent ? "Tidak Bisa Ikut" : r.isSituasional ? "Belum Yakin / Situasional" : "Sudah Pasti"
      ];
      if (r.komuniRumah) statusTooltipParts.push("Komuni di Rumah");
      if (r.isSuspectDup) statusTooltipParts.push("Dugaan Duplikat");
      const statusTooltip = statusTooltipParts.join("; ");

      return `
    <tr>
      <td title="${escapeHtml(timeTooltip)}">${escapeHtml(timeStr)}</td>
      <td title="${escapeHtml(fullName)}"><strong>${escapeHtml(truncateTableText(fullName))}</strong></td>
      <td title="${escapeHtml(fullLocation)}">${escapeHtml(wilayahDisplay)} — ${escapeHtml(lingkunganDisplay)}</td>
      <td title="${escapeHtml(scheduleTooltip)}">${escapeHtml(scheduleText)}</td>
      <td class="num num-center" title="${escapeHtml(numberText)}"><strong>${escapeHtml(numberText)}</strong></td>
      <td title="${escapeHtml(transportText)}">${escapeHtml(transportText)}</td>
      <td title="${escapeHtml(statusTooltip)}">${statusBadge}${dupBadge}</td>
      <td title="${escapeHtml(fullNeedsText)}">${escapeHtml(truncateTableText(fullNeedsText))}</td>
      <td title="Hapus">
        <button type="button" class="btn btn-danger-sm" title="Hapus" onclick="deleteSingleRow('${r.id}')">Hapus</button>
      </td>
    </tr>
  `;
    })
    .join("");
}

window.deleteSingleRow = async function (id) {
  if (!confirm("Hapus 1 baris data ini secara permanen?")) return;
  const { error } = await sb.from("kehadiran_misa_natal").delete().eq("id", id);
  if (error) {
    alert("Gagal menghapus: " + error.message);
    return;
  }
  await loadAllData();
};

const resetScopeEl = document.getElementById("reset-scope");
const resetPhraseEl = document.getElementById("reset-phrase");
const resetAckEl = document.getElementById("reset-ack");
const executeResetBtn = document.getElementById("execute-reset-btn");

function evaluateResetButton() {
  const phraseOk = resetPhraseEl.value.trim() === "RESET BABADAN";
  const ackOk = resetAckEl.checked;
  executeResetBtn.disabled = !(phraseOk && ackOk);
}

resetPhraseEl.addEventListener("input", evaluateResetButton);
resetAckEl.addEventListener("change", evaluateResetButton);

executeResetBtn.addEventListener("click", async () => {
  if (resetPhraseEl.value.trim() !== "RESET BABADAN" || !resetAckEl.checked) return;
  if (isLoadingData || !hasCompleteDataSnapshot) {
    alert("Data dashboard belum berhasil dimuat sepenuhnya. Muat ulang data sebelum melakukan reset.");
    return;
  }

  const scope = resetScopeEl.value;
  const targetRows = scope === "all" ? rawRows : getFilteredRows();

  if (targetRows.length === 0) {
    alert("Tidak ada data pada cakupan reset yang dipilih.");
    return;
  }

  const labelScope = scope === "all" ? "SELURUH DATA" : "DATA TERFILTER";
  if (!confirm(`Konfirmasi akhir: hapus permanen ${targetRows.length} baris (${labelScope})?`)) return;

  executeResetBtn.disabled = true;
  executeResetBtn.textContent = "Menghapus...";

  let deletedRows = 0;
  try {
    if (scope === "all") {
      const { error } = await sb.from("kehadiran_misa_natal").delete().not("id", "is", null);
      if (error) throw error;
      deletedRows = targetRows.length;
    } else {
      const ids = targetRows.map((r) => r.id);
      const batchSize = 100;
      for (let offset = 0; offset < ids.length; offset += batchSize) {
        const batch = ids.slice(offset, offset + batchSize);
        const { error } = await sb.from("kehadiran_misa_natal").delete().in("id", batch);
        if (error) throw error;
        deletedRows += batch.length;
      }
    }

    resetPhraseEl.value = "";
    resetAckEl.checked = false;
    await loadAllData();
    alert(`Berhasil mereset ${deletedRows} baris data.`);
  } catch (err) {
    console.error("Gagal melakukan reset:", err);
    if (deletedRows > 0) {
      resetPhraseEl.value = "";
      resetAckEl.checked = false;
      await loadAllData();
      alert(`Reset berhenti; setidaknya ${deletedRows} dari ${targetRows.length} baris berhasil dihapus. Muat ulang data dan periksa sebelum mencoba kembali. Detail: ${err.message}`);
    } else {
      alert("Gagal melakukan reset: " + err.message);
    }
  } finally {
    executeResetBtn.textContent = "Eksekusi Reset";
    evaluateResetButton();
  }
});

syncButton.addEventListener("click", () => {
  manualSyncRequested = true;
  syncButton.classList.add("is-syncing");
  syncButton.setAttribute("aria-busy", "true");
  loadAllData();
});
document.getElementById("search-input").addEventListener("input", renderDetailTable);
filterJadwalEl.addEventListener("change", renderDetailTable);
filterLingkunganEl.addEventListener("change", renderDetailTable);
document.getElementById("filter-status").addEventListener("change", renderDetailTable);

document.getElementById("export-csv-btn").addEventListener("click", () => {
  const rows = getFilteredRows();
  const headers = [
    "Waktu Input",
    "Status Kehadiran",
    "Nama Perwakilan",
    "Wilayah",
    "Lingkungan",
    "Jadwal Misa Dipilih",
    "Kepastian Jadwal",
    "Alasan Tidak Hadir",
    "Komuni di Rumah",
    "Jumlah Orang",
    "Motor",
    "Mobil Kecil",
    "Mobil Besar",
    "Drop Off",
    "Jalan Kaki",
    "Transportasi Lain Jenis",
    "Transportasi Lain Unit",
    "Kebutuhan Khusus",
    "Kebutuhan Khusus Lain",
    "Dugaan Duplikat"
  ];

  const csvLines = [headers.map(csvCell).join(",")];
  rows.forEach((r) => {
    csvLines.push(
      [
        r.created_at,
        r.isAbsent ? "Tidak Bisa Ikut" : "Akan Hadir",
        r.nama_perwakilan,
        r.wilayah,
        r.lingkungan,
        r.isAbsent ? "" : r.sessionsText,
        r.isAbsent ? "" : r.isSituasional ? "Belum Yakin / Situasional" : "Sudah Pasti",
        r.isAbsent ? r.alasanList.join("; ") : "",
        r.komuniRumah ? "YA" : "TIDAK",
        r.jumlah_orang,
        r.motor_unit,
        r.mobil_kecil_unit,
        r.mobil_besar_unit,
        r.angkot_online_unit,
        r.jalan_kaki_unit,
        r.transportasi_lain_jenis || "",
        r.transportasi_lain_unit,
        (r.kebutuhan_khusus || []).join("; "),
        r.kebutuhan_khusus_lain || "",
        r.isSuspectDup ? "YA" : "TIDAK"
      ]
        .map(csvCell)
        .join(",")
    );
  });

  const blob = new Blob(["\uFEFF" + csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "rekap-misa-natal-babadan-2026.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

function csvCell(val) {
  const value = String(val ?? "");
  const safeValue = /^[\u0000-\u0020\uFEFF]*[=+\-@]/.test(value) ? `'${value}` : value;
  const s = safeValue.replace(/"/g, '""');
  return `"${s}"`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

