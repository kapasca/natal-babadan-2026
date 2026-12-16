const APP_CONFIG = window.NATAL_BABADAN_CONFIG;
const sb = window.supabase.createClient(APP_CONFIG.supabaseUrl, APP_CONFIG.supabaseKey);
const SESI_ORDER = APP_CONFIG.sessions;
const WILAYAH_DATA = APP_CONFIG.wilayah;
const TOTAL_PARISH_ENVIRONMENTS = Object.entries(WILAYAH_DATA)
  .filter(([wilayah]) => wilayah !== "Tamu / Luar Paroki")
  .reduce((total, [, lingkunganList]) => total + lingkunganList.length, 0);

let currentCounts = {};
SESI_ORDER.forEach((s) => {
  currentCounts[s.id] = { total_umat: 0, total_rombongan: 0 };
});
let hasLoadedRekap = false;
let currentSurveySummary = null;
let surveySummaryFetchInProgress = false;

let selectedAttendanceMode = null; // 'akan_hadir' | 'tidak_bisa_ikut'

const wilayahInput = document.getElementById("wilayah");
const lingkunganSelect = document.getElementById("lingkungan");

Object.entries(WILAYAH_DATA).forEach(([wilayah, lingkunganList]) => {
  const group = document.createElement("optgroup");
  group.label = wilayah;

  lingkunganList.forEach((lingkungan) => {
    const option = document.createElement("option");
    option.value = lingkungan;
    option.textContent = lingkungan;
    option.dataset.wilayah = wilayah;
    group.appendChild(option);
  });

  lingkunganSelect.appendChild(group);
});

lingkunganSelect.addEventListener("change", () => {
  const selectedOption = lingkunganSelect.selectedOptions[0];
  wilayahInput.value = selectedOption.dataset.wilayah || "";
});

// Percabangan AKAN HADIR vs TIDAK BISA IKUT
const btnAkanHadir = document.getElementById("btn-akan-hadir");
const btnTidakBisaIkut = document.getElementById("btn-tidak-bisa-ikut");
const sectionHadirWrapper = document.getElementById("section-hadir-wrapper");
const sectionTidakHadirWrapper = document.getElementById("section-tidak-hadir-wrapper");
const submitCardWrapper = document.getElementById("submit-card-wrapper");
const submitBtn = document.getElementById("submit-btn");

function setAttendanceMode(mode) {
  selectedAttendanceMode = mode;
  errorBanner.style.display = "none";

  btnAkanHadir.classList.toggle("active-hadir", mode === "akan_hadir");
  btnTidakBisaIkut.classList.toggle("active-tidak", mode === "tidak_bisa_ikut");

  if (mode === "akan_hadir") {
    sectionHadirWrapper.classList.remove("hidden-section");
    sectionTidakHadirWrapper.classList.add("hidden-section");
    submitCardWrapper.classList.remove("hidden-section");
    submitBtn.textContent = "Kirim Rencana Kehadiran";
  } else if (mode === "tidak_bisa_ikut") {
    sectionHadirWrapper.classList.add("hidden-section");
    sectionTidakHadirWrapper.classList.remove("hidden-section");
    submitCardWrapper.classList.remove("hidden-section");
    submitBtn.textContent = "Kirim Konfirmasi Berhalangan Hadir";
  } else {
    sectionHadirWrapper.classList.add("hidden-section");
    sectionTidakHadirWrapper.classList.add("hidden-section");
    submitCardWrapper.classList.add("hidden-section");
  }
}

btnAkanHadir.addEventListener("click", () => setAttendanceMode("akan_hadir"));
btnTidakBisaIkut.addEventListener("click", () => setAttendanceMode("tidak_bisa_ikut"));

// Toggle input alasan manual saat "Lainnya" dicentang
const alasanLainCheck = document.getElementById("alasan_lain_check");
const alasanLainWrap = document.getElementById("alasan_lain_wrap");
const alasanLainInput = document.getElementById("alasan_tidak_hadir_lain");

alasanLainCheck.addEventListener("change", () => {
  alasanLainWrap.style.display = alasanLainCheck.checked ? "block" : "none";
  if (alasanLainCheck.checked) alasanLainInput.focus();
});

document.querySelectorAll(".mass-option").forEach((option) => {
  option.addEventListener("change", () => {
    document.querySelectorAll(`input[name="${option.name}"]`).forEach((groupOption) => {
      groupOption.closest(".mass-check-card").classList.toggle("selected", groupOption.checked);
    });
  });
});

