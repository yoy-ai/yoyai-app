// Account Profile family - extracted from account.js (AME Cycle 25).
// Byte-verbatim zone L378-1292 at pin 4a37c473: Edit Profile, email
// verification, signup/beta-country routing, timezones, activation
// gate, usage tracking (window._session* seeds). Defer order: this
// file loads BEFORE account.js - its riders assign these fns at load.

// ── Edit Profile ─────────────────────────────────────────────────────
function accShowEditProfile() {
  var li = document.getElementById("acc-loggedin-view");
  var ep = document.getElementById("acc-edit-profile-view");
  if (li) li.style.display = "none";
  if (ep) ep.style.display = "block";
  accPopulateEditProfile();
  accEpClearDirty();
  var err = document.getElementById("acc-ep-error");
  var suc = document.getElementById("acc-ep-success");
  if (err) err.style.display = "none";
  if (suc) suc.style.display = "none";
}
function accCloseEditProfile() {
  var li = document.getElementById("acc-loggedin-view");
  var ep = document.getElementById("acc-edit-profile-view");
  if (ep) ep.style.display = "none";
  if (li) li.style.display = "block";
}
function accPopulateEditProfile() {
  var nameEl = document.getElementById("acc-si-displayname");
  var name = nameEl ? nameEl.textContent.trim() : "";
  var parts = name.split(" ");
  var fname = parts[0] || "";
  var lname = parts.slice(1).join(" ") || "";
  var fn = document.getElementById("acc-ep-fname");
  var ln = document.getElementById("acc-ep-lname");
  var dn = document.getElementById("acc-ep-displayname");
  var av = document.getElementById("acc-ep-avatar");
  if (fn) fn.value = fname;
  if (ln) ln.value = lname;
  if (dn) {
    dn.value = name;
    delete dn.dataset.userEdited;
  }
  if (av) av.textContent = ((fname[0] || "") + (lname[0] || "")).toUpperCase() || "U";
}
function accEpSyncDisplay() {
  var fn = document.getElementById("acc-ep-fname")?.value || "";
  var ln = document.getElementById("acc-ep-lname")?.value || "";
  var dn = document.getElementById("acc-ep-displayname");
  if (dn && !dn.dataset.userEdited) dn.value = (fn + " " + ln).trim();
  var av = document.getElementById("acc-ep-avatar");
  if (av) av.textContent = ((fn[0] || "") + (ln[0] || "")).toUpperCase() || "U";
}
// Dirty-state indicator: pulse dot when form has unsaved changes
function accEpMarkDirty() {
  var dot = document.getElementById("acc-ep-dirty-dot");
  if (dot) dot.classList.add("visible");
}
function accEpClearDirty() {
  var dot = document.getElementById("acc-ep-dirty-dot");
  if (dot) dot.classList.remove("visible");
}
async function accSaveProfile() {
  var fname = document.getElementById("acc-ep-fname")?.value || "";
  var lname = document.getElementById("acc-ep-lname")?.value || "";
  var display = document.getElementById("acc-ep-displayname")?.value || "";
  var prefix = document.getElementById("acc-ep-phone-prefix")?.value || "";
  var phone = document.getElementById("acc-ep-phone")?.value || "";
  var city = document.getElementById("acc-ep-city")?.value || "";
  var country = document.getElementById("acc-ep-country")?.value || "";
  var state = document.getElementById("acc-ep-state")?.value || "";
  var errEl = document.getElementById("acc-ep-error");
  var sucEl = document.getElementById("acc-ep-success");
  var btn = document.getElementById("acc-ep-save-btn");
  fname = fname.trim();
  lname = lname.trim();
  display = display.trim() || (fname + " " + lname).trim();
  if (!fname) {
    if (errEl) {
      errEl.textContent = "First name is required.";
      errEl.style.display = "block";
    }
    return;
  }
  if (!country) {
    if (errEl) {
      errEl.textContent = "Please select your country.";
      errEl.style.display = "block";
    }
    return;
  }
  if (errEl) errEl.style.display = "none";
  if (btn) {
    btn.textContent = "Saving\u2026";
    btn.disabled = true;
  }
  // Save locally first (always works — IPC backend may not be wired yet)
  try {
    var localProfile = JSON.parse(localStorage.getItem("YOY-profile") || "{}");
    Object.assign(localProfile, {
      firstName: fname,
      lastName: lname,
      displayName: display,
      phone: phone.trim().length > 1 ? prefix + phone.trim() : localProfile.phone,
      city: city.trim(),
      country: country,
      state: state,
    });
    localStorage.setItem("YOY-profile", JSON.stringify(localProfile));
  } catch (e) {
    // Expected only when storage is locked down (hardened webview / private
    // mode); the IPC save below is the durable copy — fall through as before.
    console.warn("[renderer:account-profile] local save failed:", e?.message ? e.message : String(e).slice(0, 80));
  }
  try {
    var result = window.electronAPI?.invoke
      ? await window.electronAPI
          .invoke("account:updateProfile", {
            first_name: fname,
            last_name: lname,
            display_name: display,
            phone: phone.trim().length > 1 ? prefix + phone.trim() : null,
            city: city.trim(),
            country: country,
            state: state,
          })
          .catch((e) => ({
            // A transport/IPC failure is NOT a success. Preserve the reason so
            // the `if (result?.error) throw` gate below rejects it: without this
            // the renderer showed "profile saved" while nothing durable was written
            // (A1 account:edit-profile-false-success-swallow, 2026-11-22).
            _localOnly: true,
            error: (e && e.message) || String(e) || "profile-save-transport-failed",
          }))
      : { _localOnly: true };
    if (result?.error) throw new Error(result.error);
    var nameEl2 = document.getElementById("acc-si-displayname");
    if (nameEl2) nameEl2.textContent = display;
    var avEl = document.getElementById("acc-avatar-circle");
    if (avEl) avEl.textContent = ((fname[0] || "") + (lname[0] || "")).toUpperCase() || "U";
    if (sucEl) sucEl.style.display = "block";
    accEpClearDirty();
    if (btn) {
      btn.textContent = "Save Changes \u2192";
      btn.disabled = false;
    }
    setTimeout(() => {
      accCloseEditProfile();
    }, 1200);
  } catch (e) {
    if (btn) {
      btn.textContent = "Save Changes \u2192";
      btn.disabled = false;
    }
    if (errEl) {
      errEl.textContent = "Could not save \u2014 " + e.message;
      errEl.style.display = "block";
    }
  }
}
function accEpOnCountryChange(code) {
  var prefixMap = {
    AU: "+61",
    US: "+1",
    GB: "+44",
    CA: "+1",
    NZ: "+64",
    SG: "+65",
    HK: "+852",
    CN: "+86",
    IN: "+91",
    JP: "+81",
    KR: "+82",
    TW: "+886",
    TH: "+66",
    VN: "+84",
    MY: "+60",
    ID: "+62",
    PH: "+63",
    DE: "+49",
    FR: "+33",
    IT: "+39",
    ES: "+34",
    NL: "+31",
    SE: "+46",
    BR: "+55",
    MX: "+52",
    ZA: "+27",
    AE: "+971",
    SA: "+966",
  };
  var pfx = document.getElementById("acc-ep-phone-prefix");
  if (pfx && prefixMap[code]) pfx.value = prefixMap[code];
  var stateData = {
    AU: {
      label: "State / Territory",
      opts: [
        ["ACT", "ACT"],
        ["NSW", "NSW"],
        ["NT", "NT"],
        ["QLD", "QLD"],
        ["SA", "SA"],
        ["TAS", "TAS"],
        ["VIC", "VIC"],
        ["WA", "WA"],
      ],
    },
    US: {
      label: "State",
      opts: [
        ["AL", "Alabama"],
        ["AK", "Alaska"],
        ["AZ", "Arizona"],
        ["CA", "California"],
        ["CO", "Colorado"],
        ["FL", "Florida"],
        ["GA", "Georgia"],
        ["HI", "Hawaii"],
        ["IL", "Illinois"],
        ["IN", "Indiana"],
        ["MA", "Massachusetts"],
        ["MI", "Michigan"],
        ["MN", "Minnesota"],
        ["NV", "Nevada"],
        ["NJ", "New Jersey"],
        ["NY", "New York"],
        ["NC", "North Carolina"],
        ["OH", "Ohio"],
        ["OR", "Oregon"],
        ["PA", "Pennsylvania"],
        ["TN", "Tennessee"],
        ["TX", "Texas"],
        ["UT", "Utah"],
        ["VA", "Virginia"],
        ["WA", "Washington"],
        ["WI", "Wisconsin"],
      ],
    },
    CA: {
      label: "Province",
      opts: [
        ["AB", "Alberta"],
        ["BC", "British Columbia"],
        ["MB", "Manitoba"],
        ["NB", "New Brunswick"],
        ["NL", "Newfoundland"],
        ["NS", "Nova Scotia"],
        ["ON", "Ontario"],
        ["QC", "Quebec"],
        ["SK", "Saskatchewan"],
      ],
    },
    GB: {
      label: "Region",
      opts: [
        ["ENG", "England"],
        ["SCT", "Scotland"],
        ["WLS", "Wales"],
        ["NIR", "Northern Ireland"],
      ],
    },
  };
  var row = document.getElementById("acc-ep-state-row");
  var lbl = document.getElementById("acc-ep-state-label");
  var sel = document.getElementById("acc-ep-state");
  if (!row || !sel) return;
  if (stateData[code]) {
    if (lbl) lbl.textContent = stateData[code].label;
    sel.innerHTML =
      '<option value="">Select ' +
      stateData[code].label +
      "...</option>" +
      stateData[code].opts.map((o) => '<option value="' + o[0] + '">' + o[1] + "</option>").join("");
    row.style.display = "block";
  } else {
    row.style.display = "none";
    sel.innerHTML = "";
  }
}

