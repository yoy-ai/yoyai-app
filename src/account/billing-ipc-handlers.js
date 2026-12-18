/**
 * YOY Billing IPC Handlers
 * Registers IPC handlers for billing operations in Electron main process
 */
const { ipcMain } = require("electron");

const _ipcFail = (e) => ({ success: false, error: e.message });

function registerBillingHandlers(billingManager) {
  // Get available plans
  ipcMain.handle("billing-get-plans", async () => {
    try {
      return { success: true, plans: await billingManager.getPlans() };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // Start checkout (opens browser)
  ipcMain.handle("billing-checkout", async (event, priceId) => {
    try {
      return { success: true, data: await billingManager.startCheckout(priceId) };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // Open customer portal
  ipcMain.handle("billing-portal", async () => {
    try {
      return { success: true, data: await billingManager.openCustomerPortal() };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // Sync subscription (poll after checkout)
  ipcMain.handle("billing-sync", async () => {
    try {
      return { success: true, data: await billingManager.syncSubscription() };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // Get billing status
  ipcMain.handle("billing-status", async () => {
    try {
      return { success: true, data: billingManager.getStatus() };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // Cancel subscription
  ipcMain.handle("billing-cancel", async () => {
    try {
      return { success: true, data: await billingManager.cancelSubscription() };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // Resume subscription
  ipcMain.handle("billing-resume", async () => {
    try {
      return { success: true, data: await billingManager.resumeSubscription() };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

module.exports = { registerBillingHandlers };