document.querySelectorAll('input[name="status_jadwal"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    document.querySelectorAll(".certainty-card").forEach((card) => {
      card.classList.toggle("selected", card.querySelector("input").checked);
    });
  });
});

const statsMalamEl = document.getElementById("stats-malam-natal");
const statsRayaEl = document.getElementById("stats-hari-raya");
const surveySummaryEl = document.getElementById("survey-summary");
const liveStripSection = document.getElementById("live-strip-section");
const liveFocusToggle = document.getElementById("live-focus-toggle");
const liveClock = document.getElementById("live-clock");
const liveStatus = document.getElementById("live-status");
let rekapFetchInProgress = false;
const SYNC_STATUS_MIN_VISIBLE_MS = 1500;

function updateLiveClock() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  liveClock.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

updateLiveClock();
setInterval(updateLiveClock, 1000);

function setLiveFocusMode(isFocused) {
  document.body.classList.toggle("focus-mode", isFocused);
  liveStripSection.classList.toggle("is-focused", isFocused);
  liveFocusToggle.setAttribute("aria-expanded", String(isFocused));
  const label = isFocused ? "Keluar dari mode fokus" : "Masuk ke mode fokus";
  liveFocusToggle.setAttribute("aria-label", label);
  liveFocusToggle.title = label;
  if (!isFocused) liveFocusToggle.focus();
}

liveFocusToggle.addEventListener("click", () => {
  setLiveFocusMode(!liveStripSection.classList.contains("is-focused"));
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && liveStripSection.classList.contains("is-focused")) {
    setLiveFocusMode(false);
  }
});

function renderCompactStats() {
  const buildCards = (groupName) =>
    SESI_ORDER.filter((s) => s.group === groupName)
      .map((s) => {
        const row = currentCounts[s.id] || { total_umat: 0, total_rombongan: 0 };
        const umat = hasLoadedRekap ? Number(row.total_umat || 0).toLocaleString("id-ID") : "—";
        const entries = hasLoadedRekap ? Number(row.total_rombongan || 0).toLocaleString("id-ID") : "—";
        return `
      <div class="compact-stat-row">
          <div class="compact-sesi">
            <span>${escapeHtml(s.massLabel)}</span>
            <span>${escapeHtml(s.timeText)}</span>
          </div>
          <div class="compact-stat-values">
            <span class="compact-val">${umat} umat</span>
            <span class="compact-count">(${entries} entri)</span>
          </div>
      </div>
    `;
      })
      .join("");

  statsMalamEl.innerHTML = buildCards("malam");
  statsRayaEl.innerHTML = buildCards("raya");
}

function renderSurveySummary() {
  if (!currentSurveySummary) return;

  surveySummaryEl.innerHTML = `<strong>${currentSurveySummary.totalEntries.toLocaleString("id-ID")}</strong> entri tersimpan dari <strong>${currentSurveySummary.environmentsRepresented.toLocaleString("id-ID")}</strong> lingkungan.`;
  surveySummaryEl.removeAttribute("title");
}

async function fetchSurveySummary() {
  if (surveySummaryFetchInProgress) return;
  surveySummaryFetchInProgress = true;

  try {
    const { data, error } = await sb.rpc("get_ringkasan_pengisian");
    if (error) throw error;

    const totalEntries = Number(data?.total_entri);
    const environmentsRepresented = Number(data?.lingkungan_terwakili);
    if (
      !Number.isSafeInteger(totalEntries) ||
      totalEntries < 0 ||
      !Number.isSafeInteger(environmentsRepresented) ||
      environmentsRepresented < 0
    ) {
      throw new Error("Format ringkasan pengisian tidak valid.");
    }

    currentSurveySummary = { totalEntries, environmentsRepresented };
    renderSurveySummary();
  } catch (err) {
    console.warn("Gagal memuat jumlah pengisian:", err.message);
    if (currentSurveySummary) {
      surveySummaryEl.title = "Pembaruan jumlah pengisian belum berhasil; angka terakhir yang dimuat tetap ditampilkan.";
    } else {
      surveySummaryEl.textContent = "Jumlah pengisian belum tersedia.";
      surveySummaryEl.title = "Ringkasan survei belum berhasil dimuat.";
    }
  } finally {
    surveySummaryFetchInProgress = false;
  }
}

renderCompactStats();