// ── Email verification ───────────────────────────────────────────────
async function accCheckVerified() {
  try {
    var s = window.YOY?.account?.getStatus ? await window.YOY.account.getStatus() : null;
    if (s?.emailVerified) {
      await loadAccountTab();
    } else {
      showToast("Email not yet verified \u2014 check your inbox.", "error");
    }
  } catch (e) {
    showToast("Could not check verification status.", "error");
  }
}
async function accResendVerification() {
  try {
    if (window.YOY?.account?.resendVerification) await window.YOY.account.resendVerification();
    showToast("Verification email resent!", "success");
  } catch (e) {
    showToast("Could not resend: " + e.message, "error");
  }
}

// ── Password toggles ─────────────────────────────────────────────────
function accTogglePw(inputId, eyeEl) {
  var inp = document.getElementById(inputId);
  if (!inp) return;
  inp.type = inp.type === "text" ? "password" : "text";
  if (eyeEl) eyeEl.style.color = inp.type === "text" ? "#008080" : "#9ca3af";
}
function accCheckPwMatch() {
  var pw = document.getElementById("acc-beta-password")?.value || "";
  var cpw = document.getElementById("acc-beta-confirm-pw")?.value || "";
  var hint = document.getElementById("acc-pw-match-hint");
  var inp = document.getElementById("acc-beta-confirm-pw");
  if (!hint || !cpw) {
    if (hint) hint.textContent = "";
    return;
  }
  if (pw === cpw) {
    hint.textContent = "\u2713 Passwords match";
    hint.style.color = "#16a34a";
    if (inp) inp.style.borderColor = "#16a34a";
  } else {
    hint.textContent = "Passwords don\u2019t match";
    hint.style.color = "#dc2626";
    if (inp) inp.style.borderColor = "#dc2626";
  }
}

