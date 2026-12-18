// State
let isLoading = false;

// DOM Elements
const tabs = document.querySelectorAll(".tab");
const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");
const forgotForm = document.getElementById("forgot-form");
const message = document.getElementById("message");
const skipBtn = document.getElementById("skip-btn");

// Tab switching
tabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    const tabName = tab.dataset.tab;

    // Update tabs
    tabs.forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");

    // Show/hide forms
    loginForm.classList.add("hidden");
    registerForm.classList.add("hidden");
    forgotForm.classList.add("hidden");

    if (tabName === "login") loginForm.classList.remove("hidden");
    else if (tabName === "register") registerForm.classList.remove("hidden");

    hideMessage();
  });
});

// Forgot password link
document.getElementById("forgot-link").addEventListener("click", () => {
  loginForm.classList.add("hidden");
  forgotForm.classList.remove("hidden");
  hideMessage();
});

document.getElementById("back-to-login").addEventListener("click", () => {
  forgotForm.classList.add("hidden");
  loginForm.classList.remove("hidden");
  hideMessage();
});

// Show message
function showMessage(text, type) {
  message.textContent = text;
  message.className = `message ${type}`;
}

function hideMessage() {
  message.className = "message";
  message.textContent = "";
}

// Set loading state
function setLoading(loading, btnId, text) {
  isLoading = loading;
  const btn = document.getElementById(btnId);
  if (loading) {
    btn.disabled = true;
    btn.innerHTML = '<div class="spinner"></div>';
  } else {
    btn.disabled = false;
    btn.innerHTML = `<span>${text}</span>`;
  }
}

// [MS-CERT 10.1.2.10 2026-10-29] Switch to the Sign In tab WITHOUT the
// click handler's hideMessage(), so the confirmation notice survives.
function showLoginTab(email) {
  try {
    loginForm.classList.remove("hidden");
    registerForm.classList.add("hidden");
    forgotForm.classList.add("hidden");
    tabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === "login"));
    const loginEmail = document.getElementById("login-email");
    if (loginEmail && email) loginEmail.value = email;
    const loginPassword = document.getElementById("login-password");
    if (loginPassword) loginPassword.focus();
  } catch (e) {
    console.error("[Login] showLoginTab failed:", e && e.message);
  }
}

// Single owner for "navigate into the app shortly after a successful auth
// action" — was duplicated inline in both the login and register handlers.
function navigateAfter(ms, btnId, btnText, failPrefix) {
  setTimeout(async () => {
    try {
      await window.YOY.account.navigateMain();
    } catch (err) {
      // W54: renderer has no unhandledRejection handler — without this log
      // the failure vanishes and strands the user on the login screen.
      console.error("[Login] navigateMain failed:", err);
      showMessage(err.message || failPrefix, "error");
      setLoading(false, btnId, btnText);
    }
  }, ms);
}

// Login
loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (isLoading) return;

  const email = document.getElementById("login-email").value;
  const password = document.getElementById("login-password").value;

  setLoading(true, "login-btn", "Signing In...");

  try {
    const result = await window.YOY.account.signIn(email, password);
    if (result.success) {
      showMessage("Welcome back! Loading your account...", "success");
      navigateAfter(1000, "login-btn", "Sign In", "Signed in, but could not open YOY. Please retry.");
    } else {
      showMessage(result.error || "Login failed. Please try again.", "error");
    }
  } catch (err) {
    // best-effort — outer form guard; error surfaced to user via showMessage; non-fatal; safe to ignore
    showMessage(err.message || "An error occurred. Please try again.", "error");
  }

  setLoading(false, "login-btn", "Sign In");
});

// Register
registerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (isLoading) return;

  const name = document.getElementById("register-name").value;
  const email = document.getElementById("register-email").value;
  const password = document.getElementById("register-password").value;
  const confirm = document.getElementById("register-confirm").value;

  if (password !== confirm) {
    showMessage("Passwords do not match.", "error");
    return;
  }

  // Password strength validation
  if (password.length < 8) {
    showMessage("Password must be at least 8 characters.", "error");
    return;
  }
  if (!/[a-zA-Z]/.test(password)) {
    showMessage("Password must contain at least one letter.", "error");
    return;
  }
  if (!/[0-9]/.test(password)) {
    showMessage("Password must contain at least one number.", "error");
    return;
  }
  if (!/[^a-zA-Z0-9]/.test(password)) {
    showMessage("Password must contain at least one symbol (e.g. !@#$%)", "error");
    return;
  }

  setLoading(true, "register-btn", "Creating Account...");

  try {
    const country = document.getElementById("register-country").value;
    const result = await window.YOY.account.signUp(email, password, name, country);
    if (result.success) {
      // [MS-CERT 10.1.2.10 2026-10-29] A created account is NOT a signed-in
      // session. Supabase runs with mailer_autoconfirm=false, so POST
      // /auth/v1/signup returns the user object with confirmation_sent_at
      // and NO access_token. The previous code ignored that: it claimed
      // "Welcome to YOY 🎉" and navigated into the app 1.5s later, dumping
      // the tester into a signed-out shell with no session on disk. That is
      // exactly the Store rejection "The product's account creation feature
      // is not functional." Detect the no-session case and ask for the
      // email confirmation instead of pretending the user is signed in.
      const created = (result && result.data) || {};
      const hasSession = Boolean(created.access_token || created.session);

      if (!hasSession) {
        setLoading(false, "register-btn", "Create Account");
        showMessage(
          `Account created for ${email}. We have emailed a confirmation link — ` +
            `open it to activate the account, then sign in here. ` +
            `Nothing in your inbox after a few minutes? Check the spam folder.`,
          "success",
        );
        showLoginTab(email);
        return;
      }

      showMessage("Account created! Welcome to YOY 🎉", "success");
      navigateAfter(1500, "register-btn", "Create Account", "Account created, but could not open YOY. Please retry.");
    } else {
      showMessage(result.error || "Registration failed. Please try again.", "error");
    }
  } catch (err) {
    // best-effort — outer form guard; error surfaced to user via showMessage; non-fatal; safe to ignore
    showMessage(err.message || "An error occurred. Please try again.", "error");
  }

  setLoading(false, "register-btn", "Create Account");
});

// Forgot Password
forgotForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (isLoading) return;

  const email = document.getElementById("forgot-email").value;

  setLoading(true, "forgot-btn", "Sending...");

  try {
    const result = await window.YOY.account.resetPassword(email);
    if (result.success) {
      showMessage("Password reset link sent to your email!", "success");
      setTimeout(() => {
        document.getElementById("back-to-login").click();
      }, 3000);
    } else {
      showMessage("Failed to send reset email. Please try again.", "error");
    }
  } catch (err) {
    // best-effort — outer form guard; error surfaced to user via showMessage; non-fatal; safe to ignore
    showMessage(err.message || "An error occurred. Please try again.", "error");
  }

  setLoading(false, "forgot-btn", "Send Reset Link");
});

// Skip removed — all users must sign up

// Check initial status on load
(async () => {
  try {
    const status = await window.YOY.account.getStatus();
    if (status.loggedIn) {
      // Already logged in, redirect to main app
      await window.YOY.account.navigateMain();
    }
  } catch (e) {
    // Bounded single-line log: pre-auth renderers legitimately fail this
    // probe; silent swallow hid real IPC breakage during cold start.
    console.warn("[Login] initial status probe failed (pre-auth or IPC not ready):", e && e.message);
  }
})();