async function fetchRekapPerJadwal() {
  fetchSurveySummary();
  if (rekapFetchInProgress) return;
  rekapFetchInProgress = true;
  const syncStartedAt = Date.now();
  let finalStatus = "LIVE";
  let finalTitle = "";
  let hasStatusError = false;
  liveStatus.textContent = "";
  liveStatus.classList.add("is-syncing");
  liveStatus.setAttribute("aria-label", "Memuat rekap");
  liveStatus.title = "Mengambil rekap terbaru...";
  liveStatus.classList.remove("live-status-error");

  try {
    const { data, error } = await sb.rpc("get_rekap_per_jadwal");
    if (error) throw error;

    if (!Array.isArray(data)) throw new Error("Format rekap tidak valid.");
    const nextCounts = {};
    SESI_ORDER.forEach((s) => {
      nextCounts[s.id] = { total_umat: 0, total_rombongan: 0 };
    });
    data.forEach((item) => {
      if (!Object.prototype.hasOwnProperty.call(nextCounts, item.jadwal_misa)) return;
      const totalUmat = Number(item.total_umat || 0);
      const totalRombongan = Number(item.total_rombongan || 0);
      if (!Number.isInteger(totalUmat) || totalUmat < 0 || !Number.isInteger(totalRombongan) || totalRombongan < 0) {
        throw new Error("Nilai rekap tidak valid.");
      }
      nextCounts[item.jadwal_misa] = {
        total_umat: totalUmat,
        total_rombongan: totalRombongan
      };
    });

    currentCounts = nextCounts;
    hasLoadedRekap = true;
    finalTitle = `Pembaruan otomatis tiap 20–25 detik; rekap terakhir berhasil dimuat pukul ${liveClock.textContent}`;
    renderCompactStats();
  } catch (err) {
    console.warn("Gagal memuat rekap terbaru:", err.message);
    finalStatus = hasLoadedRekap ? "Data belum terbarui" : "Rekap tidak tersedia";
    finalTitle = hasLoadedRekap
      ? `Rekap terakhir berhasil dimuat pukul ${liveClock.textContent}`
      : "Rekap belum berhasil dimuat.";
    hasStatusError = true;
  } finally {
    const remainingVisibleTime = SYNC_STATUS_MIN_VISIBLE_MS - (Date.now() - syncStartedAt);
    if (remainingVisibleTime > 0) {
      await new Promise((resolve) => setTimeout(resolve, remainingVisibleTime));
    }
    liveStatus.classList.remove("is-syncing");
    liveStatus.classList.toggle("live-status-error", hasStatusError);
    if (hasStatusError) {
      liveStatus.textContent = "";
      liveStatus.setAttribute("aria-label", finalStatus);
    } else {
      liveStatus.removeAttribute("aria-label");
      liveStatus.textContent = finalStatus;
    }
    liveStatus.title = finalTitle;
    rekapFetchInProgress = false;
  }
}

fetchRekapPerJadwal();

function scheduleRekapRefresh() {
  const delay = 20000 + Math.floor(Math.random() * 5000);
  setTimeout(() => {
    if (!document.hidden) fetchRekapPerJadwal();
    scheduleRekapRefresh();
  }, delay);
}

scheduleRekapRefresh();

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    updateLiveClock();
    fetchRekapPerJadwal();
  }
});

const jumlahOrangInput = document.getElementById("jumlah_orang");
const quickButtons = document.querySelectorAll(".num-pill");

quickButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const val = btn.getAttribute("data-val");
    jumlahOrangInput.value = val;
    quickButtons.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
  });
});

jumlahOrangInput.addEventListener("input", () => {
  const val = jumlahOrangInput.value;
  quickButtons.forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-val") === val);
  });
});

document.querySelectorAll(".transport-item").forEach((item) => {
  const checkbox = item.querySelector(".transport-check");
  const qtyInput = item.querySelector(".transport-qty");
  const btns = item.querySelectorAll(".stepper-btn");

  checkbox.addEventListener("change", () => {
    item.classList.toggle("checked", checkbox.checked);
  });

  btns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const dir = Number(btn.getAttribute("data-dir"));
      const min = Number(qtyInput.min || 1);
      const max = Number(qtyInput.max || Infinity);
      const current = Number(qtyInput.value || min);
      const normalizedCurrent = Number.isInteger(current) ? current : Math.trunc(current);
      qtyInput.value = Math.min(max, Math.max(min, normalizedCurrent + dir));
    });
  });
});

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function checkPreviousSubmission() {
  try {
    const saved = JSON.parse(localStorage.getItem("natal_babadan_2026_last") || "null");
    const banner = document.getElementById("repeat-device-banner");
    if (saved && saved.nama) {
      banner.style.display = "block";
      banner.innerHTML = `<strong>Pengingat:</strong> Perangkat ini sebelumnya sudah mencatat data atas nama <strong>${escapeHtml(saved.nama)}</strong>.`;
    }
  } catch (_) {}
}