// ── Referral chips ───────────────────────────────────────────────────
function accToggleRef(label) {
  var sel = label.classList.toggle("acc-ref-selected");
  var chk = label.querySelector(".ref-chk");
  if (chk) {
    chk.textContent = sel ? "\u2713" : "";
    chk.style.background = sel ? "#008080" : "#fff";
    chk.style.borderColor = sel ? "#008080" : "#d1d5db";
  }
  label.style.borderColor = sel ? "#008080" : "";
  label.style.background = sel ? "#e6f7f7" : "";
  label.style.color = sel ? "#008080" : "#374151";
  var chips = document.querySelectorAll(".acc-ref-chip.acc-ref-selected");
  var vals = Array.from(chips)
    .map((c) => c.dataset.val)
    .filter(Boolean);
  var legSel = document.getElementById("acc-beta-referral");
  if (legSel) {
    legSel.value = vals[0] || "";
    legSel.dataset.allVals = vals.join(",");
  }
}
function accOtherRef(label) {
  var wrap = document.getElementById("acc-ref-other-text");
  if (wrap) wrap.style.display = label.classList.contains("acc-ref-selected") ? "block" : "none";
}

// Beta-only signup mode — kept for compat
var _signupMode = "beta";
function toggleSignupMode() {
  /* no-op */
}