checkPreviousSubmission();

const form = document.getElementById("natal-form");
const errorBanner = document.getElementById("error-banner");
const successBox = document.getElementById("success-box");

function showError(msg) {
  errorBanner.textContent = msg;
  errorBanner.style.display = "block";
  errorBanner.scrollIntoView({ behavior: "smooth", block: "center" });
}

function generateUUID() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  errorBanner.style.display = "none";

  const nama = document.getElementById("nama_perwakilan").value.trim();
  const wilayah = wilayahInput.value;
  const lingkungan = lingkunganSelect.value;

  if (nama.length < 2) {
    return showError("Mohon isi Nama Kepala Keluarga atau Perwakilan Keluarga.");
  }
  if (!wilayah || !lingkungan) {
    return showError("Mohon pilih Asal Wilayah dan Lingkungan.");
  }
  if (!selectedAttendanceMode) {
    return showError("Mohon pilih tombol AKAN HADIR atau TIDAK BISA IKUT terlebih dahulu.");
  }

  if (selectedAttendanceMode === "akan_hadir") {
    const jumlahOrang = jumlahOrangInput.valueAsNumber;
    const statusJadwal = document.querySelector('input[name="status_jadwal"]:checked')?.value || "pasti";

    const jadwalMalam = Array.from(document.querySelectorAll('input[name="jadwal_malam_natal"]:checked')).map((el) => el.value);
    const jadwalRaya = Array.from(document.querySelectorAll('input[name="jadwal_hari_raya"]:checked')).map((el) => el.value);
    const semuaJadwal = [...jadwalMalam, ...jadwalRaya];

    if (semuaJadwal.length === 0) {
      return showError("Mohon pilih minimal satu jadwal Misa Malam Natal atau Hari Raya Natal.");
    }
    if (!Number.isInteger(jumlahOrang) || jumlahOrang < 1 || jumlahOrang > 50) {
      return showError("Mohon isi perkiraan jumlah orang yang hadir (1–50).");
    }

    const transportUnits = {
      jalan_kaki: 0,
      motor: 0,
      mobil_kecil: 0,
      mobil_besar: 0,
      angkot_online: 0,
      lain: 0
    };
    const transportSummary = [];
    let transportValidationError = "";

    document.querySelectorAll(".transport-item").forEach((item) => {
      const key = item.getAttribute("data-key");
      const checked = item.querySelector(".transport-check").checked;
      if (checked) {
        const qtyInput = item.querySelector(".transport-qty");
        const qty = qtyInput.valueAsNumber;
        const min = Number(qtyInput.min || 1);
        const max = Number(qtyInput.max || Infinity);
        if (!Number.isInteger(qty) || qty < min || qty > max) {
          transportValidationError = `Mohon isi jumlah ${item.querySelector(".check-label span").textContent.trim()} antara ${min} dan ${max}.`;
          return;
        }
        transportUnits[key] = qty;
        const labelName = item.querySelector(".check-label span").textContent.trim();
        transportSummary.push(`${qty} ${labelName}`);
      }
    });

    if (transportValidationError) {
      return showError(transportValidationError);
    }

    const totalTransportChosen = Object.values(transportUnits).reduce((a, b) => a + b, 0);
    if (totalTransportChosen === 0) {
      return showError("Mohon pilih minimal satu jenis transportasi.");
    }

    const transportLainJenis = transportUnits.lain > 0 ? document.getElementById("transportasi_lain_jenis").value.trim() || "Lainnya" : null;

    const kebutuhanKhusus = Array.from(document.querySelectorAll('input[name="kebutuhan"]:checked')).map((el) => el.value);
    const kebutuhanKhususLain = document.getElementById("kebutuhan_khusus_lain").value.trim() || null;

    const payload = {
      request_id: generateUUID(),
      status_kehadiran: "akan_hadir",
      nama_perwakilan: nama,
      wilayah,
      lingkungan,
      jadwal_misa: semuaJadwal[0],
      jadwal_malam_natal: jadwalMalam,
      jadwal_hari_raya: jadwalRaya,
      status_jadwal: statusJadwal,
      jumlah_orang: jumlahOrang,
      jalan_kaki_unit: transportUnits.jalan_kaki,
      motor_unit: transportUnits.motor,
      mobil_kecil_unit: transportUnits.mobil_kecil,
      mobil_besar_unit: transportUnits.mobil_besar,
      angkot_online_unit: transportUnits.angkot_online,
      transportasi_lain_jenis: transportLainJenis,
      transportasi_lain_unit: transportUnits.lain,
      kebutuhan_khusus: kebutuhanKhusus,
      kebutuhan_khusus_lain: kebutuhanKhususLain,
      alasan_tidak_hadir: [],
      alasan_tidak_hadir_lain: null,
      komuni_di_rumah: false
    };

    submitBtn.disabled = true;
    submitBtn.textContent = "Sedang Mengirim...";

    try {
      const { error } = await sb.from("kehadiran_misa_natal").insert([payload]);
      if (error) throw error;

      try {
        localStorage.setItem(
          "natal_babadan_2026_last",
          JSON.stringify({
            nama,
            timestamp: Date.now()
          })
        );
      } catch (_) {}

      semuaJadwal.forEach((sesiId) => {
        if (hasLoadedRekap && currentCounts[sesiId]) {
          currentCounts[sesiId].total_umat += jumlahOrang;
          currentCounts[sesiId].total_rombongan += 1;
        }
      });
      renderCompactStats();
      fetchRekapPerJadwal();

      const labelSesiTerpilih = semuaJadwal
        .map((id) => {
          const s = SESI_ORDER.find((item) => item.id === id);
          if (!s) return id;
          const prefix = s.group === "malam" ? "Malam Natal (24 Des)" : "Hari Raya Natal (25 Des)";
          return `${prefix} • ${s.timeLabel}`;
        })
        .join("; ");

      const kepastianLabel = statusJadwal === "situasional" ? "Belum yakin / tergantung cuaca & situasi kondisi" : "Sudah pasti memilih jadwal ini";

      const kebutuhanAll = [...kebutuhanKhusus];
      if (kebutuhanKhususLain) kebutuhanAll.push(kebutuhanKhususLain);

      document.getElementById("summary-table").innerHTML = `
      <tr><td>Status</td><td>Akan Hadir</td></tr>
      <tr><td>Nama Perwakilan</td><td>${escapeHtml(nama)}</td></tr>
      <tr><td>Wilayah / Lingkungan</td><td>${escapeHtml(wilayah)} — ${escapeHtml(lingkungan)}</td></tr>
      <tr><td>Jadwal Misa</td><td>${escapeHtml(labelSesiTerpilih)}</td></tr>
      <tr><td>Kepastian Jadwal</td><td>${escapeHtml(kepastianLabel)}</td></tr>
      <tr><td>Perkiraan Hadir</td><td>${jumlahOrang} orang</td></tr>
      <tr><td>Transportasi</td><td>${escapeHtml(transportSummary.join(", "))}</td></tr>
      <tr><td>Kebutuhan Khusus</td><td>${kebutuhanAll.length ? escapeHtml(kebutuhanAll.join(", ")) : "Tidak ada"}</td></tr>
    `;

      const accessTip = document.getElementById("access-tip");
      if (kebutuhanAll.length > 0) {
        accessTip.style.display = "block";
        accessTip.innerHTML =
          "<strong>Info Akses:</strong> Disarankan hadir sekitar <strong>30 menit lebih awal</strong> agar petugas dapat membantu mengarahkan ke jalur dan tempat duduk yang sesuai.";
      } else {
        accessTip.style.display = "none";
      }

      form.style.display = "none";
      document.getElementById("repeat-device-banner").style.display = "none";
      successBox.style.display = "block";
      successBox.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      console.error(err);
      showError("Maaf, pengiriman gagal. Silakan periksa koneksi internet lalu coba kirim ulang.");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Kirim Rencana Kehadiran";
    }
  } else {
    // Cabang TIDAK BISA IKUT
    const alasanChecked = Array.from(document.querySelectorAll('input[name="alasan_tidak_hadir"]:checked')).map((el) => el.value);
    const alasanLainText = alasanLainCheck.checked ? alasanLainInput.value.trim() : "";

    if (alasanLainCheck.checked && alasanLainText.length < 2) {
      return showError('Mohon tuliskan alasan pada kolom "Lainnya".');
    }
    if (alasanChecked.length === 0 && !alasanLainText) {
      return showError("Mohon pilih minimal satu alasan berhalangan hadir.");
    }

    const jumlahTidakHadirInput = document.getElementById("jumlah_orang_tidak_hadir");
    const jumlahTidakHadir = jumlahTidakHadirInput.valueAsNumber;
    if (!Number.isInteger(jumlahTidakHadir) || jumlahTidakHadir < 1 || jumlahTidakHadir > 50) {
      return showError("Mohon isi jumlah anggota keluarga yang berhalangan (1–50).");
    }

    const komuniDiRumah = document.getElementById("komuni_di_rumah").checked;

    const payload = {
      request_id: generateUUID(),
      status_kehadiran: "tidak_bisa_ikut",
      nama_perwakilan: nama,
      wilayah,
      lingkungan,
      jadwal_misa: null,
      jadwal_malam_natal: [],
      jadwal_hari_raya: [],
      status_jadwal: "tidak_hadir",
      jumlah_orang: jumlahTidakHadir,
      jalan_kaki_unit: 0,
      motor_unit: 0,
      mobil_kecil_unit: 0,
      mobil_besar_unit: 0,
      angkot_online_unit: 0,
      transportasi_lain_jenis: null,
      transportasi_lain_unit: 0,
      kebutuhan_khusus: [],
      kebutuhan_khusus_lain: null,
      alasan_tidak_hadir: alasanChecked,
      alasan_tidak_hadir_lain: alasanLainText || null,
      komuni_di_rumah: komuniDiRumah
    };

    submitBtn.disabled = true;
    submitBtn.textContent = "Sedang Mengirim...";

    try {
      const { error } = await sb.from("kehadiran_misa_natal").insert([payload]);
      if (error) throw error;

      try {
        localStorage.setItem(
          "natal_babadan_2026_last",
          JSON.stringify({
            nama,
            timestamp: Date.now()
          })
        );
      } catch (_) {}

      const alasanGabung = [...alasanChecked];
      if (alasanLainText) alasanGabung.push(alasanLainText);

      document.getElementById("summary-table").innerHTML = `
      <tr><td>Status</td><td>Tidak Bisa Ikut Misa</td></tr>
      <tr><td>Nama Perwakilan</td><td>${escapeHtml(nama)}</td></tr>
      <tr><td>Wilayah / Lingkungan</td><td>${escapeHtml(wilayah)} — ${escapeHtml(lingkungan)}</td></tr>
      <tr><td>Alasan</td><td>${escapeHtml(alasanGabung.join(", "))}</td></tr>
      <tr><td>Jumlah Anggota</td><td>${jumlahTidakHadir} orang</td></tr>
      <tr><td>Komuni di Rumah</td><td>${komuniDiRumah ? "Ya, mengharapkan penerimaan komuni di rumah" : "Tidak"}</td></tr>
    `;

      const accessTip = document.getElementById("access-tip");
      if (komuniDiRumah) {
        accessTip.style.display = "block";
        accessTip.innerHTML =
          "<strong>Catatan Pelayanan Komuni:</strong> Permohonan penerimaan komuni di rumah telah tercatat dan akan diteruskan kepada pengurus lingkungan / prodiakon terkait.";
      } else {
        accessTip.style.display = "none";
      }

      form.style.display = "none";
      document.getElementById("repeat-device-banner").style.display = "none";
      successBox.style.display = "block";
      successBox.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      console.error(err);
      showError("Maaf, pengiriman gagal. Silakan periksa koneksi internet lalu coba kirim ulang.");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Kirim Konfirmasi Berhalangan Hadir";
    }
  }
});

document.getElementById("reset-form-btn").addEventListener("click", () => {
  form.reset();
  wilayahInput.value = "";
  setAttendanceMode(null);
  alasanLainWrap.style.display = "none";
  document.querySelectorAll(".mass-check-card").forEach((el) => el.classList.remove("selected"));
  document.querySelectorAll(".certainty-card").forEach((card, idx) => {
    card.classList.toggle("selected", idx === 0);
  });
  document.querySelectorAll(".transport-item").forEach((el) => el.classList.remove("checked"));
  quickButtons.forEach((b) => b.classList.toggle("active", b.getAttribute("data-val") === "1"));
  jumlahOrangInput.value = 1;
  document.getElementById("jumlah_orang_tidak_hadir").value = 1;
  successBox.style.display = "none";
  form.style.display = "block";
  checkPreviousSubmission();
});