// ── Country → State auto-load ──────────────────────────────────────────
const _STATES = {
  AU: ["ACT", "NSW", "NT", "QLD", "SA", "TAS", "VIC", "WA"],
  US: [
    "AL",
    "AK",
    "AZ",
    "AR",
    "CA",
    "CO",
    "CT",
    "DE",
    "FL",
    "GA",
    "HI",
    "ID",
    "IL",
    "IN",
    "IA",
    "KS",
    "KY",
    "LA",
    "ME",
    "MD",
    "MA",
    "MI",
    "MN",
    "MS",
    "MO",
    "MT",
    "NE",
    "NV",
    "NH",
    "NJ",
    "NM",
    "NY",
    "NC",
    "ND",
    "OH",
    "OK",
    "OR",
    "PA",
    "RI",
    "SC",
    "SD",
    "TN",
    "TX",
    "UT",
    "VT",
    "VA",
    "WA",
    "WV",
    "WI",
    "WY",
  ],
  CA: ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"],
  GB: ["England", "Scotland", "Wales", "Northern Ireland"],
  IN: [
    "Andhra Pradesh",
    "Assam",
    "Bihar",
    "Delhi",
    "Goa",
    "Gujarat",
    "Haryana",
    "Himachal Pradesh",
    "Jharkhand",
    "Karnataka",
    "Kerala",
    "Madhya Pradesh",
    "Maharashtra",
    "Manipur",
    "Meghalaya",
    "Odisha",
    "Punjab",
    "Rajasthan",
    "Tamil Nadu",
    "Telangana",
    "Uttar Pradesh",
    "Uttarakhand",
    "West Bengal",
  ],
  BR: [
    "AC",
    "AL",
    "AP",
    "AM",
    "BA",
    "CE",
    "DF",
    "ES",
    "GO",
    "MA",
    "MT",
    "MS",
    "MG",
    "PA",
    "PB",
    "PR",
    "PE",
    "PI",
    "RJ",
    "RN",
    "RS",
    "RO",
    "RR",
    "SC",
    "SP",
    "SE",
    "TO",
  ],
  MX: [
    "AGU",
    "BCN",
    "BCS",
    "CAM",
    "CHP",
    "CHH",
    "COA",
    "COL",
    "DUR",
    "GUA",
    "GRO",
    "HID",
    "JAL",
    "MEX",
    "MIC",
    "MOR",
    "NAY",
    "NLE",
    "OAX",
    "PUE",
    "QUE",
    "ROO",
    "SLP",
    "SIN",
    "SON",
    "TAB",
    "TAM",
    "TLA",
    "VER",
    "YUC",
    "ZAC",
    "CDMX",
  ],
};
// Countries that have no subdivisions — hide state dropdown
const _NO_STATE = ["SG", "HK", "NZ", "JP", "KR", "CN", "DE", "FR", "IT", "ES", "ZA", "AE", "OTHER"];

// Phone prefix map shared between sign-up + edit-profile flows
const _PHONE_PREFIX = {
  AU: "+61",
  US: "+1",
  GB: "+44",
  CA: "+1",
  NZ: "+64",
  SG: "+65",
  IN: "+91",
  HK: "+852",
  JP: "+81",
  KR: "+82",
  CN: "+86",
  TW: "+886",
  TH: "+66",
  MY: "+60",
  ID: "+62",
  PH: "+63",
  VN: "+84",
  DE: "+49",
  FR: "+33",
  IT: "+39",
  ES: "+34",
  NL: "+31",
  SE: "+46",
  BR: "+55",
  MX: "+52",
  ZA: "+27",
  AE: "+971",
};

function onBetaPrefixChange() {
  // kept as no-op hook — select value itself is the source of truth
}

function onBetaCountryChange() {
  const country = document.getElementById("acc-beta-country")?.value;
  const stateRow = document.getElementById("acc-beta-state-row");
  const stateSelect = document.getElementById("acc-beta-state");
  if (!stateRow || !stateSelect) return;

  // Sync phone prefix with selected country
  const pfx = document.getElementById("acc-phone-prefix");
  if (pfx && _PHONE_PREFIX[country]) {
    for (const opt of pfx.options) {
      if (opt.value === _PHONE_PREFIX[country]) {
        pfx.value = opt.value;
        break;
      }
    }
  }

  const states = _STATES[country];
  if (!states || _NO_STATE.includes(country)) {
    stateRow.style.display = "none";
    stateSelect.innerHTML = '<option value="">Select state...</option>';
    return;
  }
  stateSelect.innerHTML =
    '<option value="">Select state...</option>' + states.map((s) => `<option value="${s}">${s}</option>`).join("");
  stateRow.style.display = "block";

  // Auto-detect timezone → country pre-select is already handled by country dropdown
}
